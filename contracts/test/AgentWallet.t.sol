// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {Test, Vm} from "./utils/Test.sol";
import {AgentWallet} from "../src/AgentWallet.sol";
import {FabToken} from "../src/FabToken.sol";

contract AgentWalletTest is Test {
    uint256 constant AGENT_KEY = 0xA11CE;
    uint256 constant OTHER_KEY = 0xB0B;
    address constant OWNER = address(0x0e);
    address constant MILL = address(0xa1);
    address constant SIM = address(0xa2);
    uint256 constant PER_PAYMENT = 1_000_000;
    uint256 constant PER_DAY = 2_500_000;
    uint256 constant DAY = 1 days;

    FabToken tok;
    AgentWallet w;
    address agent;
    uint256 nonceSeq;

    function setUp() public {
        vm.warp(10 * DAY + 100);
        agent = vm.addr(AGENT_KEY);
        tok = new FabToken();
        w = new AgentWallet(OWNER, agent, address(tok), PER_PAYMENT, PER_DAY);
        tok.mint(address(w), 10_000_000);
        vm.prank(OWNER);
        w.setPayee(MILL, true);
    }

    function _p(address payee, uint256 amount) internal returns (AgentWallet.Payment memory p) {
        p = AgentWallet.Payment({
            payee: payee,
            amount: amount,
            jobId: 7,
            quoteHash: keccak256("quote"),
            nonce: bytes32(++nonceSeq),
            validBefore: uint64(block.timestamp + 120)
        });
    }

    function _signed(uint256 key, AgentWallet.Payment memory p) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        return vm.sign(key, w.paymentDigest(p));
    }

    // ================= direct payments by the agent =================

    function test_theAgentPaysAListedPayeeAndThePaymentIsRecorded() public {
        vm.recordLogs();
        vm.prank(agent);
        w.pay(MILL, 400_000, 7, keccak256("quote"), bytes32(uint256(1)));
        assertEq(tok.balanceOf(MILL), 400_000, "mill paid");
        assertEq(w.spentToday(), 400_000, "counted");
        assertEq(w.remainingToday(), PER_DAY - 400_000, "remaining");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs[0].topics[0], AgentWallet.Paid.selector, "Paid first");
        assertEq(logs[0].topics[1], bytes32(uint256(1)), "nonce");
        assertEq(logs[0].topics[3], bytes32(uint256(7)), "jobId");
    }

    function test_onlyTheAgentCanPayDirectly() public {
        vm.prank(OWNER);
        vm.expectRevert(AgentWallet.NOT_AGENT.selector);
        w.pay(MILL, 1, 7, bytes32(0), bytes32(uint256(1)));
    }

    function test_aPayeeTheOwnerDidNotListIsRefused() public {
        vm.prank(agent);
        vm.expectRevert(AgentWallet.PAYEE_NOT_ALLOWED.selector);
        w.pay(SIM, 1, 7, bytes32(0), bytes32(uint256(1)));
    }

    function test_thePerPaymentCapIsEnforced() public {
        vm.prank(agent);
        vm.expectRevert(AgentWallet.OVER_PAYMENT_CAP.selector);
        w.pay(MILL, PER_PAYMENT + 1, 7, bytes32(0), bytes32(uint256(1)));
        vm.prank(agent);
        vm.expectRevert(AgentWallet.BAD_AMOUNT.selector);
        w.pay(MILL, 0, 7, bytes32(0), bytes32(uint256(2)));
    }

    function test_theDailyCapIsEnforcedAndResetsAtUtcMidnight() public {
        vm.startPrank(agent);
        w.pay(MILL, PER_PAYMENT, 7, bytes32(0), bytes32(uint256(1)));
        w.pay(MILL, PER_PAYMENT, 7, bytes32(0), bytes32(uint256(2)));
        vm.expectRevert(AgentWallet.OVER_DAILY_CAP.selector);
        w.pay(MILL, PER_PAYMENT, 7, bytes32(0), bytes32(uint256(3)));
        w.pay(MILL, PER_DAY - 2 * PER_PAYMENT, 7, bytes32(0), bytes32(uint256(4))); // exactly up to the cap
        assertEq(w.remainingToday(), 0, "nothing left today");
        vm.warp(11 * DAY); // next UTC day
        assertEq(w.remainingToday(), PER_DAY, "new day");
        w.pay(MILL, PER_PAYMENT, 7, bytes32(0), bytes32(uint256(5)));
        vm.stopPrank();
        assertEq(w.spentToday(), PER_PAYMENT, "counter restarted");
    }

    function test_aNonceSettlesOnce() public {
        vm.startPrank(agent);
        w.pay(MILL, 1, 7, bytes32(0), bytes32(uint256(9)));
        vm.expectRevert(AgentWallet.NONCE_USED.selector);
        w.pay(MILL, 1, 7, bytes32(0), bytes32(uint256(9)));
        vm.stopPrank();
    }

    // ================= signed payments (x402 on Tachi) =================

    function test_aSignedPaymentSettlesWhoeverSubmitsIt() public {
        AgentWallet.Payment memory p = _p(MILL, 300_000);
        (uint8 v, bytes32 r, bytes32 s) = _signed(AGENT_KEY, p);
        vm.recordLogs();
        vm.prank(MILL); // the seller submits; it pays the gas, the agent pays nothing but the amount
        w.payWithSig(p, v, r, s);
        assertEq(tok.balanceOf(MILL), 300_000, "paid");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs[0].topics[0], AgentWallet.Paid.selector, "Paid");
        (uint256 amount, bytes32 quoteHash, address submitter) = abi.decode(logs[0].data, (uint256, bytes32, address));
        assertEq(amount, 300_000, "amount");
        assertEq(quoteHash, keccak256("quote"), "the quote it pays for");
        assertEq(submitter, MILL, "submitter");
    }

    function test_aSignedPaymentCannotBeReplayedOrAltered() public {
        AgentWallet.Payment memory p = _p(MILL, 300_000);
        (uint8 v, bytes32 r, bytes32 s) = _signed(AGENT_KEY, p);
        w.payWithSig(p, v, r, s);
        vm.expectRevert(AgentWallet.NONCE_USED.selector);
        w.payWithSig(p, v, r, s);

        AgentWallet.Payment memory q = _p(MILL, 300_000);
        (v, r, s) = _signed(AGENT_KEY, q);
        q.amount = 900_000; // the seller asks for more than was signed
        vm.expectRevert(AgentWallet.BAD_SIGNATURE.selector);
        w.payWithSig(q, v, r, s);
    }

    function test_aSignatureFromAnotherKeyIsRefused() public {
        AgentWallet.Payment memory p = _p(MILL, 1);
        (uint8 v, bytes32 r, bytes32 s) = _signed(OTHER_KEY, p);
        vm.expectRevert(AgentWallet.BAD_SIGNATURE.selector);
        w.payWithSig(p, v, r, s);
    }

    function test_theHighSFormOfAValidSignatureIsRefused() public {
        AgentWallet.Payment memory p = _p(MILL, 1);
        (uint8 v, bytes32 r, bytes32 s) = _signed(AGENT_KEY, p);
        bytes32 highS = bytes32(0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141 - uint256(s));
        vm.expectRevert(AgentWallet.BAD_SIGNATURE.selector);
        w.payWithSig(p, v == 27 ? 28 : 27, r, highS);
    }

    function test_anExpiredSignedPaymentIsRefused() public {
        AgentWallet.Payment memory p = _p(MILL, 1);
        (uint8 v, bytes32 r, bytes32 s) = _signed(AGENT_KEY, p);
        vm.warp(p.validBefore);
        vm.expectRevert(AgentWallet.EXPIRED.selector);
        w.payWithSig(p, v, r, s);
    }

    function test_signedPaymentsObeyTheSameLimits() public {
        AgentWallet.Payment memory p = _p(SIM, 1);
        (uint8 v, bytes32 r, bytes32 s) = _signed(AGENT_KEY, p);
        vm.expectRevert(AgentWallet.PAYEE_NOT_ALLOWED.selector);
        w.payWithSig(p, v, r, s);
        p = _p(MILL, PER_PAYMENT + 1);
        (v, r, s) = _signed(AGENT_KEY, p);
        vm.expectRevert(AgentWallet.OVER_PAYMENT_CAP.selector);
        w.payWithSig(p, v, r, s);
    }

    function test_theDomainBindsTheChainAndTheWallet() public {
        AgentWallet other = new AgentWallet(OWNER, agent, address(tok), PER_PAYMENT, PER_DAY);
        AgentWallet.Payment memory p = _p(MILL, 1);
        assertTrue(other.paymentDigest(p) != w.paymentDigest(p), "a signature for one wallet is not valid on another");
        assertTrue(w.DOMAIN_SEPARATOR() != bytes32(0), "domain set");
    }

    // ================= the owner =================

    function test_onlyTheOwnerChangesTheRulesAndWithdraws() public {
        vm.startPrank(agent);
        vm.expectRevert(AgentWallet.NOT_OWNER.selector);
        w.setPayee(SIM, true);
        vm.expectRevert(AgentWallet.NOT_OWNER.selector);
        w.setLimits(type(uint256).max, type(uint256).max);
        vm.expectRevert(AgentWallet.NOT_OWNER.selector);
        w.withdraw(agent, 1);
        vm.stopPrank();
    }

    function test_theOwnerCanStopTheAgentAndTakeTheMoneyBack() public {
        vm.startPrank(OWNER);
        w.setLimits(0, 0);
        w.withdraw(OWNER, 10_000_000);
        vm.stopPrank();
        assertEq(tok.balanceOf(OWNER), 10_000_000, "withdrawn");
        vm.prank(agent);
        vm.expectRevert(AgentWallet.OVER_PAYMENT_CAP.selector);
        w.pay(MILL, 1, 7, bytes32(0), bytes32(uint256(1)));
    }
}
