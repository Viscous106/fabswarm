// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {Test} from "./utils/Test.sol";
import {JobBoard} from "../src/JobBoard.sol";
import {IJobBoardJobs} from "../src/Ratings.sol";
import {PrintEscrow} from "../src/PrintEscrow.sol";

contract PrintEscrowTest is Test {
    address constant CLIENT = address(0xc1);
    address constant D1 = address(0xd1);
    address constant MILL = address(0xa1);
    address constant VERIFIER = address(0xfe);
    address constant STRANGER = address(0xbb);
    uint256 constant BOUNTY = 300_000_000;
    uint256 constant PRICE = 69_638_000;
    uint32 constant REVIEW = 1 days;
    bytes32 constant QH = bytes32(uint256(0x9e));

    JobBoard board;
    PrintEscrow escrow;
    uint256 jobId;

    function setUp() public {
        vm.warp(1000);
        board = new JobBoard(VERIFIER);
        escrow = new PrintEscrow(IJobBoardJobs(address(board)));
        vm.deal(CLIENT, 10 * BOUNTY);
        jobId = _finalizedJob();
    }

    function _finalizedJob() internal returns (uint256 id) {
        uint64 t = uint64(block.timestamp);
        vm.prank(CLIENT);
        id = board.postJob{value: BOUNTY}(bytes32(uint256(0xaa)), bytes32(uint256(0xbb)), t + 100, t + 200, t + 300);
        bytes32 c = board.commitmentOf(id, D1, bytes32(uint256(0x11)), bytes32(uint256(1)));
        vm.prank(D1);
        board.commit(id, c);
        vm.warp(t + 150);
        vm.prank(D1);
        board.reveal(id, bytes32(uint256(0x11)), bytes32(uint256(1)));
        vm.prank(VERIFIER);
        board.postScore(id, D1, true, 812, bytes32(uint256(0x33)));
        vm.warp(t + 300);
        vm.prank(CLIENT);
        board.finalize(id);
    }

    function _lock() internal returns (uint256) {
        vm.prank(CLIENT);
        return escrow.lock{value: PRICE}(jobId, MILL, QH, uint64(block.timestamp + 1 hours), REVIEW);
    }

    function test_lockDeliverReleaseMovesTheMoneyOnlyAtTheEnd() public {
        uint256 before = CLIENT.balance;
        uint256 id = _lock();
        assertEq(CLIENT.balance, before - PRICE, "client paid into the lock");
        assertEq(address(escrow).balance, PRICE, "escrow holds it");
        assertEq(MILL.balance, 0, "mill not paid yet");
        PrintEscrow.Lock memory l = escrow.getLock(id);
        assertEq(l.payee, MILL, "payee");
        assertEq(l.amount, PRICE, "amount");
        assertEq(l.quoteHash, QH, "quote hash");
        assertEq(l.jobId, jobId, "job");

        vm.prank(MILL);
        escrow.markDelivered(id, bytes32(uint256(0xf0)));
        assertEq(MILL.balance, 0, "delivery alone does not pay");
        vm.prank(CLIENT);
        escrow.release(id);
        assertEq(MILL.balance, PRICE, "mill paid on release");
        assertEq(address(escrow).balance, 0, "escrow empty");
        vm.prank(CLIENT);
        vm.expectRevert(PrintEscrow.BAD_STATE.selector);
        escrow.release(id);
    }

    function test_aSilentClientCannotHoldTheMoney_anyoneReleasesAfterTheReviewWindow() public {
        uint256 id = _lock();
        vm.prank(STRANGER);
        vm.expectRevert(PrintEscrow.BAD_STATE.selector);
        escrow.release(id); // not delivered: only the client may release
        vm.prank(MILL);
        escrow.markDelivered(id, bytes32(0));
        vm.prank(STRANGER);
        vm.expectRevert(PrintEscrow.TOO_EARLY.selector);
        escrow.release(id);
        vm.warp(block.timestamp + REVIEW);
        vm.prank(STRANGER);
        escrow.release(id);
        assertEq(MILL.balance, PRICE, "mill paid");
    }

    function test_nothingDeliveredByTheDeadlineIsRefunded() public {
        uint256 id = _lock();
        vm.prank(STRANGER);
        vm.expectRevert(PrintEscrow.TOO_EARLY.selector);
        escrow.refund(id);
        vm.warp(block.timestamp + 1 hours + 1);
        vm.prank(MILL);
        vm.expectRevert(PrintEscrow.TOO_LATE.selector);
        escrow.markDelivered(id, bytes32(0));
        uint256 before = CLIENT.balance;
        vm.prank(STRANGER);
        escrow.refund(id);
        assertEq(CLIENT.balance, before + PRICE, "client refunded");
        assertEq(MILL.balance, 0, "mill got nothing");
    }

    function test_thePayeeMayGiveUpEarly_butNotAfterDelivering() public {
        uint256 id = _lock();
        vm.prank(MILL);
        escrow.refund(id);
        assertEq(address(escrow).balance, 0, "refunded");
        uint256 id2 = _lock();
        vm.prank(MILL);
        escrow.markDelivered(id2, bytes32(0));
        vm.prank(MILL);
        vm.expectRevert(PrintEscrow.BAD_STATE.selector);
        escrow.refund(id2);
    }

    function test_aDisputeWaitsForTheBoardsVerifier_whoDecidesEitherWay() public {
        uint256 id = _lock();
        vm.prank(MILL);
        escrow.markDelivered(id, bytes32(0));
        vm.prank(CLIENT);
        escrow.dispute(id, bytes32(uint256(0xd5)));
        vm.warp(block.timestamp + REVIEW + 1);
        vm.prank(STRANGER);
        vm.expectRevert(PrintEscrow.BAD_STATE.selector);
        escrow.release(id); // frozen: the window passing does not release a disputed lock
        vm.prank(CLIENT);
        vm.expectRevert(PrintEscrow.NOT_ARBITER.selector);
        escrow.resolve(id, false);
        uint256 before = CLIENT.balance;
        vm.prank(VERIFIER);
        escrow.resolve(id, false);
        assertEq(CLIENT.balance, before + PRICE, "refunded by the arbiter");

        uint256 id2 = _lock();
        vm.prank(MILL);
        escrow.markDelivered(id2, bytes32(0));
        vm.prank(CLIENT);
        escrow.dispute(id2, bytes32(0));
        vm.prank(VERIFIER);
        escrow.resolve(id2, true);
        assertEq(MILL.balance, PRICE, "paid by the arbiter");
    }

    function test_aDisputeMustComeInsideTheReviewWindow() public {
        uint256 id = _lock();
        vm.prank(CLIENT);
        vm.expectRevert(PrintEscrow.BAD_STATE.selector);
        escrow.dispute(id, bytes32(0)); // nothing delivered yet: wait for the refund instead
        vm.prank(MILL);
        escrow.markDelivered(id, bytes32(0));
        vm.warp(block.timestamp + REVIEW);
        vm.prank(CLIENT);
        vm.expectRevert(PrintEscrow.TOO_LATE.selector);
        escrow.dispute(id, bytes32(0));
    }

    function test_lockRules() public {
        vm.deal(STRANGER, PRICE);
        vm.prank(STRANGER);
        vm.expectRevert(PrintEscrow.NOT_CLIENT.selector);
        escrow.lock{value: PRICE}(jobId, MILL, QH, uint64(block.timestamp + 1 hours), REVIEW);
        vm.startPrank(CLIENT);
        vm.expectRevert(PrintEscrow.BAD_AMOUNT.selector);
        escrow.lock(jobId, MILL, QH, uint64(block.timestamp + 1 hours), REVIEW);
        vm.expectRevert(PrintEscrow.BAD_PAYEE.selector);
        escrow.lock{value: PRICE}(jobId, CLIENT, QH, uint64(block.timestamp + 1 hours), REVIEW);
        vm.expectRevert(PrintEscrow.BAD_DEADLINE.selector);
        escrow.lock{value: PRICE}(jobId, MILL, QH, uint64(block.timestamp), REVIEW);
        vm.expectRevert(PrintEscrow.BAD_DEADLINE.selector);
        escrow.lock{value: PRICE}(jobId, MILL, QH, uint64(block.timestamp + 1 hours), 8 days);
        // a job that is not finalized yet
        uint64 t = uint64(block.timestamp);
        uint256 open = board.postJob{value: BOUNTY}(bytes32(uint256(0xaa)), bytes32(uint256(0xbb)), t + 100, t + 200, t + 300);
        vm.expectRevert(PrintEscrow.NOT_FINALIZED.selector);
        escrow.lock{value: PRICE}(open, MILL, QH, uint64(block.timestamp + 1 hours), REVIEW);
        vm.stopPrank();
        uint256 id = _lock();
        vm.prank(STRANGER);
        vm.expectRevert(PrintEscrow.NOT_PAYEE.selector);
        escrow.markDelivered(id, bytes32(0));
        vm.expectRevert(PrintEscrow.NO_LOCK.selector);
        escrow.getLock(99);
    }
}
