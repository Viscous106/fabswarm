// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {Test, Vm} from "./utils/Test.sol";
import {JobBoard} from "../src/JobBoard.sol";
import {JobBoardCore} from "../src/JobBoardCore.sol";
import {ContractActor} from "./Actors.sol";

// Mirrors services/api/test/jobBoard.test.ts (the phase-1 W5 behaviour list) case for case, with the same
// addresses, deadlines and amounts, then adds the contract-only security cases.
// Cases that cannot exist on chain are marked "N/A on chain" with the reason.
contract JobBoardTest is Test {
    address constant CLIENT = address(0xc1);
    address constant D1 = address(0xd1);
    address constant D2 = address(0xd2);
    address constant D9 = address(0xd9);
    address constant MILL = address(0xa1);
    address constant VERIFIER = address(0xfe);
    uint64 constant COMMIT_DL = 1100;
    uint64 constant REVEAL_DL = 1200;
    uint64 constant SCORE_DL = 1300;
    uint256 constant BOUNTY = 300_000_000;
    uint256 constant START = 1_000_000_000;

    JobBoard board;
    uint256 jobId;

    function H(uint8 b) internal pure returns (bytes32 r) {
        for (uint256 i = 0; i < 32; i++) r |= bytes32(uint256(b) << (8 * i));
    }

    function setUp() public {
        vm.warp(1000);
        board = new JobBoard(VERIFIER);
        vm.deal(CLIENT, START);
        jobId = _post(CLIENT, BOUNTY);
    }

    function _post(address client, uint256 bounty) internal returns (uint256) {
        vm.prank(client);
        return board.postJob{value: bounty}(H(0xaa), H(0xbb), COMMIT_DL, REVEAL_DL, SCORE_DL);
    }

    function _commit(address d, bytes32 layout, bytes32 salt) internal {
        bytes32 c = board.commitmentOf(jobId, d, layout, salt); // computed first: prank applies to the next call
        vm.prank(d);
        board.commit(jobId, c);
    }

    function _reveal(address d, bytes32 layout, bytes32 salt) internal {
        vm.prank(d);
        board.reveal(jobId, layout, salt);
    }

    function _score(address d, bool pass, uint32 area) internal {
        vm.prank(VERIFIER);
        board.postScore(jobId, d, pass, area, H(0x33));
    }

    function _twoRevealed() internal {
        _commit(D1, H(0x11), H(0x01));
        _commit(D2, H(0x22), H(0x02));
        vm.warp(1150);
        _reveal(D1, H(0x11), H(0x01)); // order 1
        _reveal(D2, H(0x22), H(0x02)); // order 2
    }

    function _finalize() internal {
        vm.prank(CLIENT);
        board.finalize(jobId);
    }

    // ================= posting a job =================

    function test_deadlinesMustBeInTheFutureAndInOrder() public {
        vm.startPrank(CLIENT);
        vm.expectRevert(JobBoardCore.BAD_DEADLINES.selector);
        board.postJob{value: 1}(H(0xaa), H(0xbb), 1200, 1100, 1300);
        vm.expectRevert(JobBoardCore.BAD_DEADLINES.selector);
        board.postJob{value: 1}(H(0xaa), H(0xbb), 1000, 1100, 1300); // commitDl == now
        vm.expectRevert(JobBoardCore.BAD_DEADLINES.selector);
        board.postJob{value: 1}(H(0xaa), H(0xbb), 1100, 1300, 1300);
        vm.expectRevert(JobBoardCore.BAD_DEADLINES.selector);
        board.postJob{value: 1}(H(0xaa), H(0xbb), 999, 1100, 1300); // in the past
        vm.stopPrank();
    }

    function test_theBountyMovesFromTheClientIntoEscrow() public view {
        assertEq(CLIENT.balance, START - BOUNTY, "client balance");
        assertEq(address(board).balance, BOUNTY, "escrow");
        assertEq(board.getJob(jobId).bounty, BOUNTY, "job bounty");
    }

    // LocalJobBoard: INSUFFICIENT_FUNDS from the ledger. On chain the node refuses a value above the balance before
    // the contract runs (the adapter maps that to INSUFFICIENT_FUNDS); here the call itself fails. No job is made.
    function test_aClientWhoCantPayTheBountyCreatesNoJob() public {
        JobBoard b = new JobBoard(VERIFIER);
        address poor = address(0xc2);
        vm.deal(poor, 10);
        vm.prank(poor);
        vm.expectRevert();
        b.postJob{value: 11}(H(0xaa), H(0xbb), COMMIT_DL, REVEAL_DL, SCORE_DL);
        assertEq(b.jobCount(), 0, "jobCount");
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        b.getJob(1);
    }

    function test_aZeroBountyIsBadAmount() public {
        vm.prank(CLIENT);
        vm.expectRevert(JobBoardCore.BAD_AMOUNT.selector);
        board.postJob{value: 0}(H(0xaa), H(0xbb), COMMIT_DL, REVEAL_DL, SCORE_DL);
    }

    function test_anUnknownJobIsNoJob() public {
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        board.getJob(42);
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        board.commit(42, H(0x01));
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        board.reveal(42, H(0x01), H(0x02));
        vm.prank(VERIFIER);
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        board.postScore(42, D1, true, 1, H(0x01));
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        board.finalize(42);
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        board.refund(42);
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        board.markPrinting(42, "x");
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        board.markDone(42, H(0x01));
        vm.expectRevert(JobBoardCore.NO_JOB.selector);
        board.getEntry(42, D1);
    }

    // ================= commit and reveal =================

    function test_commitClosesAtCommitDlAndIsOncePerDesigner() public {
        _commit(D1, H(0x11), H(0x01));
        vm.prank(D1);
        vm.expectRevert(JobBoardCore.ALREADY_COMMITTED.selector);
        board.commit(jobId, H(0xff));
        vm.warp(1099);
        _commit(D2, H(0x22), H(0x02)); // one second before the deadline: still open
        vm.warp(1100);
        vm.prank(D9);
        vm.expectRevert(JobBoardCore.COMMIT_CLOSED.selector);
        board.commit(jobId, H(0xff));
    }

    function test_revealIsOnlyAllowedInCommitDlToRevealDl() public {
        _commit(D1, H(0x11), H(0x01));
        vm.prank(D1);
        vm.expectRevert(JobBoardCore.REVEAL_WINDOW.selector);
        board.reveal(jobId, H(0x11), H(0x01));
        vm.warp(1200);
        vm.prank(D1);
        vm.expectRevert(JobBoardCore.REVEAL_WINDOW.selector);
        board.reveal(jobId, H(0x11), H(0x01));
        vm.warp(1199);
        _reveal(D1, H(0x11), H(0x01)); // the last open second
    }

    function test_revealAtExactlyCommitDlIsOpen() public {
        _commit(D1, H(0x11), H(0x01));
        vm.warp(1100);
        _reveal(D1, H(0x11), H(0x01));
    }

    function test_aRevealMustMatchTheCommitmentAndHappensOnce() public {
        _commit(D1, H(0x11), H(0x01));
        vm.warp(1150);
        vm.prank(D1);
        vm.expectRevert(JobBoardCore.COMMIT_MISMATCH.selector);
        board.reveal(jobId, H(0x11), H(0x02));
        vm.prank(D2); // never committed
        vm.expectRevert(JobBoardCore.COMMIT_MISMATCH.selector);
        board.reveal(jobId, H(0x11), H(0x01));
        _reveal(D1, H(0x11), H(0x01));
        vm.prank(D1);
        vm.expectRevert(JobBoardCore.ALREADY_REVEALED.selector);
        board.reveal(jobId, H(0x11), H(0x01));
    }

    // Security: a copied reveal (front-running D1's layout and salt) cannot match, because the commitment binds the
    // designer's address; and a commitment cannot be replayed on another job, because it binds the jobId.
    function test_aCopiedRevealOrAReplayedCommitmentDoesNotMatch() public {
        _commit(D1, H(0x11), H(0x01));
        bytes32 c1 = board.commitmentOf(jobId, D1, H(0x11), H(0x01));
        vm.prank(D2);
        board.commit(jobId, c1); // D2 copies D1's commitment
        uint256 job2 = _post(CLIENT, 1);
        vm.prank(D1);
        board.commit(job2, c1); // replayed from job 1
        vm.warp(1150);
        vm.prank(D2);
        vm.expectRevert(JobBoardCore.COMMIT_MISMATCH.selector);
        board.reveal(jobId, H(0x11), H(0x01));
        vm.prank(D1);
        vm.expectRevert(JobBoardCore.COMMIT_MISMATCH.selector);
        board.reveal(job2, H(0x11), H(0x01));
    }

    // The shared vector from packages/core/test/commit.test.ts.
    function test_commitmentEqualsTheCoreVector() public view {
        bytes32 got = board.commitmentOf(7, 0x000000000000000000000000000000000000dEaD, H(0x11), H(0x22));
        assertEq(got, 0x36e8b463f35d59dfcd8f408e4eae9a37564665f1180035dfb0f7b04d2b37fe64, "commitment");
    }

    // ================= scoring and the winner =================

    function test_onlyTheVerifierScoresOnlyRevealedOnlyOnceOnlyBeforeScoreDl() public {
        _twoRevealed();
        vm.prank(D2);
        vm.expectRevert(JobBoardCore.NOT_VERIFIER.selector);
        board.postScore(jobId, D1, true, 800, H(0x33));
        vm.prank(VERIFIER);
        vm.expectRevert(JobBoardCore.NOT_REVEALED.selector);
        board.postScore(jobId, D9, true, 800, H(0x33));
        _score(D1, true, 800); // still in the Reveal window: allowed
        vm.prank(VERIFIER);
        vm.expectRevert(JobBoardCore.ALREADY_SCORED.selector);
        board.postScore(jobId, D1, true, 700, H(0x33));
        vm.warp(1300);
        vm.prank(VERIFIER);
        vm.expectRevert(JobBoardCore.SCORE_CLOSED.selector);
        board.postScore(jobId, D2, true, 600, H(0x33));
    }

    function test_aCommittedButUnrevealedDesignerIsNotRevealed() public {
        _commit(D1, H(0x11), H(0x01));
        vm.warp(1150);
        vm.prank(VERIFIER);
        vm.expectRevert(JobBoardCore.NOT_REVEALED.selector);
        board.postScore(jobId, D1, true, 800, H(0x33));
    }

    function test_aBoardWithTheZeroVerifierAcceptsNoScoresAtAll() public {
        JobBoard b = new JobBoard(address(0));
        vm.prank(CLIENT);
        uint256 id = b.postJob{value: BOUNTY}(H(0xaa), H(0xbb), COMMIT_DL, REVEAL_DL, SCORE_DL);
        bytes32 c = b.commitmentOf(id, D1, H(0x11), H(0x01));
        vm.prank(D1);
        b.commit(id, c);
        vm.warp(1150);
        vm.prank(D1);
        b.reveal(id, H(0x11), H(0x01));
        vm.prank(address(0));
        vm.expectRevert(JobBoardCore.NOT_VERIFIER.selector);
        b.postScore(id, D1, true, 812, H(0x33));
    }

    // "the verifier check ignores address letter case": N/A on chain. An address is a 20-byte value; letter case
    // exists only in its hex text, which the adapter normalises (covered by the adapter conformance suite).

    function test_theSmallestPassingAreaWinsFailingLayoutsNeverWin() public {
        _twoRevealed();
        _score(D1, false, 100);
        _score(D2, true, 900);
        vm.warp(1300);
        _finalize();
        assertEq(board.getJob(jobId).best, D2, "winner");
    }

    function test_equalAreasTheEarlierRevealWins() public {
        _twoRevealed();
        _score(D2, true, 812);
        _score(D1, true, 812);
        vm.warp(1300);
        _finalize();
        assertEq(board.getJob(jobId).best, D1, "winner");
    }

    function test_finalizePaysTheBountyToTheWinnerOnce() public {
        _twoRevealed();
        _score(D1, true, 812);
        vm.prank(CLIENT);
        vm.expectRevert(JobBoardCore.TOO_EARLY.selector);
        board.finalize(jobId);
        vm.warp(1300);
        vm.recordLogs();
        _finalize();
        assertEq(D1.balance, BOUNTY, "winner balance");
        assertEq(address(board).balance, 0, "escrow");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1, "one log");
        assertEq(logs[0].topics[0], JobBoardCore.Finalized.selector, "Finalized");
        (uint256 bounty, address caller) = abi.decode(logs[0].data, (uint256, address));
        assertEq(bounty, BOUNTY, "event bounty");
        assertEq(caller, CLIENT, "event caller");
        vm.expectRevert(JobBoardCore.SETTLED.selector);
        board.finalize(jobId);
        vm.expectRevert(JobBoardCore.SETTLED.selector);
        board.refund(jobId);
    }

    function test_withNoPassingLayoutFinalizeIsNoPassAndRefundReturnsTheBounty() public {
        _twoRevealed();
        _score(D1, false, 812);
        vm.warp(1300);
        vm.expectRevert(JobBoardCore.NO_PASS.selector);
        board.finalize(jobId);
        vm.prank(D9); // anyone may trigger the refund; the money goes to the client
        board.refund(jobId);
        assertEq(CLIENT.balance, START, "client balance");
        assertEq(address(board).balance, 0, "escrow");
        assertEq(uint256(board.getJob(jobId).settled), uint256(JobBoardCore.Settled.Refunded), "Refunded");
        vm.expectRevert(JobBoardCore.SETTLED.selector);
        board.refund(jobId);
        vm.expectRevert(JobBoardCore.SETTLED.selector);
        board.finalize(jobId);
    }

    function test_refundIsTooEarlyBeforeScoreDl() public {
        vm.warp(1299);
        vm.expectRevert(JobBoardCore.TOO_EARLY.selector);
        board.refund(jobId);
    }

    function test_refundIsRefusedWhenALayoutPassed() public {
        _twoRevealed();
        _score(D1, true, 812);
        vm.warp(1300);
        vm.expectRevert(JobBoardCore.HAS_PASS.selector);
        board.refund(jobId);
    }

    // ================= states, printing and events =================

    // State itself (Commit/Reveal/Scoring) is derived by readers from the deadlines and block time, as locally;
    // the contract stores only the settlement. This checks settlement, printing and the event order.
    function test_settlementThenThePrintEventsInOrder() public {
        vm.recordLogs();
        _commit(D1, H(0x11), H(0x01));
        vm.warp(1100);
        _reveal(D1, H(0x11), H(0x01));
        vm.warp(1200);
        _score(D1, true, 812);
        vm.prank(MILL);
        vm.expectRevert(JobBoardCore.NOT_FINALIZED.selector);
        board.markPrinting(jobId, "L-9");
        vm.warp(1300);
        _finalize();
        assertEq(uint256(board.getJob(jobId).settled), uint256(JobBoardCore.Settled.Finalized), "Finalized");
        vm.prank(MILL);
        board.markPrinting(jobId, "L-9");
        vm.prank(MILL);
        board.markDone(jobId, H(0x44));

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32[6] memory want = [
            JobBoardCore.Committed.selector,
            JobBoardCore.Revealed.selector,
            JobBoardCore.Scored.selector,
            JobBoardCore.Finalized.selector,
            JobBoardCore.PrintStarted.selector,
            JobBoardCore.PrintDone.selector
        ];
        assertEq(logs.length, want.length, "log count");
        for (uint256 i = 0; i < logs.length; i++) {
            assertEq(logs[i].topics[0], want[i], "event order");
            assertEq(uint256(logs[i].topics[1]), jobId, "jobId topic");
        }
        assertEq(address(uint160(uint256(logs[4].topics[2]))), MILL, "manufacturer");
        assertEq(keccak256(bytes(abi.decode(logs[4].data, (string)))), keccak256("L-9"), "paymentTxId");
        JobBoard.Entry memory e = board.getEntry(jobId, D1);
        assertTrue(e.committed && e.scored && e.order == 1, "entry");
    }

    function test_printEventsAreRefusedOnARefundedJob() public {
        vm.warp(1300);
        board.refund(jobId);
        vm.prank(MILL);
        vm.expectRevert(JobBoardCore.NOT_FINALIZED.selector);
        board.markPrinting(jobId, "L-9");
        vm.prank(MILL);
        vm.expectRevert(JobBoardCore.NOT_FINALIZED.selector);
        board.markDone(jobId, H(0x44));
    }

    // "events(sinceSeq) returns only newer events": N/A in Solidity (a reader concern); covered by the adapter's
    // conformance suite over eth_getLogs.

    // ================= security: access control =================

    function test_nobodyButTheVerifierCanScore() public {
        _twoRevealed();
        address[4] memory who = [CLIENT, D1, address(this), MILL];
        for (uint256 i = 0; i < who.length; i++) {
            vm.prank(who[i]);
            vm.expectRevert(JobBoardCore.NOT_VERIFIER.selector);
            board.postScore(jobId, D1, true, 1, H(0x33));
        }
    }

    function test_onlyTheOwnerSetsTheVerifierAndTheOldOneLosesTheRole() public {
        _twoRevealed();
        assertEq(board.owner(), address(this), "owner");
        vm.prank(VERIFIER);
        vm.expectRevert(JobBoardCore.NOT_OWNER.selector);
        board.setVerifier(D1);
        board.setVerifier(MILL);
        assertEq(board.verifier(), MILL, "verifier");
        vm.prank(VERIFIER);
        vm.expectRevert(JobBoardCore.NOT_VERIFIER.selector);
        board.postScore(jobId, D1, true, 1, H(0x33));
        vm.prank(MILL);
        board.postScore(jobId, D1, true, 1, H(0x33));
        board.setVerifier(address(0)); // disables scoring
        vm.prank(address(0));
        vm.expectRevert(JobBoardCore.NOT_VERIFIER.selector);
        board.postScore(jobId, D2, true, 1, H(0x33));
    }

    // ================= security: money =================

    function test_exactBountyAccountingAcrossJobs() public {
        uint256 job2 = _post(CLIENT, 7);
        uint256 job3 = _post(CLIENT, 11);
        assertEq(address(board).balance, BOUNTY + 7 + 11, "escrow after posting");
        _twoRevealed();
        _score(D1, true, 812);
        vm.warp(1300);
        _finalize();
        assertEq(address(board).balance, 7 + 11, "escrow after finalize");
        assertEq(D1.balance, BOUNTY, "winner");
        board.refund(job2);
        assertEq(address(board).balance, 11, "escrow after refund");
        assertEq(CLIENT.balance, START - BOUNTY - 11, "client");
        board.refund(job3);
        assertEq(address(board).balance, 0, "escrow empty");
        assertEq(CLIENT.balance, START - BOUNTY, "client");
    }

    function _contractWinner(ContractActor.Mode mode) internal returns (ContractActor a, uint256 other) {
        a = new ContractActor(board);
        other = _post(CLIENT, 7); // another job's escrow that must stay untouched
        a.commit(jobId, H(0x11), H(0x01));
        vm.warp(1150);
        a.reveal(jobId, H(0x11), H(0x01));
        _score(address(a), true, 812);
        vm.warp(1300);
        a.setMode(mode, jobId);
    }

    function test_reentrancyFromAMaliciousWinnerIsRefused() public {
        (ContractActor a,) = _contractWinner(ContractActor.Mode.Reenter);
        _finalize();
        bytes memory reentrant = abi.encodeWithSelector(JobBoardCore.REENTRANT.selector);
        assertEq(a.reentryAttempts(), 1, "attempts");
        assertEq(keccak256(a.errFinalize()), keccak256(reentrant), "finalize re-entry");
        assertEq(keccak256(a.errRefund()), keccak256(reentrant), "refund re-entry");
        assertEq(keccak256(a.errWithdraw()), keccak256(reentrant), "withdraw re-entry");
        assertEq(keccak256(a.errCommit()), keccak256(reentrant), "commit re-entry");
        assertEq(address(a).balance, BOUNTY, "paid exactly once");
        assertEq(address(board).balance, 7, "other job's escrow untouched");
        assertEq(board.owed(address(a)), 0, "nothing owed");
    }

    function test_aWinnerThatRefusesPaymentIsCreditedAndCanWithdrawLater() public {
        (ContractActor a,) = _contractWinner(ContractActor.Mode.Refuse);
        vm.recordLogs();
        _finalize(); // does not revert: the job settles and the payout is deferred
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2, "Finalized + PayoutDeferred");
        assertEq(logs[1].topics[0], JobBoard.PayoutDeferred.selector, "PayoutDeferred");
        assertEq(board.owed(address(a)), BOUNTY, "owed");
        assertEq(address(board).balance, BOUNTY + 7, "still held");
        vm.expectRevert(JobBoardCore.SETTLED.selector);
        board.refund(jobId); // never both awarded and refunded
        vm.expectRevert(JobBoard.PAY_FAILED.selector);
        a.withdraw(); // still refusing: the credit is kept (whole tx reverts)
        assertEq(board.owed(address(a)), BOUNTY, "owed kept");
        a.setMode(ContractActor.Mode.Accept, 0);
        a.withdraw();
        assertEq(address(a).balance, BOUNTY, "withdrawn");
        assertEq(board.owed(address(a)), 0, "owed cleared");
        assertEq(address(board).balance, 7, "other escrow");
        vm.expectRevert(JobBoard.NOTHING_OWED.selector);
        a.withdraw();
    }

    function test_aReturnDataBombDoesNotBlockFinalize() public {
        (ContractActor a,) = _contractWinner(ContractActor.Mode.Bomb);
        vm.prank(CLIENT);
        board.finalize{gas: 1_000_000}(jobId); // copying 512 kB back would need ~550k more gas than is left
        assertEq(board.owed(address(a)), BOUNTY, "deferred");
    }

    function test_aGasBurningWinnerOnlyDefersItsOwnPayout() public {
        (ContractActor a,) = _contractWinner(ContractActor.Mode.Burn);
        vm.prank(CLIENT);
        board.finalize{gas: 3_000_000}(jobId);
        assertEq(board.owed(address(a)), BOUNTY, "deferred");
        assertEq(uint256(board.getJob(jobId).settled), uint256(JobBoardCore.Settled.Finalized), "settled");
    }

    function test_aClientThatRefusesTheRefundIsCredited() public {
        ContractActor c = new ContractActor(board);
        vm.deal(address(c), 50);
        uint256 id = c.postJob(50, COMMIT_DL, REVEAL_DL, SCORE_DL);
        c.setMode(ContractActor.Mode.Refuse, 0);
        vm.warp(1300);
        board.refund(id);
        assertEq(board.owed(address(c)), 50, "owed");
        vm.expectRevert(JobBoardCore.SETTLED.selector);
        board.finalize(id);
        c.setMode(ContractActor.Mode.Accept, 0);
        c.withdraw();
        assertEq(address(c).balance, 50, "refunded");
    }

    // ================= security: ties and the incremental best =================

    function test_threeWayTieInAnyScoringOrderGoesToTheFirstReveal() public {
        _commit(D1, H(0x11), H(0x01));
        _commit(D2, H(0x22), H(0x02));
        _commit(D9, H(0x99), H(0x09));
        vm.warp(1150);
        _reveal(D2, H(0x22), H(0x02)); // order 1
        _reveal(D9, H(0x99), H(0x09)); // order 2
        _reveal(D1, H(0x11), H(0x01)); // order 3
        _score(D1, true, 500);
        _score(D9, true, 500);
        _score(D2, true, 500);
        vm.warp(1300);
        _finalize();
        assertEq(board.getJob(jobId).best, D2, "earliest reveal");
    }

    function test_aFailingSmallerLayoutScoredLaterDoesNotDisplaceTheBest() public {
        _twoRevealed();
        _score(D2, true, 900);
        _score(D1, false, 10);
        vm.warp(1300);
        _finalize();
        assertEq(board.getJob(jobId).best, D2, "winner");
    }

    // Property: for any scores, the incrementally tracked best equals a full scan (smallest passing area, then
    // earliest reveal).
    function testFuzz_bestEqualsAFullScan(uint256 seed) public {
        uint256 n = 1 + (seed % 6);
        address[] memory ds = new address[](n);
        for (uint256 i = 0; i < n; i++) {
            ds[i] = address(uint160(0x1000 + i));
            _commit(ds[i], bytes32(i + 1), bytes32(i + 100));
        }
        vm.warp(1150);
        for (uint256 i = 0; i < n; i++) _reveal(ds[i], bytes32(i + 1), bytes32(i + 100)); // order i+1
        address want;
        uint32 bestArea;
        uint256 bestOrder;
        bool[] memory scored = new bool[](n);
        for (uint256 k = 0; k < n; k++) {
            uint256 r = uint256(keccak256(abi.encode(seed, k)));
            uint256 i = r % n;
            while (scored[i]) i = (i + 1) % n; // a random scoring order
            scored[i] = true;
            bool pass = (r >> 8) % 3 != 0;
            uint32 area = uint32(1 + ((r >> 16) % 4)); // few distinct areas: many ties
            _score(ds[i], pass, area);
            if (pass && (want == address(0) || area < bestArea || (area == bestArea && i + 1 < bestOrder))) {
                want = ds[i];
                bestArea = area;
                bestOrder = i + 1;
            }
        }
        vm.warp(1300);
        if (want == address(0)) {
            vm.expectRevert(JobBoardCore.NO_PASS.selector);
            board.finalize(jobId);
            board.refund(jobId);
            assertEq(CLIENT.balance, START, "refunded");
        } else {
            _finalize();
            assertEq(board.getJob(jobId).best, want, "winner");
            assertEq(want.balance, BOUNTY, "paid");
        }
        assertEq(address(board).balance, 0, "escrow empty");
    }
}
