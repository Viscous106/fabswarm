// SPDX-License-Identifier: MIT
pragma solidity 0.8.33;

import {SafeToken} from "./SafeToken.sol";

/// @title AgentWallet: an AI agent's spending money, with limits the agent cannot lift
/// @notice A person (the owner) funds the wallet with tokens and sets the rules; the agent's key can only pay with it
///   inside those rules, so a buggy, tricked or stolen agent key can lose at most the daily cap, only to payees the
///   owner listed. Every payment names the job and the quote it pays for, on chain.
///
///   Two ways for the agent to pay:
///   - `pay(...)`: the agent sends the transaction itself (it needs gas);
///   - `payWithSig(...)`: the agent signs an EIP-712 `Payment` off chain and the payee submits it. This is the x402
///     flow on Tachi: a seller answers 402 with what it wants, the agent signs, the seller settles here and only then
///     serves. The agent never needs gas, and the seller cannot change the amount, payee, job or quote it was given.
///
///   Rules, checked on every payment: the payee is listed; 0 < amount <= perPaymentCap; the amount fits in what is left
///   of dailyCap for the current UTC day; the nonce was never used (each authorization settles at most once); a signed
///   payment is not expired. A refused payment reverts with the rule's error, so the refusal itself is on chain.
/// @dev The owner can change the limits and the payee list at any time, and withdraw everything (the off switch for a
///   compromised agent). The agent key is fixed: replace the wallet to replace the agent.
contract AgentWallet {
    using SafeToken for address;

    error NOT_OWNER();
    error NOT_AGENT();
    error PAYEE_NOT_ALLOWED();
    error BAD_AMOUNT();
    error OVER_PAYMENT_CAP();
    error OVER_DAILY_CAP();
    error NONCE_USED();
    error EXPIRED();
    error BAD_SIGNATURE();

    event Paid(bytes32 indexed nonce, address indexed payee, uint256 indexed jobId, uint256 amount, bytes32 quoteHash, address submitter);
    event PayeeSet(address indexed payee, bool allowed);
    event LimitsSet(uint256 perPaymentCap, uint256 dailyCap);
    event Withdrawn(address indexed to, uint256 amount);

    /// @notice What the agent signs for `payWithSig`.
    struct Payment {
        address payee;
        uint256 amount;
        uint256 jobId;
        bytes32 quoteHash; // the hash of the payment requirements (the quote) this pays for
        bytes32 nonce; // random, chosen by the agent; single use
        uint64 validBefore; // unix seconds; the payment is refused at or after this time
    }

    bytes32 public constant PAYMENT_TYPEHASH =
        keccak256("Payment(address payee,uint256 amount,uint256 jobId,bytes32 quoteHash,bytes32 nonce,uint64 validBefore)");
    bytes32 public immutable DOMAIN_SEPARATOR;

    address public immutable owner;
    address public immutable agent;
    address public immutable token;

    uint256 public perPaymentCap;
    uint256 public dailyCap;
    uint256 public spentToday; // in the UTC day `day`
    uint64 public day; // block.timestamp / 1 days when spentToday was last written
    mapping(address => bool) public allowedPayee;
    mapping(bytes32 => bool) public usedNonce;

    constructor(address owner_, address agent_, address token_, uint256 perPaymentCap_, uint256 dailyCap_) {
        owner = owner_;
        agent = agent_;
        token = token_;
        perPaymentCap = perPaymentCap_;
        dailyCap = dailyCap_;
        emit LimitsSet(perPaymentCap_, dailyCap_);
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("FabSwarm AgentWallet"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
    }

    // ---- the agent ----

    /// @notice The agent pays a listed payee directly (the agent sends this transaction).
    function pay(address payee, uint256 amount, uint256 jobId, bytes32 quoteHash, bytes32 nonce) external {
        if (msg.sender != agent) revert NOT_AGENT();
        _spend(payee, amount, jobId, quoteHash, nonce);
    }

    /// @notice Anyone (normally the payee) submits a payment the agent signed. See `paymentDigest`.
    function payWithSig(Payment calldata p, uint8 v, bytes32 r, bytes32 s) external {
        if (block.timestamp >= p.validBefore) revert EXPIRED();
        // Low-s only (EIP-2): the other form of the same signature must not pass as a second authorization.
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) revert BAD_SIGNATURE();
        address signer = ecrecover(paymentDigest(p), v, r, s);
        if (signer == address(0) || signer != agent) revert BAD_SIGNATURE();
        _spend(p.payee, p.amount, p.jobId, p.quoteHash, p.nonce);
    }

    // ---- the owner ----

    function setPayee(address payee, bool allowed) external {
        if (msg.sender != owner) revert NOT_OWNER();
        allowedPayee[payee] = allowed;
        emit PayeeSet(payee, allowed);
    }

    function setLimits(uint256 perPaymentCap_, uint256 dailyCap_) external {
        if (msg.sender != owner) revert NOT_OWNER();
        perPaymentCap = perPaymentCap_;
        dailyCap = dailyCap_;
        emit LimitsSet(perPaymentCap_, dailyCap_);
    }

    function withdraw(address to, uint256 amount) external {
        if (msg.sender != owner) revert NOT_OWNER();
        emit Withdrawn(to, amount);
        token.push(to, amount);
    }

    // ---- views ----

    /// @notice The EIP-712 digest the agent signs for `p` (domain: "FabSwarm AgentWallet", version "1", this chain, this wallet).
    function paymentDigest(Payment calldata p) public view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(PAYMENT_TYPEHASH, p.payee, p.amount, p.jobId, p.quoteHash, p.nonce, p.validBefore));
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
    }

    /// @notice How much the agent may still spend today (UTC), ignoring the per-payment cap.
    function remainingToday() external view returns (uint256) {
        uint256 spent = uint64(block.timestamp / 1 days) == day ? spentToday : 0;
        return spent >= dailyCap ? 0 : dailyCap - spent;
    }

    // ---- internals ----

    function _spend(address payee, uint256 amount, uint256 jobId, bytes32 quoteHash, bytes32 nonce) private {
        if (!allowedPayee[payee]) revert PAYEE_NOT_ALLOWED();
        if (amount == 0) revert BAD_AMOUNT();
        if (amount > perPaymentCap) revert OVER_PAYMENT_CAP();
        if (usedNonce[nonce]) revert NONCE_USED();
        uint64 today = uint64(block.timestamp / 1 days);
        uint256 spent = today == day ? spentToday : 0;
        if (spent + amount > dailyCap) revert OVER_DAILY_CAP();
        usedNonce[nonce] = true;
        spentToday = spent + amount;
        day = today;
        emit Paid(nonce, payee, jobId, amount, quoteHash, msg.sender);
        token.push(payee, amount);
    }
}
