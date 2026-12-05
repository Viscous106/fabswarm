// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {Test, Vm} from "./utils/Test.sol";
import {JobBoard} from "../src/JobBoard.sol";
import {JobBoardCore} from "../src/JobBoardCore.sol";
import {JobBoardToken, JobBoardTokenViews} from "../src/JobBoardToken.sol";
import {FabToken} from "../src/FabToken.sol";
import {IJobBoardJobs, Ratings} from "../src/Ratings.sol";

contract RatingsTest is Test {
    address constant CLIENT = address(0xc1);
    address constant D1 = address(0xd1);
    address constant D2 = address(0xd2);
    address constant MILL = address(0xa1);
    address constant VERIFIER = address(0xfe);
    address constant STRANGER = address(0xbb);
    uint64 constant COMMIT_DL = 1100;
    uint64 constant REVEAL_DL = 1200;
    uint64 constant SCORE_DL = 1300;
    uint256 constant BOUNTY = 300_000_000;

    JobBoard board;
    Ratings ratings;

    function setUp() public {
        vm.warp(1000);
        board = new JobBoard(VERIFIER);
        ratings = new Ratings(IJobBoardJobs(address(board)));
        vm.deal(CLIENT, 10 * BOUNTY);
    }

    // A job on the native board, run to Finalized with D1 the winner (D2 revealed but failed).
    function _finalizedJob(uint256 bounty) internal returns (uint256 jobId) {
        uint64 t = uint64(block.timestamp);
        vm.prank(CLIENT);
        jobId = board.postJob{value: bounty}(bytes32(uint256(0xaa)), bytes32(uint256(0xbb)), t + 100, t + 200, t + 300);
        bytes32 c1 = board.commitmentOf(jobId, D1, bytes32(uint256(0x11)), bytes32(uint256(1)));
        vm.prank(D1);
        board.commit(jobId, c1);
        bytes32 c2 = board.commitmentOf(jobId, D2, bytes32(uint256(0x22)), bytes32(uint256(2)));
        vm.prank(D2);
        board.commit(jobId, c2);
        vm.warp(t + 150);
        vm.prank(D1);
        board.reveal(jobId, bytes32(uint256(0x11)), bytes32(uint256(1)));
        vm.prank(D2);
        board.reveal(jobId, bytes32(uint256(0x22)), bytes32(uint256(2)));
        vm.prank(VERIFIER);
        board.postScore(jobId, D1, true, 812, bytes32(uint256(0x33)));
        vm.prank(VERIFIER);
        board.postScore(jobId, D2, false, 500, bytes32(uint256(0x34)));
        vm.warp(t + 300);
        vm.prank(CLIENT);
        board.finalize(jobId);
    }

    function test_theClientRatesTheWinnerAndTheManufacturerOnceEach() public {
        uint256 jobId = _finalizedJob(BOUNTY);
        vm.recordLogs();
        vm.prank(CLIENT);
        ratings.rate(jobId, D1, Ratings.Role.Designer, 5, bytes32(0));
        vm.prank(CLIENT);
        ratings.rate(jobId, MILL, Ratings.Role.Manufacturer, 4, bytes32(uint256(0x77)));

        Ratings.Score memory d = ratings.scoreOf(D1, Ratings.Role.Designer);
        assertEq(d.count, 1, "designer count");
        assertEq(d.sum, 5, "designer sum");
        assertEq(d.weight, BOUNTY, "designer weight");
        assertEq(d.weightedSum, 5 * BOUNTY, "designer weighted");
        Ratings.Score memory m = ratings.scoreOf(MILL, Ratings.Role.Manufacturer);
        assertEq(m.count, 1, "mill count");
        assertEq(m.sum, 4, "mill sum");
        assertEq(ratings.ratedSubject(jobId, Ratings.Role.Manufacturer), MILL, "rated subject");
        // a rating in one role is not a rating in the other
        assertEq(ratings.scoreOf(D1, Ratings.Role.Manufacturer).count, 0, "role separation");

        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2, "two logs");
        assertEq(logs[1].topics[0], Ratings.Rated.selector, "Rated");
        assertEq(address(uint160(uint256(logs[1].topics[2]))), MILL, "subject topic");
        (uint8 score, uint256 bounty, address client, bytes32 note) = abi.decode(logs[1].data, (uint8, uint256, address, bytes32));
        assertEq(score, 4, "event score");
        assertEq(bounty, BOUNTY, "event bounty");
        assertEq(client, CLIENT, "event client");
        assertEq(note, bytes32(uint256(0x77)), "event note");

        vm.prank(CLIENT);
        vm.expectRevert(Ratings.ALREADY_RATED.selector);
        ratings.rate(jobId, MILL, Ratings.Role.Manufacturer, 1, bytes32(0));
        vm.prank(CLIENT);
        vm.expectRevert(Ratings.ALREADY_RATED.selector);
        ratings.rate(jobId, D1, Ratings.Role.Designer, 1, bytes32(0));
    }

    function test_ratingsAccumulateAndAreWeightedByTheBounty() public {
        uint256 a = _finalizedJob(BOUNTY);
        uint256 b = _finalizedJob(3 * BOUNTY);
        vm.startPrank(CLIENT);
        ratings.rate(a, MILL, Ratings.Role.Manufacturer, 1, bytes32(0));
        ratings.rate(b, MILL, Ratings.Role.Manufacturer, 5, bytes32(0));
        vm.stopPrank();
        Ratings.Score memory m = ratings.scoreOf(MILL, Ratings.Role.Manufacturer);
        assertEq(m.count, 2, "count");
        assertEq(m.sum, 6, "plain average 3");
        assertEq(m.weight, 4 * BOUNTY, "weight");
        assertEq(m.weightedSum / m.weight, 4, "weighted average 4: the bigger job counts more");
    }

    function test_onlyTheJobsClientMayRate() public {
        uint256 jobId = _finalizedJob(BOUNTY);
        for (uint256 i = 0; i < 3; i++) {
            address who = [D1, MILL, STRANGER][i];
            vm.prank(who);
            vm.expectRevert(Ratings.NOT_CLIENT.selector);
            ratings.rate(jobId, MILL, Ratings.Role.Manufacturer, 5, bytes32(0));
        }
        // the winner cannot rate itself as a designer either
        vm.prank(D1);
        vm.expectRevert(Ratings.NOT_CLIENT.selector);
        ratings.rate(jobId, D1, Ratings.Role.Designer, 5, bytes32(0));
    }

    function test_onlyAFinalizedJobCanBeRated() public {
        uint64 t = uint64(block.timestamp);
        vm.prank(CLIENT);
        uint256 jobId = board.postJob{value: BOUNTY}(bytes32(uint256(0xaa)), bytes32(uint256(0xbb)), t + 100, t + 200, t + 300);
        vm.prank(CLIENT);
        vm.expectRevert(Ratings.NOT_FINALIZED.selector);
        ratings.rate(jobId, MILL, Ratings.Role.Manufacturer, 5, bytes32(0));
        // refunded (no passing layout) is not finalized either
        vm.warp(t + 300);
        vm.prank(CLIENT);
        board.refund(jobId);
        vm.prank(CLIENT);
        vm.expectRevert(Ratings.NOT_FINALIZED.selector);
        ratings.rate(jobId, MILL, Ratings.Role.Manufacturer, 5, bytes32(0));
    }

    function test_theDesignerRatingMustNameTheWinner() public {
        uint256 jobId = _finalizedJob(BOUNTY);
        vm.prank(CLIENT);
        vm.expectRevert(Ratings.NOT_WINNER.selector);
        ratings.rate(jobId, D2, Ratings.Role.Designer, 5, bytes32(0)); // D2 revealed but did not win
    }

    function test_badScoresAndSubjectsAreRefused() public {
        uint256 jobId = _finalizedJob(BOUNTY);
        vm.startPrank(CLIENT);
        vm.expectRevert(Ratings.BAD_SCORE.selector);
        ratings.rate(jobId, MILL, Ratings.Role.Manufacturer, 0, bytes32(0));
        vm.expectRevert(Ratings.BAD_SCORE.selector);
        ratings.rate(jobId, MILL, Ratings.Role.Manufacturer, 6, bytes32(0));
        vm.expectRevert(Ratings.BAD_SUBJECT.selector);
        ratings.rate(jobId, CLIENT, Ratings.Role.Manufacturer, 5, bytes32(0)); // no rating yourself
        vm.expectRevert(Ratings.BAD_SUBJECT.selector);
        ratings.rate(jobId, address(0), Ratings.Role.Manufacturer, 5, bytes32(0));
        vm.stopPrank();
    }

    function test_anUnknownJobReverts() public {
        vm.prank(CLIENT);
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        ratings.rate(99, MILL, Ratings.Role.Manufacturer, 5, bytes32(0));
    }

    // The Tachi board serves getJob through its views (DELEGATECALL): Ratings reads it the same way.
    function test_worksWithTheTokenBoardToo() public {
        FabToken tok = new FabToken();
        JobBoardTokenViews views = new JobBoardTokenViews();
        JobBoardToken tb = new JobBoardToken(VERIFIER, address(tok), address(views), address(0));
        Ratings tr = new Ratings(IJobBoardJobs(address(tb)));
        tok.mint(CLIENT, BOUNTY);
        vm.prank(CLIENT);
        tok.approve(address(tb), BOUNTY);
        uint64 t = uint64(block.timestamp);
        vm.prank(CLIENT);
        uint256 jobId = tb.postJob(bytes32(uint256(0xaa)), bytes32(uint256(0xbb)), t + 100, t + 200, t + 300, BOUNTY);
        bytes32 c1 = JobBoardTokenViews(address(tb)).commitmentOf(jobId, D1, bytes32(uint256(0x11)), bytes32(uint256(1)));
        vm.prank(D1);
        tb.commit(jobId, c1);
        vm.warp(t + 150);
        vm.prank(D1);
        tb.reveal(jobId, bytes32(uint256(0x11)), bytes32(uint256(1)));
        vm.prank(VERIFIER);
        tb.postScore(jobId, D1, true, 812, bytes32(uint256(0x33)));
        vm.warp(t + 300);
        vm.prank(CLIENT);
        tb.finalize(jobId);

        vm.prank(CLIENT);
        tr.rate(jobId, D1, Ratings.Role.Designer, 5, bytes32(0));
        assertEq(tr.scoreOf(D1, Ratings.Role.Designer).weight, BOUNTY, "token board weight");
    }
}
