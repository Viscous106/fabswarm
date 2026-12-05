// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {JobBoardRules, JobBoardViews} from "./JobBoardCore.sol";
import {SafeToken} from "./SafeToken.sol";
import {ISignatureTransfer} from "permit2/src/interfaces/ISignatureTransfer.sol";

/// @title JobBoardToken: the PCB job board with the bounty escrowed in an ERC-20 (Tachi on Bitcoin)
/// @notice Same market rules, events, errors and functions as JobBoard (both are built from JobBoardCore.sol). Only
///   the money differs: the client approves the board, then `postJob(..., bounty)` pulls `bounty` tokens into escrow,
///   and finalize or refund transfers them out. Or, without approving the board, the client signs one Uniswap Permit2
///   transfer whose witness is the job's terms, and anyone (the client or a relayer) submits `postJobWithPermit2`
///   (served by JobBoardTokenViews, below). Tachi's EVM cannot hold native BTC (a call with value fails), so a token is
///   the only way to escrow a bounty there.
/// @dev Tachi caps every transaction at 1,000,000 gas, deploys included, and the whole board does not fit. So this
///   contract holds the rules and the money, and every other call (getJob, getEntry, commitmentOf, markPrinting,
///   markDone, postJobWithPermit2) goes through `fallback` to `views`, a JobBoardTokenViews deployed first and fixed
///   here forever. DELEGATECALL runs that code on this contract's storage, so the reads see the real jobs and the
///   events come from this board's address; called directly, the views contract only sees its own empty storage.
///   Payouts are pushed and must succeed: with a standard ERC-20 a transfer to a nonzero address cannot be refused by
///   the recipient (no hooks), so the pull-payment fallback of the native board is not needed. A token that can block
///   transfers (pausable, blocklists) must not be used: it could hold a settled job's payout hostage.
contract JobBoardToken is JobBoardRules {
    using SafeToken for address;

    /// @notice The ERC-20 the bounties are paid in.
    address public immutable token;
    /// @notice The code that serves this board's reads and print events (JobBoardTokenViews).
    address public immutable views;
    /// @notice Uniswap Permit2 (its SignatureTransfer half). address(0) disables postJobWithPermit2 (it reverts).
    address public immutable permit2;

    constructor(address verifier_, address token_, address views_, address permit2_) JobBoardRules(verifier_) {
        token = token_;
        views = views_;
        permit2 = permit2_;
    }

    /// @notice Post a job; `bounty` tokens move from the caller into escrow (approve the board first).
    function postJob(bytes32 draftHash, bytes32 rulesHash, uint64 commitDl, uint64 revealDl, uint64 scoreDl, uint256 bounty)
        external
        nonReentrant
        returns (uint256 jobId)
    {
        jobId = _postJob(bounty, draftHash, rulesHash, commitDl, revealDl, scoreDl);
        token.pull(msg.sender, bounty);
    }

    function _payout(uint256, address to, uint256 amount) internal override {
        token.push(to, amount);
    }

    /// @dev Every other selector runs JobBoardTokenViews' code on this board's storage; its result or revert is passed on.
    fallback() external {
        address v = views;
        assembly ("memory-safe") {
            let p := mload(0x40) // free memory: nothing is written below it
            calldatacopy(p, 0, calldatasize())
            let ok := delegatecall(gas(), v, p, calldatasize(), 0, 0)
            returndatacopy(p, 0, returndatasize())
            if iszero(ok) { revert(p, returndatasize()) }
            return(p, returndatasize())
        }
    }
}

/// @title JobBoardTokenViews: the reads, print events and Permit2 posting of a JobBoardToken, served to it through
///   DELEGATECALL
/// @dev Declares no storage and no immutables: it must only ever run on a JobBoardToken's storage. The token and the
///   Permit2 address are read from the board itself (address(this) under DELEGATECALL), so they cannot disagree with
///   it. Called directly, postJobWithPermit2 reverts: this contract has no token() or permit2() to read.
contract JobBoardTokenViews is JobBoardViews {
    /// @notice A Permit2 permit for a token other than the board's.
    error BAD_TOKEN();

    /// @notice The EIP-712 type of the job terms a Permit2 signature carries as its witness.
    bytes32 public constant POST_JOB_TYPEHASH = keccak256(
        "PostJob(bytes32 draftHash,bytes32 rulesHash,uint64 commitDl,uint64 revealDl,uint64 scoreDl,uint256 bounty)"
    );
    /// @notice Permit2's witnessTypeString for PostJob: the witness field, then every referenced type, sorted by name.
    string public constant WITNESS_TYPE_STRING =
        "PostJob witness)PostJob(bytes32 draftHash,bytes32 rulesHash,uint64 commitDl,uint64 revealDl,uint64 scoreDl,uint256 bounty)TokenPermissions(address token,uint256 amount)";

    /// @notice Post a job for `client`, funded by the client's Permit2 signature instead of an approve to the board.
    ///   The client signs Permit2's PermitWitnessTransferFrom (domain: name "Permit2", the chain id, the Permit2
    ///   address) with permitted = (board token, amount >= bounty), spender = the board, a fresh unordered nonce, a
    ///   deadline, and witness = PostJob(draftHash, rulesHash, commitDl, revealDl, scoreDl, bounty).
    ///   Anyone may submit it. The client is not msg.sender but the signer Permit2 checks, the bounty always goes to
    ///   the board, and every job term is in the signed witness, so a relayer cannot change the terms, the bounty or the
    ///   client (Permit2 reverts InvalidSigner), reuse the signature (InvalidNonce) or use it late (SignatureExpired).
    ///   The relayer only pays the gas; the job's client (who gets any refund) is `client`.
    /// @dev The client must have approved Permit2 for the token once (the usual Permit2 setup). The job is recorded
    ///   before the transfer, under the lock; if the transfer fails, the whole call reverts and nothing is recorded.
    function postJobWithPermit2(
        address client,
        bytes32 draftHash,
        bytes32 rulesHash,
        uint64 commitDl,
        uint64 revealDl,
        uint64 scoreDl,
        uint256 bounty,
        ISignatureTransfer.PermitTransferFrom calldata permit,
        bytes calldata signature
    ) external nonReentrant returns (uint256 jobId) {
        if (permit.permitted.token != JobBoardToken(address(this)).token()) revert BAD_TOKEN();
        jobId = _recordJob(client, bounty, draftHash, rulesHash, commitDl, revealDl, scoreDl);
        _pull(client, bounty, keccak256(abi.encode(POST_JOB_TYPEHASH, draftHash, rulesHash, commitDl, revealDl, scoreDl, bounty)), permit, signature);
    }

    /// @dev Split out of postJobWithPermit2 only to stay within the legacy pipeline's stack limit.
    function _pull(
        address client,
        uint256 bounty,
        bytes32 witness,
        ISignatureTransfer.PermitTransferFrom calldata permit,
        bytes calldata signature
    ) private {
        ISignatureTransfer(JobBoardToken(address(this)).permit2()).permitWitnessTransferFrom(
            permit,
            ISignatureTransfer.SignatureTransferDetails({to: address(this), requestedAmount: bounty}),
            client,
            witness,
            WITNESS_TYPE_STRING,
            signature
        );
    }
}
