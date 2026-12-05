// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

/// @notice The part of the job board Ratings reads. Both boards (Hedera JobBoard, Tachi JobBoardToken) serve it.
interface IJobBoardJobs {
    enum Settled {
        Open,
        Finalized,
        Refunded
    }

    struct Job {
        address client;
        uint64 commitDl;
        uint64 revealDl;
        uint64 scoreDl;
        uint32 revealCount;
        uint32 bestArea;
        uint32 bestOrder;
        address best;
        Settled settled;
        uint256 bounty;
        bytes32 draftHash;
        bytes32 rulesHash;
    }

    function getJob(uint256 jobId) external view returns (Job memory);
}

/// @title Ratings: reputation earned on the job board, not claimed by the agent
/// @notice A job's client rates the job's winning designer and the manufacturer that printed it, once each, after the
/// job is finalized. Each rating is weighted by the job's bounty, so a high score bought with self-dealing costs a real
/// bounty (plus the verifier's fee and gas) per job. Nothing here can be written by the rated agent itself.
/// @dev Sits NEXT TO the board (it only calls getJob), so the board's ABI and deployments stay as they are.
///   - DESIGNER: the subject must be the job's winner (`best` of a Finalized job).
///   - MANUFACTURER: the contract cannot see the print payment (native transfer or x402, off the board), so it records
///     whom the client names; readers count it only for a manufacturer whose PrintStarted for that job came from its own
///     address (the board's event). The client cannot name itself.
///   No loops, no value, no owner: nothing to pause or upgrade.
contract Ratings {
    enum Role {
        Designer,
        Manufacturer
    }

    struct Score {
        uint64 count; // ratings received
        uint64 sum; // sum of scores (1..5)
        uint128 weight; // sum of the rated jobs' bounties
        uint256 weightedSum; // sum of score * bounty
    }

    IJobBoardJobs public immutable board;

    mapping(address => mapping(Role => Score)) internal _scores;
    mapping(uint256 => mapping(Role => address)) public ratedSubject; // address(0) = not rated yet

    event Rated(uint256 indexed jobId, address indexed subject, Role indexed role, uint8 score, uint256 bounty, address client, bytes32 noteHash);

    error NOT_CLIENT();
    error NOT_FINALIZED();
    error NOT_WINNER();
    error ALREADY_RATED();
    error BAD_SCORE();
    error BAD_SUBJECT();

    constructor(IJobBoardJobs board_) {
        board = board_;
    }

    /// @param score 1 (bad) to 5 (excellent)
    /// @param noteHash optional hash of a review file (FilesPort), 0 for none
    function rate(uint256 jobId, address subject, Role role, uint8 score, bytes32 noteHash) external {
        if (score < 1 || score > 5) revert BAD_SCORE();
        IJobBoardJobs.Job memory j = board.getJob(jobId); // reverts NO_JOB for an unknown id
        if (msg.sender != j.client) revert NOT_CLIENT();
        if (j.settled != IJobBoardJobs.Settled.Finalized) revert NOT_FINALIZED();
        if (subject == address(0) || subject == j.client) revert BAD_SUBJECT();
        if (role == Role.Designer && subject != j.best) revert NOT_WINNER();
        if (ratedSubject[jobId][role] != address(0)) revert ALREADY_RATED();

        ratedSubject[jobId][role] = subject;
        Score storage s = _scores[subject][role];
        s.count += 1;
        s.sum += score;
        s.weight += uint128(j.bounty);
        s.weightedSum += uint256(score) * j.bounty;
        emit Rated(jobId, subject, role, score, j.bounty, msg.sender, noteHash);
    }

    /// @notice An agent's record in one role. Average = sum / count; bounty-weighted average = weightedSum / weight.
    function scoreOf(address subject, Role role) external view returns (Score memory) {
        return _scores[subject][role];
    }
}
