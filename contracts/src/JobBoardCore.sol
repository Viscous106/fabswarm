// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

/// @title JobBoardCore: the PCB job board's shared state, errors and events (HLD §11.2)
/// @notice Same functions, events and error names as the phase-1 LocalJobBoard (services/api/src/jobBoard.ts):
///   commit before commitDl · reveal in [commitDl, revealDl) matching the commitment · the verifier scores
///   before scoreDl · the smallest passing area wins (tie → earlier reveal) · finalize pays the bounty to the
///   winner · refund returns it to the client when nothing passed · print events only after finalize.
/// @dev How the bounty comes in and goes out is the only thing that differs between chains, so it is left to the
///   concrete boards: `JobBoard` (native value: Hedera, anvil) and `JobBoardToken` (an ERC-20: Tachi, whose EVM
///   cannot move native BTC). Both share every rule below, so one set of tests covers the market logic.
///   The code is split in three so the token board fits Tachi's 1,000,000-gas deploy cap:
///   - JobBoardCore (this): storage layout, errors, events, the lock. No functions of its own.
///   - JobBoardRules: the rules that move a job (commit, reveal, score, finalize, refund) and the verifier setting.
///   - JobBoardViews: the reads (getJob, getEntry, commitmentOf) and the print status events (markPrinting, markDone).
///   JobBoard (native) inherits both halves into one contract. JobBoardToken inherits the rules and serves the views
///   from a separately deployed JobBoardTokenViews through DELEGATECALL, which runs that code on the board's own
///   storage and emits its events from the board's address. Neither half declares storage, so both see one layout.
///   Security: no loop anywhere; every state-changing function is non-reentrant; payouts follow
///   checks-effects-interactions (`_payout` runs after the job is marked settled).
abstract contract JobBoardCore {
    // ---- errors: named exactly like LocalJobBoard's BoardError / LedgerError codes ----
    error NO_JOB();
    error BAD_DEADLINES();
    error BAD_AMOUNT();
    error COMMIT_CLOSED();
    error ALREADY_COMMITTED();
    error REVEAL_WINDOW();
    error COMMIT_MISMATCH();
    error ALREADY_REVEALED();
    error NOT_VERIFIER();
    error NOT_REVEALED();
    error ALREADY_SCORED();
    error SCORE_CLOSED();
    error TOO_EARLY();
    error NO_PASS();
    error HAS_PASS();
    error SETTLED();
    error NOT_FINALIZED();
    // contract-only (no phase-1 equivalent)
    error NOT_OWNER();
    error REENTRANT();

    // ---- events (LocalJobBoard's event data, so the adapter emits identical BoardEvents) ----
    event JobPosted(
        uint256 indexed jobId,
        address indexed client,
        uint256 bounty,
        bytes32 draftHash,
        bytes32 rulesHash,
        uint64 commitDl,
        uint64 revealDl,
        uint64 scoreDl
    );
    event Committed(uint256 indexed jobId, address indexed designer, bytes32 commitment);
    event Revealed(uint256 indexed jobId, address indexed designer, bytes32 layoutHash, uint32 order);
    event Scored(uint256 indexed jobId, address indexed designer, bool pass, uint32 areaMm2, bytes32 reportHash);
    event Finalized(uint256 indexed jobId, address indexed winner, uint256 bounty, address caller);
    event Refunded(uint256 indexed jobId, address indexed client, uint256 bounty, address caller);
    event PrintStarted(uint256 indexed jobId, address indexed manufacturer, string paymentTxId);
    event PrintDone(uint256 indexed jobId, address indexed manufacturer, bytes32 photoHash);
    event VerifierSet(address indexed previous, address indexed verifier);

    enum Settled {
        Open,
        Finalized,
        Refunded
    }

    struct Job {
        address client; // ─┐ slot
        uint64 commitDl; // ─┘
        uint64 revealDl; // ─┐ slot
        uint64 scoreDl; //   │
        uint32 revealCount; //│
        uint32 bestArea; //  │
        uint32 bestOrder; // ─┘
        address best; // ─┐ slot: best passing designer so far (address(0) = none yet)
        Settled settled; // ─┘
        uint256 bounty;
        bytes32 draftHash;
        bytes32 rulesHash;
    }

    struct Entry {
        bytes32 commitment;
        bool committed;
        bool scored;
        uint32 order; // reveal order, 1-based; 0 = not revealed
    }

    address public verifier;
    uint256 public jobCount;
    mapping(uint256 => Job) internal _jobs;
    mapping(uint256 => mapping(address => Entry)) internal _entries;
    uint256 private _lock = 1; // 1 = free, 2 = entered (plain storage: no transient-storage dependency on Hedera)

    modifier nonReentrant() {
        if (_lock != 1) revert REENTRANT();
        _lock = 2;
        _;
        _lock = 1;
    }

    function _job(uint256 jobId) internal view returns (Job storage j) {
        j = _jobs[jobId];
        if (j.client == address(0)) revert NO_JOB();
    }

    function _commitmentOf(uint256 jobId, address designer, bytes32 layoutHash, bytes32 salt) internal pure returns (bytes32) {
        return keccak256(abi.encode(jobId, designer, layoutHash, salt));
    }

    /// @dev Records a new job for `client` whose `bounty` the caller has taken (or is about to take, under the lock)
    ///   into escrow. Callers hold the lock. `client` is msg.sender for postJob; JobBoardTokenViews.postJobWithPermit2
    ///   passes the signer its Permit2 transfer proves.
    function _recordJob(
        address client,
        uint256 bounty,
        bytes32 draftHash,
        bytes32 rulesHash,
        uint64 commitDl,
        uint64 revealDl,
        uint64 scoreDl
    ) internal returns (uint256 jobId) {
        if (!(block.timestamp < commitDl && commitDl < revealDl && revealDl < scoreDl)) revert BAD_DEADLINES();
        if (bounty == 0) revert BAD_AMOUNT();
        jobId = ++jobCount;
        Job storage j = _jobs[jobId];
        j.client = client;
        j.commitDl = commitDl;
        j.revealDl = revealDl;
        j.scoreDl = scoreDl;
        j.bounty = bounty;
        j.draftHash = draftHash;
        j.rulesHash = rulesHash;
        emit JobPosted(jobId, client, bounty, draftHash, rulesHash, commitDl, revealDl, scoreDl);
    }
}

/// @title JobBoardRules: the rules that move a job, and the owner's verifier setting
abstract contract JobBoardRules is JobBoardCore {
    address public immutable owner;

    constructor(address verifier_) {
        owner = msg.sender;
        verifier = verifier_;
        emit VerifierSet(address(0), verifier_);
    }

    /// @notice The owner sets the verifier; address(0) disables scoring entirely.
    function setVerifier(address verifier_) external nonReentrant {
        if (msg.sender != owner) revert NOT_OWNER();
        emit VerifierSet(verifier, verifier_);
        verifier = verifier_;
    }

    /// @notice Commit before commitDl, once per designer.
    function commit(uint256 jobId, bytes32 commitment) external nonReentrant {
        Job storage j = _job(jobId);
        if (block.timestamp >= j.commitDl) revert COMMIT_CLOSED();
        Entry storage e = _entries[jobId][msg.sender];
        if (e.committed) revert ALREADY_COMMITTED();
        e.committed = true;
        e.commitment = commitment;
        emit Committed(jobId, msg.sender, commitment);
    }

    /// @notice Reveal in [commitDl, revealDl); must match the commitment; once.
    function reveal(uint256 jobId, bytes32 layoutHash, bytes32 salt) external nonReentrant {
        Job storage j = _job(jobId);
        if (block.timestamp < j.commitDl || block.timestamp >= j.revealDl) revert REVEAL_WINDOW();
        Entry storage e = _entries[jobId][msg.sender];
        if (!e.committed || _commitmentOf(jobId, msg.sender, layoutHash, salt) != e.commitment) revert COMMIT_MISMATCH();
        if (e.order != 0) revert ALREADY_REVEALED();
        uint32 order = ++j.revealCount;
        e.order = order;
        emit Revealed(jobId, msg.sender, layoutHash, order);
    }

    /// @notice The verifier scores a revealed designer once, before scoreDl (also allowed during Reveal).
    /// The best passing score is tracked here so finalize needs no loop.
    function postScore(uint256 jobId, address designer, bool pass, uint32 areaMm2, bytes32 reportHash) external nonReentrant {
        Job storage j = _job(jobId);
        address v = verifier;
        if (v == address(0) || msg.sender != v) revert NOT_VERIFIER();
        if (block.timestamp >= j.scoreDl) revert SCORE_CLOSED();
        Entry storage e = _entries[jobId][designer];
        if (e.order == 0) revert NOT_REVEALED();
        if (e.scored) revert ALREADY_SCORED();
        e.scored = true;
        if (pass && (j.best == address(0) || areaMm2 < j.bestArea || (areaMm2 == j.bestArea && e.order < j.bestOrder))) {
            j.best = designer;
            j.bestArea = areaMm2;
            j.bestOrder = e.order;
        }
        emit Scored(jobId, designer, pass, areaMm2, reportHash);
    }

    /// @notice After scoreDl, with at least one pass: pay the bounty to the best designer. Anyone may call.
    function finalize(uint256 jobId) external nonReentrant {
        Job storage j = _job(jobId);
        if (j.settled != Settled.Open) revert SETTLED();
        if (block.timestamp < j.scoreDl) revert TOO_EARLY();
        address winner = j.best;
        if (winner == address(0)) revert NO_PASS();
        uint256 amount = j.bounty;
        j.settled = Settled.Finalized; // effects before the interaction
        emit Finalized(jobId, winner, amount, msg.sender);
        _payout(jobId, winner, amount);
    }

    /// @notice After scoreDl, with no pass: return the bounty to the client. Anyone may call.
    function refund(uint256 jobId) external nonReentrant {
        Job storage j = _job(jobId);
        if (j.settled != Settled.Open) revert SETTLED();
        if (block.timestamp < j.scoreDl) revert TOO_EARLY();
        if (j.best != address(0)) revert HAS_PASS();
        uint256 amount = j.bounty;
        address client = j.client;
        j.settled = Settled.Refunded;
        emit Refunded(jobId, client, amount, msg.sender);
        _payout(jobId, client, amount);
    }






    // ---- for the concrete boards ----

    /// @dev Records a new job whose `bounty` the caller has already taken into escrow. Callers hold the lock.
    function _postJob(uint256 bounty, bytes32 draftHash, bytes32 rulesHash, uint64 commitDl, uint64 revealDl, uint64 scoreDl)
        internal
        returns (uint256 jobId)
    {
        return _recordJob(msg.sender, bounty, draftHash, rulesHash, commitDl, revealDl, scoreDl);
    }

    /// @dev Pays a settled job's bounty out of escrow. Runs after the job is marked settled, under the lock.
    function _payout(uint256 jobId, address to, uint256 amount) internal virtual;
}

/// @title JobBoardViews: the job board's reads and print status events
/// @dev Safe to serve through DELEGATECALL: it declares no storage and no immutables of its own.
abstract contract JobBoardViews is JobBoardCore {
    /// @notice Open to anyone: readers trust only events from a listed manufacturer's address.
    function markPrinting(uint256 jobId, string calldata paymentTxId) external nonReentrant {
        if (_job(jobId).settled != Settled.Finalized) revert NOT_FINALIZED();
        emit PrintStarted(jobId, msg.sender, paymentTxId);
    }

    /// @notice Open to anyone: readers trust only events from a listed manufacturer's address.
    function markDone(uint256 jobId, bytes32 photoHash) external nonReentrant {
        if (_job(jobId).settled != Settled.Finalized) revert NOT_FINALIZED();
        emit PrintDone(jobId, msg.sender, photoHash);
    }

    /// @notice The commitment a designer must submit: keccak256(abi.encode(jobId, designer, layoutHash, salt)).
    /// Equal to packages/core `commitment()`.
    function commitmentOf(uint256 jobId, address designer, bytes32 layoutHash, bytes32 salt) external pure returns (bytes32) {
        return _commitmentOf(jobId, designer, layoutHash, salt);
    }

    /// @notice The stored job; reverts NO_JOB for an unknown id. `best` is the winner once settled == Finalized.
    function getJob(uint256 jobId) external view returns (Job memory) {
        return _job(jobId);
    }

    /// @notice One designer's entry for a job (zeroes if they never committed).
    function getEntry(uint256 jobId, address designer) external view returns (Entry memory) {
        _job(jobId);
        return _entries[jobId][designer];
    }
}
