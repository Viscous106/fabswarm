// x402 on Tachi: an agent pays another agent for a service with a payment it SIGNS, and the seller settles it on chain
// through the buyer's AgentWallet before (or right after) serving. Same headers and base64-JSON encoding as x402 v2:
//
//   POST /verify                          -> 402, PAYMENT-REQUIRED { x402Version: 2, accepts: [requirements] }
//   POST /verify + PAYMENT-SIGNATURE      -> the seller checks the signed Payment against the requirements, simulates
//                                            AgentWallet.payWithSig on Tachi (a cap, payee list or nonce refusal comes
//                                            back by name, with nothing spent), settles it, checks that the token
//                                            really moved to it, serves, and answers with PAYMENT-RESPONSE { transaction }
//
// The requirements: scheme "exact", network "eip155:1413695561" (Tachi's EVM), asset = the token's address, amount in
// token units, payTo = the seller's address, extra.jobId. The buyer signs an EIP-712 `Payment` for its own AgentWallet:
// { payee, amount, jobId, quoteHash = hashJson(requirements), nonce (random), validBefore }. So a signature pays exactly
// one quote, to one payee, once, before a deadline, inside the limits the wallet's owner set; the seller can neither
// raise it nor reuse it. The buyer needs no gas: the seller submits the transaction and pays for it in sats.
//
// What the seller trusts: only the chain. A payment counts when the settlement receipt has the token contract named in
// the requirements emitting Transfer(wallet -> payTo, amount); a contract that merely looks like an AgentWallet cannot
// fake that. Whether a payment was already settled is also read from the chain (the wallet's Paid event for the nonce),
// so a seller that crashed after settling, or a buyer that retries the same payload, never pays or settles twice.
import { decodeHeader, encodeHeader, hashJson, HEADERS, type Address, type PaymentRequired, type PaymentRequirements, type PaymentsPort } from "@fabswarm/core";
import type { PaymentClaims, StoredResponse } from "@fabswarm/core/server";
import type { Context, MiddlewareHandler } from "hono";
import { decodeErrorResult, decodeEventLog, encodeFunctionData, hexToSignature, isAddress, toEventSelector, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { agentWalletAbi, fabTokenAbi } from "./artifacts.ts";
import { TachiRpc, with0x } from "./rpc.ts";
import { TachiRevertError, type TachiSender } from "./sender.ts";
import { TACHI_CHAIN_ID } from "./transport.ts";

export const TACHI_NETWORK = `eip155:${TACHI_CHAIN_ID}`;
export const PAYMENT_TYPES = {
  Payment: [
    { name: "payee", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "jobId", type: "uint256" },
    { name: "quoteHash", type: "bytes32" },
    { name: "nonce", type: "bytes32" },
    { name: "validBefore", type: "uint64" },
  ],
} as const;
export const walletDomain = (wallet: Address) => ({ name: "FabSwarm AgentWallet", version: "1", chainId: TACHI_CHAIN_ID, verifyingContract: wallet }) as const;

export interface SignedPayment {
  wallet: Address;
  payment: { payee: Address; amount: string; jobId: string; quoteHash: Hex; nonce: Hex; validBefore: number };
  signature: Hex;
}
export interface TachiPaymentPayload {
  x402Version: 2;
  scheme: "exact";
  network: string;
  payload: SignedPayment;
}

const lower = (a: string) => a.toLowerCase() as Address;
const isHex32 = (h: unknown): h is Hex => typeof h === "string" && /^0x[0-9a-fA-F]{64}$/.test(h);

// ---------------------------------------------------------------- buyer

export interface TachiBuyerOptions {
  key: Hex; // the agent's key (the AgentWallet's `agent`); signs payments, never sends anything
  wallet: Address; // the agent's AgentWallet
  token: Address; // the only asset it pays in
  maxAmount?: bigint; // a per-payment cap on top of the wallet's own (default: none here)
  validitySeconds?: number; // how long a signed payment stays valid (default 300, never above the seller's maxTimeoutSeconds + 60)
  now?: () => number; // unix seconds
}

// PaymentsPort that signs. Like the Hedera x402 buyer, its paymentRef is the bearer payload itself (send it with
// signatureHeader, show it with display), and it pays only to the payee the caller verified (`expect.payTo`).
export class TachiX402Payments implements PaymentsPort {
  private readonly o: TachiBuyerOptions;
  private readonly agent: ReturnType<typeof privateKeyToAccount>;

  constructor(o: TachiBuyerOptions) {
    if (!isAddress(o.wallet) || !isAddress(o.token)) throw new Error("TachiX402Payments: wallet and token must be addresses");
    this.o = o;
    this.agent = privateKeyToAccount(o.key);
  }

  get address(): Address {
    return lower(this.agent.address);
  }

  async pay(req: PaymentRequirements, payer: Address, expect?: { payTo?: string }): Promise<{ paymentRef: string }> {
    if (lower(payer) !== this.address) throw new Error(`this payments port signs for ${this.address}, not ${payer}`);
    if (req.scheme !== "exact" || req.network !== TACHI_NETWORK) throw new Error(`not a Tachi x402 requirement (${req.scheme} on ${req.network}); expected exact on ${TACHI_NETWORK}`);
    if (lower(req.asset) !== lower(this.o.token)) throw new Error(`the seller asks for asset ${req.asset}, this agent pays only in ${this.o.token}`);
    if (!expect?.payTo || lower(expect.payTo) !== lower(req.payTo)) throw new Error(`refusing to sign: the payee ${req.payTo} was not verified by the caller (expected ${expect?.payTo ?? "a verified payee"})`);
    if (!isAddress(req.payTo)) throw new Error(`payTo is not an address: ${req.payTo}`);
    const amount = BigInt(req.amount);
    if (amount <= 0n) throw new Error("refusing to sign a zero payment");
    if (this.o.maxAmount !== undefined && amount > this.o.maxAmount) throw new Error(`the seller asks for ${amount}, above this agent's per-payment cap of ${this.o.maxAmount}`);
    const jobId = req.extra.jobId;
    if (typeof jobId !== "number" || !Number.isSafeInteger(jobId) || jobId < 0) throw new Error("the requirement has no numeric extra.jobId");
    const now = this.o.now?.() ?? Math.floor(Date.now() / 1000);
    const validity = Math.min(this.o.validitySeconds ?? 300, req.maxTimeoutSeconds + 60);
    const payment = {
      payee: lower(req.payTo),
      amount: amount.toString(),
      jobId: String(jobId),
      quoteHash: hashJson(req),
      nonce: toHex(crypto.getRandomValues(new Uint8Array(32))),
      validBefore: now + validity,
    };
    const signature = await this.agent.signTypedData({
      domain: walletDomain(this.o.wallet),
      types: PAYMENT_TYPES,
      primaryType: "Payment",
      message: { ...payment, amount, jobId: BigInt(jobId), validBefore: BigInt(payment.validBefore) },
    });
    const body: TachiPaymentPayload = { x402Version: 2, scheme: "exact", network: TACHI_NETWORK, payload: { wallet: lower(this.o.wallet), payment, signature } };
    return { paymentRef: encodeHeader(body) };
  }

  signatureHeader(paymentRef: string): string {
    return paymentRef;
  }

  display(paymentRef: string): string {
    try {
      const p = decodeHeader<TachiPaymentPayload>(paymentRef).payload;
      return `tachi-x402:${p.wallet}:${p.payment.nonce.slice(0, 18)}`;
    } catch {
      return "tachi-x402:(unreadable)";
    }
  }
}

// ---------------------------------------------------------------- seller

// The paymentRef the seller hands its handler for a PAYMENT-SIGNATURE header ("<wallet>:<nonce>", lower case), or null
// when the header is not a Tachi payment. Lets a seller tell "this same payment again" from "another payment" before
// the gate runs (the manufacturer's ALREADY_PAID check).
export function tachiPaymentRefOf(header: string): string | null {
  try {
    const sp = decodeHeader<TachiPaymentPayload>(header)?.payload;
    if (!sp || !isAddress(sp.wallet) || !isHex32(sp.payment?.nonce)) return null;
    return `${lower(sp.wallet)}:${sp.payment.nonce.toLowerCase()}`;
  } catch {
    return null;
  }
}

export interface TachiSellerOptions {
  getRequirements(c: Context): Promise<PaymentRequirements | { status: 400 | 404 | 409; code: string; message?: string }>;
  rpc: TachiRpc;
  sender: TachiSender; // holds the seller's key: it submits the settlement and pays its gas
  payTo: Address; // the seller's address (a configured key of `sender`)
  claims: PaymentClaims; // in-flight lock and stored responses, keyed by wallet:nonce
  settle: "before" | "after"; // before: settle, then serve (a print). after: serve, settle, then answer (a fee)
  handlerBudgetSeconds?: number; // a signed payment must stay valid this long after it arrives (default 60)
  lookbackBlocks?: number; // how far back "already settled?" searches the wallet's Paid events (default 100,000 blocks, ~6 days)
  now?: () => number;
}

export interface TachiPaidEnv {
  Variables: { payment: { paymentRef: string; requirements: PaymentRequirements; transaction?: Hex } };
}

const PAID_TOPIC = toEventSelector("Paid(bytes32,address,uint256,uint256,bytes32,address)");

export function requireTachiPayment(o: TachiSellerOptions): MiddlewareHandler<TachiPaidEnv> {
  const budget = o.handlerBudgetSeconds ?? 60;
  const payTo = lower(o.payTo);
  o.sender.account(payTo); // throws now, at startup, if the seller cannot settle

  return async (c, next) => {
    const r = await o.getRequirements(c);
    if ("code" in r && "status" in r) return c.json(r.message ? { code: r.code, message: r.message } : { code: r.code }, r.status);
    const req = r as PaymentRequirements;
    const challenge = (error?: string, message?: string) => {
      const body: PaymentRequired = { x402Version: 2, resource: { url: c.req.url }, accepts: [req], ...(error ? { error } : {}) };
      c.header(HEADERS.required, encodeHeader(body));
      return c.json({ code: error ?? "PAYMENT_REQUIRED", ...(message ? { message } : {}) }, 402);
    };
    if (req.network !== TACHI_NETWORK || lower(req.payTo) !== payTo) throw new Error(`requireTachiPayment: requirements must be on ${TACHI_NETWORK} and pay ${payTo}`);

    const header = c.req.header(HEADERS.signature);
    if (!header) return challenge();
    let sp: SignedPayment;
    try {
      const body = decodeHeader<TachiPaymentPayload>(header);
      if (body?.x402Version !== 2 || body.scheme !== "exact" || body.network !== TACHI_NETWORK) throw new Error();
      sp = body.payload;
      const p = sp?.payment;
      if (!isAddress(sp.wallet) || !p || !isAddress(p.payee) || !/^[0-9]+$/.test(p.amount) || !/^[0-9]+$/.test(p.jobId) || !isHex32(p.quoteHash) || !isHex32(p.nonce)) throw new Error();
      if (!Number.isSafeInteger(p.validBefore) || typeof sp.signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(sp.signature)) throw new Error();
    } catch {
      return challenge("INVALID_PAYMENT");
    }
    const p = sp.payment;
    const ref = `${lower(sp.wallet)}:${p.nonce.toLowerCase()}`;

    // The payment must be for exactly these requirements.
    const quoteHash = hashJson(req);
    if (lower(p.payee) !== payTo || p.amount !== req.amount || p.jobId !== String(req.extra.jobId) || p.quoteHash.toLowerCase() !== quoteHash.toLowerCase()) {
      return challenge("PAYMENT_MISMATCH", "the signed payment is not for these requirements (payee, amount, job or quote differ)");
    }

    const claim = await o.claims.claim(ref);
    if (claim === "pending") return c.json({ code: "PAYMENT_PENDING" }, 409);
    if (claim !== "fresh") {
      if (claim.quoteHash !== quoteHash) return challenge("PAYMENT_USED");
      const stored = claim as StoredResponse & { receipt?: string };
      return new Response(stored.body, { status: stored.status, headers: { "content-type": stored.contentType, ...(stored.receipt ? { [HEADERS.response]: stored.receipt } : {}) } });
    }

    let transaction: Hex | undefined;
    try {
      const sig = hexToSignature(sp.signature);
      const call = encodeFunctionData({
        abi: agentWalletAbi,
        functionName: "payWithSig",
        args: [{ payee: p.payee, amount: BigInt(p.amount), jobId: BigInt(p.jobId), quoteHash: p.quoteHash, nonce: p.nonce, validBefore: BigInt(p.validBefore) }, Number(sig.v ?? 27n), sig.r, sig.s],
      });

      // Already settled (a retry, or a crash after settling)? The chain says so.
      transaction = await settledBefore(o, sp, quoteHash);
      if (!transaction) {
        const now = o.now?.() ?? Math.floor(Date.now() / 1000);
        if (p.validBefore - now < budget) {
          await o.claims.release(ref);
          return challenge("PAYMENT_EXPIRING", `the signed payment must stay valid at least ${budget} s; it expires in ${p.validBefore - now} s`);
        }
        const sim = await o.rpc.call({ from: payTo, to: sp.wallet, data: call });
        if (sim.status !== 1) {
          await o.claims.release(ref);
          const name = errorName(sim.return_data);
          return challenge(name ?? "PAYMENT_REFUSED", `the buyer's AgentWallet refuses this payment${name ? ` (${name})` : ""}`);
        }
      }

      const settleNow = async (): Promise<Hex> => {
        const { hash, receipt } = await o.sender.send({ from: payTo, to: sp.wallet, data: call });
        if (!movedToMe(receipt.logs ?? [], req.asset, sp.wallet, payTo, BigInt(p.amount))) throw new Error(`settlement ${hash} did not move ${p.amount} of ${req.asset} to ${payTo}`);
        return hash;
      };

      if (o.settle === "before" && !transaction) transaction = await settleNow();
      c.set("payment", { paymentRef: ref, requirements: req, ...(transaction ? { transaction } : {}) });
      await next();
      const res = c.res;
      if (res.status >= 400) {
        // Not delivered. Unsettled: the payment is still the buyer's to retry. Settled (before): the retry runs the handler
        // again without paying again (settledBefore finds it), so the handler must be idempotent per payment.
        await o.claims.release(ref);
        return;
      }
      if (!transaction) {
        try {
          transaction = await settleNow();
        } catch (e) {
          await o.claims.release(ref);
          const name = e instanceof TachiRevertError ? errorName(e.data) : undefined;
          // The work is done but not paid for: withhold it.
          return challenge(name ?? "SETTLEMENT_FAILED", `settlement failed: ${(e as Error).message.slice(0, 200)}`);
        }
      }
      const receipt = encodeHeader({ success: true, transaction, transactionId: transaction, network: TACHI_NETWORK, payer: lower(sp.wallet) });
      res.headers.set(HEADERS.response, receipt);
      await o.claims.complete(ref, { quoteHash, status: res.status, contentType: res.headers.get("content-type") ?? "application/json", body: await res.clone().text(), receipt } as never);
    } catch (e) {
      await o.claims.release(ref);
      throw e;
    }
  };
}

// The name of an AgentWallet (or token) error in revert data, if it is one.
function errorName(data: string | undefined): string | undefined {
  if (!data || data === "0x") return undefined;
  for (const abi of [agentWalletAbi, fabTokenAbi]) {
    try {
      return decodeErrorResult({ abi, data: data as Hex }).errorName;
    } catch {
      /* not this contract's */
    }
  }
  return undefined;
}

// Did the token contract emit Transfer(from -> to, amount) in these logs?
function movedToMe(logs: { address: string; topics: string[]; data: string }[], token: string, from: string, to: string, amount: bigint): boolean {
  return logs.some((l) => {
    if (lower(l.address) !== lower(token)) return false;
    try {
      const d = decodeEventLog({ abi: fabTokenAbi, topics: l.topics as [Hex, ...Hex[]], data: (l.data || "0x") as Hex });
      return d.eventName === "Transfer" && lower(d.args.from) === lower(from) && lower(d.args.to) === lower(to) && d.args.value === amount;
    } catch {
      return false;
    }
  });
}

// The settlement transaction of this signed payment, if the wallet already emitted Paid for its nonce with these terms.
async function settledBefore(o: TachiSellerOptions, sp: SignedPayment, quoteHash: Hex): Promise<Hex | undefined> {
  const head = await o.rpc.height();
  const from = Math.max(1, head - (o.lookbackBlocks ?? 100_000));
  const logs = await o.rpc.logs({ from, to: head, address: sp.wallet, topics: [PAID_TOPIC, sp.payment.nonce.toLowerCase()] });
  for (const l of logs) {
    try {
      const d = decodeEventLog({ abi: agentWalletAbi, topics: l.topics as [Hex, ...Hex[]], data: l.data as Hex });
      if (d.eventName !== "Paid") continue;
      const a = d.args as { payee: string; jobId: bigint; amount: bigint; quoteHash: Hex };
      if (lower(a.payee) === lower(sp.payment.payee) && a.amount === BigInt(sp.payment.amount) && a.jobId === BigInt(sp.payment.jobId) && a.quoteHash.toLowerCase() === quoteHash.toLowerCase()) {
        return with0x(l.tx_hash) as Hex;
      }
    } catch {
      /* not a Paid log */
    }
  }
  return undefined;
}
