// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {JobBoardRules, JobBoardViews} from "./JobBoardCore.sol";

/// @title JobBoard: the on-chain job board of the PCB market, paid in the chain's native value (Hedera, anvil)
/// @notice The market rules and reads live in JobBoardCore.sol (shared with JobBoardToken); this contract adds how the bounty moves.
/// @dev Units: the bounty is `msg.value` exactly as the chain reports it (tinybars on Hedera, wei on a native EVM
///   chain). It is never scaled here; adapters convert at their boundary.
///   Payouts use `call{value:}` (never transfer/send, which cannot create Hedera hollow accounts). A payout the
///   recipient refuses is credited to `owed` and can be pulled with `withdraw`, so a hostile winner or client can
///   delay only their own money, never settle a job twice.
contract JobBoard is JobBoardRules, JobBoardViews {
    error NOTHING_OWED();
    error PAY_FAILED();

    event PayoutDeferred(uint256 indexed jobId, address indexed to, uint256 amount);
    event Withdrawn(address indexed to, uint256 amount);

    mapping(address => uint256) public owed;

    constructor(address verifier_) JobBoardRules(verifier_) {}

    /// @notice Post a job; the bounty is msg.value and stays in escrow until finalize or refund.
    function postJob(bytes32 draftHash, bytes32 rulesHash, uint64 commitDl, uint64 revealDl, uint64 scoreDl)
        external
        payable
        nonReentrant
        returns (uint256 jobId)
    {
        return _postJob(msg.value, draftHash, rulesHash, commitDl, revealDl, scoreDl);
    }

    /// @notice Pull a payout that a push in finalize/refund could not deliver.
    function withdraw() external nonReentrant {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert NOTHING_OWED();
        owed[msg.sender] = 0;
        emit Withdrawn(msg.sender, amount);
        if (!_send(msg.sender, amount)) revert PAY_FAILED();
    }

    // Push the payout; if the recipient refuses it, credit it for withdraw() instead of locking the job.
    function _payout(uint256 jobId, address to, uint256 amount) internal override {
        if (!_send(to, amount)) {
            owed[to] += amount;
            emit PayoutDeferred(jobId, to, amount);
        }
    }

    // call{value:} with all remaining gas but without copying return data (no return-data bomb).
    function _send(address to, uint256 amount) private returns (bool ok) {
        assembly ("memory-safe") {
            ok := call(gas(), to, amount, 0, 0, 0, 0)
        }
    }
}
