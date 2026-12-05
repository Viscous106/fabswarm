// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {JobBoardRules, JobBoardViews} from "./JobBoardCore.sol";
import {SafeToken} from "./SafeToken.sol";

/// @title JobBoardToken: the PCB job board with the bounty escrowed in an ERC-20 (Tachi on Bitcoin)
/// @notice Same market rules, events, errors and functions as JobBoard (both are built from JobBoardCore.sol). Only
///   the money differs: the client approves the board, then `postJob(..., bounty)` pulls `bounty` tokens into escrow,
///   and finalize or refund transfers them out. Tachi's EVM cannot hold native BTC (a call with value fails), so a
///   token is the only way to escrow a bounty there.
/// @dev Tachi caps every transaction at 1,000,000 gas, deploys included, and the whole board does not fit. So this
///   contract holds the rules and the money, and every other call (getJob, getEntry, commitmentOf, markPrinting,
///   markDone) goes through `fallback` to `views`, a JobBoardTokenViews deployed first and fixed here forever.
///   DELEGATECALL runs that code on this contract's storage, so the reads see the real jobs and the print events come
///   from this board's address; called directly, the views contract only sees its own empty storage.
///   Payouts are pushed and must succeed: with a standard ERC-20 a transfer to a nonzero address cannot be refused by
///   the recipient (no hooks), so the pull-payment fallback of the native board is not needed. A token that can block
///   transfers (pausable, blocklists) must not be used: it could hold a settled job's payout hostage.
contract JobBoardToken is JobBoardRules {
    using SafeToken for address;

    /// @notice The ERC-20 the bounties are paid in.
    address public immutable token;
    /// @notice The code that serves this board's reads and print events (JobBoardTokenViews).
    address public immutable views;

    constructor(address verifier_, address token_, address views_) JobBoardRules(verifier_) {
        token = token_;
        views = views_;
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

/// @title JobBoardTokenViews: the reads and print events of a JobBoardToken, served to it through DELEGATECALL
/// @dev Declares no storage and no immutables: it must only ever run on a JobBoardToken's storage.
contract JobBoardTokenViews is JobBoardViews {}
