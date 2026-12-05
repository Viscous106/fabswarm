// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {Test, Vm} from "./utils/Test.sol";
import {JobBoardCore} from "../src/JobBoardCore.sol";
import {JobBoardToken, JobBoardTokenViews} from "../src/JobBoardToken.sol";
import {FabToken} from "../src/FabToken.sol";
import {SafeToken} from "../src/SafeToken.sol";

// The token board (Tachi). The market rules are JobBoardCore's and are covered case by case in JobBoard.t.sol; this
// suite covers what is different here: the bounty moves as an ERC-20, and the reads and print events are served by a
// separate JobBoardTokenViews through DELEGATECALL, on the board's own storage and from the board's address.
contract JobBoardTokenTest is Test {
    address constant CLIENT = address(0xc1);
    address constant D1 = address(0xd1);
    address constant D2 = address(0xd2);
    address constant MILL = address(0xa1);
    address constant VERIFIER = address(0xfe);
    uint64 constant COMMIT_DL = 1100;
    uint64 constant REVEAL_DL = 1200;
    uint64 constant SCORE_DL = 1300;
    uint256 constant BOUNTY = 300_000_000;
    uint256 constant START = 1_000_000_000;

    FabToken tok;
    JobBoardTokenViews views;
    JobBoardToken board;
    uint256 jobId;

    function setUp() public {
        vm.warp(1000);
        tok = new FabToken();
        views = new JobBoardTokenViews();
        board = new JobBoardToken(VERIFIER, address(tok), address(views), address(0));
        tok.mint(CLIENT, START);
        vm.prank(CLIENT);
        tok.approve(address(board), type(uint256).max);
        jobId = _post(BOUNTY);
    }

    function _post(uint256 bounty) internal returns (uint256) {
        vm.prank(CLIENT);
        return board.postJob(bytes32(uint256(0xaa)), bytes32(uint256(0xbb)), COMMIT_DL, REVEAL_DL, SCORE_DL, bounty);
    }

    // The views, typed (the board itself has no getJob in its ABI: the fallback serves it).
    function _v() internal view returns (JobBoardTokenViews) {
        return JobBoardTokenViews(address(board));
    }

    function _enter(address d, bytes32 layout, bytes32 salt) internal {
        bytes32 c = _v().commitmentOf(jobId, d, layout, salt);
        vm.prank(d);
        board.commit(jobId, c);
    }

    function _reveal(address d, bytes32 layout, bytes32 salt) internal {
        vm.prank(d);
        board.reveal(jobId, layout, salt);
    }

    function _score(address d, bool pass, uint32 area) internal {
        vm.prank(VERIFIER);
        board.postScore(jobId, d, pass, area, bytes32(uint256(0x33)));
    }

    // ================= the bounty as a token =================

    function test_postJobPullsTheBountyIntoEscrow() public view {
        assertEq(tok.balanceOf(CLIENT), START - BOUNTY, "client paid the bounty");
        assertEq(tok.balanceOf(address(board)), BOUNTY, "board holds it");
        assertEq(_v().getJob(jobId).bounty, BOUNTY, "recorded");
        assertEq(_v().getJob(jobId).client, CLIENT, "client recorded");
    }

    function test_postJobWithoutAllowanceOrBalanceMovesNothing() public {
        vm.prank(CLIENT);
        tok.approve(address(board), 0);
        vm.expectRevert(SafeToken.TRANSFER_FAILED.selector);
        _post(1);
        assertEq(board.jobCount(), 1, "no job recorded");

        address poor = address(0xbad);
        vm.prank(poor);
        tok.approve(address(board), type(uint256).max);
        vm.prank(poor);
        vm.expectRevert(SafeToken.TRANSFER_FAILED.selector);
        board.postJob(bytes32(0), bytes32(0), COMMIT_DL, REVEAL_DL, SCORE_DL, 1);
    }

    function test_zeroBountyAndBadDeadlinesAreRefused() public {
        vm.prank(CLIENT);
        vm.expectRevert(JobBoardCore.BAD_AMOUNT.selector);
        board.postJob(bytes32(0), bytes32(0), COMMIT_DL, REVEAL_DL, SCORE_DL, 0);
        vm.prank(CLIENT);
        vm.expectRevert(JobBoardCore.BAD_DEADLINES.selector);
        board.postJob(bytes32(0), bytes32(0), REVEAL_DL, COMMIT_DL, SCORE_DL, 1);
    }

    function test_finalizePaysTheWinnerInTokensOnce() public {
        _enter(D1, bytes32(uint256(0x11)), bytes32(uint256(1)));
        _enter(D2, bytes32(uint256(0x22)), bytes32(uint256(2)));
        vm.warp(1150);
        _reveal(D1, bytes32(uint256(0x11)), bytes32(uint256(1)));
        _reveal(D2, bytes32(uint256(0x22)), bytes32(uint256(2)));
        _score(D1, true, 500);
        _score(D2, true, 400); // smaller area wins
        vm.warp(SCORE_DL);
        board.finalize(jobId);
        assertEq(tok.balanceOf(D2), BOUNTY, "winner paid");
        assertEq(tok.balanceOf(address(board)), 0, "escrow empty");
        assertEq(_v().getJob(jobId).best, D2, "winner recorded");
        vm.expectRevert(JobBoardCore.SETTLED.selector);
        board.finalize(jobId);
    }

    function test_refundReturnsTheTokensWhenNothingPassed() public {
        _enter(D1, bytes32(uint256(0x11)), bytes32(uint256(1)));
        vm.warp(1150);
        _reveal(D1, bytes32(uint256(0x11)), bytes32(uint256(1)));
        _score(D1, false, 100);
        vm.warp(SCORE_DL);
        vm.expectRevert(JobBoardCore.NO_PASS.selector);
        board.finalize(jobId);
        board.refund(jobId);
        assertEq(tok.balanceOf(CLIENT), START, "client refunded in full");
        assertEq(uint256(_v().getJob(jobId).settled), uint256(JobBoardCore.Settled.Refunded), "refunded");
    }

    function test_theBoardRefusesNativeValue() public {
        vm.deal(CLIENT, 1 ether);
        vm.prank(CLIENT);
        (bool ok,) = address(board).call{value: 1}("");
        assertTrue(!ok, "plain transfer refused");
    }

    // ================= the views through DELEGATECALL =================

    function test_viewsReadTheBoardsStorageNotTheirOwn() public {
        _enter(D1, bytes32(uint256(0x11)), bytes32(uint256(1)));
        JobBoardCore.Entry memory e = _v().getEntry(jobId, D1);
        assertTrue(e.committed, "entry seen through the board");
        // The views contract called directly only has its own, empty storage.
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        views.getJob(jobId);
    }

    function test_printEventsComeFromTheBoardAndOnlyAfterFinalize() public {
        vm.prank(MILL);
        vm.expectRevert(JobBoardCore.NOT_FINALIZED.selector);
        _v().markPrinting(jobId, "0xpay");

        _enter(D1, bytes32(uint256(0x11)), bytes32(uint256(1)));
        vm.warp(1150);
        _reveal(D1, bytes32(uint256(0x11)), bytes32(uint256(1)));
        _score(D1, true, 100);
        vm.warp(SCORE_DL);
        board.finalize(jobId);

        vm.recordLogs();
        vm.prank(MILL);
        _v().markPrinting(jobId, "0xpay");
        vm.prank(MILL);
        _v().markDone(jobId, bytes32(uint256(0xf0)));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2, "two events");
        assertEq(logs[0].emitter, address(board), "PrintStarted from the board's address");
        assertEq(logs[0].topics[0], JobBoardCore.PrintStarted.selector, "PrintStarted");
        assertEq(logs[0].topics[2], bytes32(uint256(uint160(MILL))), "manufacturer is the real caller");
        assertEq(logs[1].emitter, address(board), "PrintDone from the board's address");
    }

    function test_anUnknownSelectorReverts() public {
        (bool ok,) = address(board).call(abi.encodeWithSignature("noSuchFunction()"));
        assertTrue(!ok, "unknown selector refused");
    }
}
