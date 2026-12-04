// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {JobBoard} from "../src/JobBoard.sol";

// A designer (or client) that is a contract, with a configurable reaction to being paid.
contract ContractActor {
    enum Mode {
        Accept,
        Refuse, // receive() reverts
        Reenter, // receive() tries to re-enter the board
        Bomb, // receive() reverts with 512 kB of return data (~550k gas of its own memory)
        Burn // receive() burns all the gas it is given
    }

    JobBoard public immutable board;
    Mode public mode;
    uint256 public reenterJob;
    bytes public errFinalize;
    bytes public errRefund;
    bytes public errWithdraw;
    bytes public errCommit;
    uint256 public reentryAttempts;

    constructor(JobBoard b) payable {
        board = b;
    }

    function setMode(Mode m, uint256 jobId) external {
        mode = m;
        reenterJob = jobId;
    }

    function postJob(uint256 bounty, uint64 c, uint64 r, uint64 s) external returns (uint256) {
        return board.postJob{value: bounty}(bytes32(uint256(0xaa)), bytes32(uint256(0xbb)), c, r, s);
    }

    function commit(uint256 jobId, bytes32 layout, bytes32 salt) external {
        board.commit(jobId, board.commitmentOf(jobId, address(this), layout, salt));
    }

    function reveal(uint256 jobId, bytes32 layout, bytes32 salt) external {
        board.reveal(jobId, layout, salt);
    }

    function withdraw() external {
        board.withdraw();
    }

    receive() external payable {
        if (mode == Mode.Refuse) revert("no thanks");
        if (mode == Mode.Bomb) {
            assembly {
                revert(0, 512000)
            }
        }
        if (mode == Mode.Burn) {
            while (true) {}
        }
        if (mode == Mode.Reenter) {
            reentryAttempts++;
            try board.finalize(reenterJob) {} catch (bytes memory e) {
                errFinalize = e;
            }
            try board.refund(reenterJob) {} catch (bytes memory e) {
                errRefund = e;
            }
            try board.withdraw() {} catch (bytes memory e) {
                errWithdraw = e;
            }
            try board.commit(reenterJob, bytes32(0)) {} catch (bytes memory e) {
                errCommit = e;
            }
        }
    }
}
