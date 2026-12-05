// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {IJobBoardJobs} from "./Ratings.sol";

interface IJobBoardVerifier {
    function verifier() external view returns (address);
}

/// @title PrintEscrow: the print is paid into a lock, fabricated, and only then transferred
/// @notice The job's client locks a verified quote's amount for one manufacturer (after the job is finalized). The
/// manufacturer verifies the lock (the Locked event in the lock transaction) before it mills, marks the board delivered,
/// and is paid when the client releases, or automatically once the review window has passed without a dispute. Nothing
/// delivered by the deadline: anyone can return the money to the client. A dispute (client, inside the review window)
/// freezes the lock until the board's verifier, the market's neutral party, resolves it either way.
/// @dev Native value (HBAR on Hedera: msg.value in tinybars). No owner, no upgrade, no loops; every payout is the last
/// step of a non-reentrant function after the state change (checks-effects-interactions).
contract PrintEscrow {
    enum State {
        None,
        Locked,
        Delivered,
        Disputed,
        Released,
        Refunded
    }

    struct Lock {
        address client; // ─┐
        uint64 deliverBy; //  │ deadline for markDelivered
        uint32 reviewSeconds; // ─┘ how long the client has to dispute after delivery
        address payee; // ─┐
        uint64 deliveredAt; // ─┘
        State state;
        uint256 jobId;
        uint256 amount;
        bytes32 quoteHash; // hashJson of the payment requirements the client verified
    }

    IJobBoardJobs public immutable board;
    uint32 public constant MAX_REVIEW = 7 days;
    uint256 public lockCount;
    mapping(uint256 => Lock) internal _locks;
    uint256 private _lock = 1;

    event Locked(uint256 indexed lockId, uint256 indexed jobId, address indexed payee, address client, uint256 amount, bytes32 quoteHash, uint64 deliverBy, uint32 reviewSeconds);
    event Delivered(uint256 indexed lockId, bytes32 photoHash);
    event Disputed(uint256 indexed lockId, bytes32 reasonHash);
    event Released(uint256 indexed lockId, address indexed payee, uint256 amount, address caller);
    event Refunded(uint256 indexed lockId, address indexed client, uint256 amount, address caller);

    error REENTRANT();
    error NOT_CLIENT();
    error NOT_FINALIZED();
    error NOT_PAYEE();
    error NOT_ARBITER();
    error BAD_AMOUNT();
    error BAD_PAYEE();
    error BAD_DEADLINE();
    error BAD_STATE();
    error TOO_LATE();
    error TOO_EARLY();
    error NO_LOCK();
    error PAYOUT_FAILED();

    modifier nonReentrant() {
        if (_lock != 1) revert REENTRANT();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(IJobBoardJobs board_) {
        board = board_;
    }

    function getLock(uint256 lockId) external view returns (Lock memory l) {
        l = _locks[lockId];
        if (l.state == State.None) revert NO_LOCK();
    }

    /// @notice Lock msg.value for `payee` to print job `jobId`. Only the job's client, only after Finalized.
    function lock(uint256 jobId, address payee, bytes32 quoteHash, uint64 deliverBy, uint32 reviewSeconds) external payable nonReentrant returns (uint256 lockId) {
        if (msg.value == 0) revert BAD_AMOUNT();
        if (payee == address(0) || payee == msg.sender) revert BAD_PAYEE();
        if (deliverBy <= block.timestamp || reviewSeconds == 0 || reviewSeconds > MAX_REVIEW) revert BAD_DEADLINE();
        IJobBoardJobs.Job memory j = board.getJob(jobId);
        if (msg.sender != j.client) revert NOT_CLIENT();
        if (j.settled != IJobBoardJobs.Settled.Finalized) revert NOT_FINALIZED();
        lockId = ++lockCount;
        _locks[lockId] = Lock({
            client: msg.sender, deliverBy: deliverBy, reviewSeconds: reviewSeconds, payee: payee, deliveredAt: 0,
            state: State.Locked, jobId: jobId, amount: msg.value, quoteHash: quoteHash
        });
        emit Locked(lockId, jobId, payee, msg.sender, msg.value, quoteHash, deliverBy, reviewSeconds);
    }

    /// @notice The manufacturer says the board is made (photoHash: the photo in the file store), before the deadline.
    function markDelivered(uint256 lockId, bytes32 photoHash) external nonReentrant {
        Lock storage l = _get(lockId);
        if (msg.sender != l.payee) revert NOT_PAYEE();
        if (l.state != State.Locked) revert BAD_STATE();
        if (block.timestamp > l.deliverBy) revert TOO_LATE();
        l.state = State.Delivered;
        l.deliveredAt = uint64(block.timestamp);
        emit Delivered(lockId, photoHash);
    }

    /// @notice The client pays out at any time before a refund or dispute; anyone may once the review window passed.
    function release(uint256 lockId) external nonReentrant {
        Lock storage l = _get(lockId);
        if (msg.sender == l.client) {
            if (l.state != State.Locked && l.state != State.Delivered) revert BAD_STATE();
        } else {
            if (l.state != State.Delivered) revert BAD_STATE();
            if (block.timestamp < uint256(l.deliveredAt) + l.reviewSeconds) revert TOO_EARLY();
        }
        _payPayee(lockId, l);
    }

    /// @notice Nothing delivered by the deadline: anyone returns the money to the client. The payee may also give up early.
    function refund(uint256 lockId) external nonReentrant {
        Lock storage l = _get(lockId);
        if (l.state != State.Locked) revert BAD_STATE();
        if (msg.sender != l.payee && block.timestamp <= l.deliverBy) revert TOO_EARLY();
        _refundClient(lockId, l);
    }

    /// @notice The client contests a delivery inside the review window; the lock waits for the arbiter.
    function dispute(uint256 lockId, bytes32 reasonHash) external nonReentrant {
        Lock storage l = _get(lockId);
        if (msg.sender != l.client) revert NOT_CLIENT();
        if (l.state != State.Delivered) revert BAD_STATE();
        if (block.timestamp >= uint256(l.deliveredAt) + l.reviewSeconds) revert TOO_LATE();
        l.state = State.Disputed;
        emit Disputed(lockId, reasonHash);
    }

    /// @notice The board's verifier settles a dispute: pay the manufacturer or refund the client.
    function resolve(uint256 lockId, bool payPayee) external nonReentrant {
        Lock storage l = _get(lockId);
        if (msg.sender != IJobBoardVerifier(address(board)).verifier()) revert NOT_ARBITER();
        if (l.state != State.Disputed) revert BAD_STATE();
        if (payPayee) _payPayee(lockId, l);
        else _refundClient(lockId, l);
    }

    function _get(uint256 lockId) internal view returns (Lock storage l) {
        l = _locks[lockId];
        if (l.state == State.None) revert NO_LOCK();
    }

    function _payPayee(uint256 lockId, Lock storage l) internal {
        l.state = State.Released;
        uint256 amount = l.amount;
        address to = l.payee;
        emit Released(lockId, to, amount, msg.sender);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert PAYOUT_FAILED();
    }

    function _refundClient(uint256 lockId, Lock storage l) internal {
        l.state = State.Refunded;
        uint256 amount = l.amount;
        address to = l.client;
        emit Refunded(lockId, to, amount, msg.sender);
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert PAYOUT_FAILED();
    }
}
