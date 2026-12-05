// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {Test, Vm} from "./utils/Test.sol";
import {JobBoardCore} from "../src/JobBoardCore.sol";
import {JobBoardToken, JobBoardTokenViews} from "../src/JobBoardToken.sol";
import {FabToken} from "../src/FabToken.sol";
import {SignatureTransfer} from "permit2/src/SignatureTransfer.sol";
import {ISignatureTransfer} from "permit2/src/interfaces/ISignatureTransfer.sol";
import {SignatureExpired, InvalidNonce} from "permit2/src/PermitErrors.sol";
import {SignatureVerification} from "permit2/src/libraries/SignatureVerification.sol";

// Posting a token bounty with one Permit2 signature (postJobWithPermit2), against the vendored Permit2
// SignatureTransfer. The EIP-712 digest is built here from the type strings written out by hand, not from the
// contract's constants, so a wrong type string in the contract fails these tests.
contract JobBoardTokenPermit2Test is Test {
    uint256 constant CLIENT_KEY = 0xC11E47;
    uint256 constant OTHER_KEY = 0x07E4;
    address constant RELAYER = address(0x4e1a);
    address constant VERIFIER = address(0xfe);
    uint64 constant COMMIT_DL = 1100;
    uint64 constant REVEAL_DL = 1200;
    uint64 constant SCORE_DL = 1300;
    uint256 constant BOUNTY = 300_000_000;
    uint256 constant START = 1_000_000_000;
    bytes32 constant DRAFT = bytes32(uint256(0xaa));
    bytes32 constant RULES = bytes32(uint256(0xbb));

    bytes32 constant TOKEN_PERMISSIONS_TYPEHASH = keccak256("TokenPermissions(address token,uint256 amount)");
    bytes32 constant POST_JOB_TYPEHASH = keccak256(
        "PostJob(bytes32 draftHash,bytes32 rulesHash,uint64 commitDl,uint64 revealDl,uint64 scoreDl,uint256 bounty)"
    );
    bytes32 constant PERMIT_WITNESS_TYPEHASH = keccak256(
        "PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,PostJob witness)PostJob(bytes32 draftHash,bytes32 rulesHash,uint64 commitDl,uint64 revealDl,uint64 scoreDl,uint256 bounty)TokenPermissions(address token,uint256 amount)"
    );

    FabToken tok;
    SignatureTransfer permit2;
    JobBoardTokenViews views;
    JobBoardToken board;
    address client;
    address other;

    struct Terms {
        bytes32 draftHash;
        bytes32 rulesHash;
        uint64 commitDl;
        uint64 revealDl;
        uint64 scoreDl;
        uint256 bounty;
    }

    function setUp() public {
        vm.warp(1000);
        tok = new FabToken();
        permit2 = new SignatureTransfer();
        views = new JobBoardTokenViews();
        board = new JobBoardToken(VERIFIER, address(tok), address(views), address(permit2));
        client = vm.addr(CLIENT_KEY);
        other = vm.addr(OTHER_KEY);
        tok.mint(client, START);
        tok.mint(other, START);
        // The one-time Permit2 setup: each owner approves Permit2 (never the board).
        vm.prank(client);
        tok.approve(address(permit2), type(uint256).max);
        vm.prank(other);
        tok.approve(address(permit2), type(uint256).max);
    }

    // ---------------------------------------------------------------- helpers

    function _v() internal view returns (JobBoardTokenViews) {
        return JobBoardTokenViews(address(board));
    }

    function _terms() internal pure returns (Terms memory) {
        return Terms(DRAFT, RULES, COMMIT_DL, REVEAL_DL, SCORE_DL, BOUNTY);
    }

    function _permit(uint256 amount, uint256 nonce, uint256 deadline) internal view returns (ISignatureTransfer.PermitTransferFrom memory) {
        return ISignatureTransfer.PermitTransferFrom({
            permitted: ISignatureTransfer.TokenPermissions({token: address(tok), amount: amount}),
            nonce: nonce,
            deadline: deadline
        });
    }

    function _sign(uint256 key, ISignatureTransfer.PermitTransferFrom memory p, Terms memory t) internal view returns (bytes memory) {
        bytes32 witness = keccak256(abi.encode(POST_JOB_TYPEHASH, t.draftHash, t.rulesHash, t.commitDl, t.revealDl, t.scoreDl, t.bounty));
        bytes32 structHash = keccak256(
            abi.encode(
                PERMIT_WITNESS_TYPEHASH,
                keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, p.permitted.token, p.permitted.amount)),
                address(board), // the spender: Permit2's msg.sender is the board (the views run on it)
                p.nonce,
                p.deadline,
                witness
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", permit2.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _submit(address who, Terms memory t, ISignatureTransfer.PermitTransferFrom memory p, bytes memory sig)
        internal
        returns (uint256)
    {
        vm.prank(RELAYER);
        return _v().postJobWithPermit2(who, t.draftHash, t.rulesHash, t.commitDl, t.revealDl, t.scoreDl, t.bounty, p, sig);
    }

    function _assertNothingMoved() internal view {
        assertEq(board.jobCount(), 0, "no job recorded");
        assertEq(tok.balanceOf(client), START, "client kept its tokens");
        assertEq(tok.balanceOf(address(board)), 0, "escrow empty");
    }

    // ---------------------------------------------------------------- happy path

    function test_witnessTypeStringIsTheOneSigned() public view {
        assertEq(keccak256(bytes(_v().WITNESS_TYPE_STRING())), keccak256(
            "PostJob witness)PostJob(bytes32 draftHash,bytes32 rulesHash,uint64 commitDl,uint64 revealDl,uint64 scoreDl,uint256 bounty)TokenPermissions(address token,uint256 amount)"
        ), "witness type string");
        assertEq(_v().POST_JOB_TYPEHASH(), POST_JOB_TYPEHASH, "PostJob typehash");
        assertEq(board.permit2(), address(permit2), "permit2 recorded");
    }

    function test_aRelayerPostsTheClientsJobWithOneSignature() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 7, 2000);
        bytes memory sig = _sign(CLIENT_KEY, p, _terms());
        vm.recordLogs();
        uint256 jobId = _submit(client, _terms(), p, sig);

        assertEq(jobId, 1, "job id");
        assertEq(tok.balanceOf(client), START - BOUNTY, "client paid the bounty");
        assertEq(tok.balanceOf(address(board)), BOUNTY, "board holds it");
        assertEq(tok.balanceOf(RELAYER), 0, "the relayer neither paid nor received tokens");
        assertEq(tok.allowance(client, address(board)), 0, "no approve to the board was needed");
        JobBoardCore.Job memory j = _v().getJob(jobId);
        assertEq(j.client, client, "the signer is the client, not the relayer");
        assertEq(j.bounty, BOUNTY, "bounty");
        assertEq(j.draftHash, DRAFT, "draft");
        assertEq(j.rulesHash, RULES, "rules");
        assertEq(uint256(j.scoreDl), SCORE_DL, "deadline");

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool seen;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == JobBoardCore.JobPosted.selector) {
                assertEq(logs[i].emitter, address(board), "JobPosted from the board");
                assertEq(logs[i].topics[2], bytes32(uint256(uint160(client))), "JobPosted names the client");
                seen = true;
            }
        }
        assertTrue(seen, "JobPosted emitted");
    }

    function test_aPermitForMoreThanTheBountyMovesOnlyTheBounty() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY * 2, 1, 2000);
        _submit(client, _terms(), p, _sign(CLIENT_KEY, p, _terms()));
        assertEq(tok.balanceOf(client), START - BOUNTY, "only the signed bounty moved");
    }

    function test_theRefundGoesToTheSigningClient() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 1, 2000);
        uint256 jobId = _submit(client, _terms(), p, _sign(CLIENT_KEY, p, _terms()));
        vm.warp(SCORE_DL);
        board.refund(jobId);
        assertEq(tok.balanceOf(client), START, "refunded to the client");
        assertEq(tok.balanceOf(RELAYER), 0, "not to the relayer");
    }

    // ---------------------------------------------------------------- refused

    function test_aSignatureFromAnotherKeyIsRefused() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 1, 2000);
        bytes memory sig = _sign(OTHER_KEY, p, _terms());
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        _submit(client, _terms(), p, sig);
        _assertNothingMoved();
    }

    function test_aRelayerCannotNameAnotherClient() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 1, 2000);
        bytes memory sig = _sign(CLIENT_KEY, p, _terms());
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        _submit(other, _terms(), p, sig); // other has approved Permit2 and has funds: still refused
        assertEq(tok.balanceOf(other), START, "other kept its tokens");
        _assertNothingMoved();
    }

    function test_tamperedJobTermsAreRefused() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY * 2, 1, 2000);
        bytes memory sig = _sign(CLIENT_KEY, p, _terms());
        Terms memory t;

        t = _terms();
        t.draftHash = bytes32(uint256(0xee));
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        _submit(client, t, p, sig);

        t = _terms();
        t.rulesHash = bytes32(uint256(0xee));
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        _submit(client, t, p, sig);

        t = _terms();
        t.scoreDl = SCORE_DL + 1;
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        _submit(client, t, p, sig);

        t = _terms();
        t.commitDl = COMMIT_DL - 1;
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        _submit(client, t, p, sig);

        t = _terms();
        t.bounty = BOUNTY + 1; // still within the permitted amount: only the witness catches it
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        _submit(client, t, p, sig);

        _assertNothingMoved();
    }

    function test_tamperedPermitFieldsAreRefused() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 1, 2000);
        bytes memory sig = _sign(CLIENT_KEY, p, _terms());
        ISignatureTransfer.PermitTransferFrom memory q = _permit(BOUNTY, 1, 3000); // later deadline
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        _submit(client, _terms(), q, sig);
        q = _permit(BOUNTY, 2, 2000); // another nonce
        vm.expectRevert(SignatureVerification.InvalidSigner.selector);
        _submit(client, _terms(), q, sig);
        _assertNothingMoved();
    }

    function test_aReplayedNonceIsRefused() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 42, 2000);
        bytes memory sig = _sign(CLIENT_KEY, p, _terms());
        _submit(client, _terms(), p, sig);
        vm.expectRevert(InvalidNonce.selector);
        _submit(client, _terms(), p, sig);
        // The same nonce for other terms is refused too: a nonce is spent once per owner.
        Terms memory t = _terms();
        t.draftHash = bytes32(uint256(0xcc));
        bytes memory sig2 = _sign(CLIENT_KEY, p, t);
        vm.expectRevert(InvalidNonce.selector);
        _submit(client, t, p, sig2);
        assertEq(board.jobCount(), 1, "one job only");
        assertEq(tok.balanceOf(client), START - BOUNTY, "paid once");
    }

    function test_anExpiredPermitIsRefused() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 1, 1050);
        bytes memory sig = _sign(CLIENT_KEY, p, _terms());
        vm.warp(1051);
        vm.expectRevert(abi.encodeWithSelector(SignatureExpired.selector, uint256(1050)));
        _submit(client, _terms(), p, sig);
        _assertNothingMoved();
    }

    function test_aBountyAbovethePermittedAmountIsRefused() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY - 1, 1, 2000);
        Terms memory t = _terms(); // the client even signed a bounty above what it permitted
        bytes memory sig = _sign(CLIENT_KEY, p, t);
        vm.expectRevert(abi.encodeWithSelector(ISignatureTransfer.InvalidAmount.selector, BOUNTY - 1));
        _submit(client, t, p, sig);
        _assertNothingMoved();
    }

    function test_aPermitForAnotherTokenIsRefused() public {
        FabToken otherTok = new FabToken();
        otherTok.mint(client, START);
        vm.prank(client);
        otherTok.approve(address(permit2), type(uint256).max);
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 1, 2000);
        p.permitted.token = address(otherTok);
        bytes memory sig = _sign(CLIENT_KEY, p, _terms());
        vm.expectRevert(JobBoardTokenViews.BAD_TOKEN.selector);
        _submit(client, _terms(), p, sig);
        assertEq(otherTok.balanceOf(client), START, "other token untouched");
        _assertNothingMoved();
    }

    function test_theBoardsOwnRulesStillApply() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 1, 2000);
        Terms memory t = _terms();
        t.commitDl = REVEAL_DL; // commitDl == revealDl
        bytes memory sig = _sign(CLIENT_KEY, p, t);
        vm.expectRevert(JobBoardCore.BAD_DEADLINES.selector);
        _submit(client, t, p, sig);
        _assertNothingMoved();
    }

    function test_calledOnTheViewsContractDirectlyItReverts() public {
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 1, 2000);
        bytes memory sig = _sign(CLIENT_KEY, p, _terms());
        vm.expectRevert();
        views.postJobWithPermit2(client, DRAFT, RULES, COMMIT_DL, REVEAL_DL, SCORE_DL, BOUNTY, p, sig);
        _assertNothingMoved();
    }

    function test_withoutPermit2ThePathIsDisabled() public {
        JobBoardToken bare = new JobBoardToken(VERIFIER, address(tok), address(views), address(0));
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 1, 2000);
        bytes memory sig = _sign(CLIENT_KEY, p, _terms());
        vm.expectRevert();
        JobBoardTokenViews(address(bare)).postJobWithPermit2(client, DRAFT, RULES, COMMIT_DL, REVEAL_DL, SCORE_DL, BOUNTY, p, sig);
        assertEq(bare.jobCount(), 0, "nothing recorded");
    }

    // ---------------------------------------------------------------- the approve path is unchanged

    function test_theApprovePathStillWorksNextToPermit2() public {
        vm.prank(client);
        tok.approve(address(board), BOUNTY);
        vm.prank(client);
        uint256 a = board.postJob(DRAFT, RULES, COMMIT_DL, REVEAL_DL, SCORE_DL, BOUNTY);
        ISignatureTransfer.PermitTransferFrom memory p = _permit(BOUNTY, 1, 2000);
        uint256 b = _submit(client, _terms(), p, _sign(CLIENT_KEY, p, _terms()));
        assertEq(a, 1, "approve path job");
        assertEq(b, 2, "permit2 path job");
        assertEq(_v().getJob(a).client, client, "approve path client");
        assertEq(tok.balanceOf(address(board)), 2 * BOUNTY, "both bounties escrowed");
    }
}
