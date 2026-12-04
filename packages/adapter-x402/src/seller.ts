// Seller side of x402 v2 on Hedera: requireX402Payment has the same shape as @fabswarm/core's requirePayment
// (packages/core/src/server/index.ts), with a facilitator in place of the local ledger.
//
// Every presented payment is identified by the Hedera transaction id parsed from the SIGNED TRANSACTION (the id the
// network itself refuses to accept twice), never by the client's JSON. Order of a request:
//
//  1. A presented payload this store already holds is resolved FIRST, before getRequirements (whose gate may now refuse,
//     e.g. ALREADY_SCORED after the paid run), against the requirements it was ISSUED for:
//       busy       -> 409 PAYMENT_PENDING
//       done       -> same signed bytes, payload matching what was issued: the stored response + receipt replayed
//       settling   -> the handler already ran: settlement is retried / confirmed; the handler never runs again
//       failed, or anything that does not match -> answered after the gate as 402 PAYMENT_FAILED / PAYMENT_USED
//  2. getRequirements (preconditions before money is asked for), then the 402 for no / unreadable signature.
//  3. A FRESH payload, in order:
//       not matching the requirements           -> 402 "No matching payment requirements"
//       validStart in the future or duration over 180 s (Hedera would refuse it) -> 402 PAYMENT_WINDOW
//       expiring before now + handlerBudgetSeconds -> 402 PAYMENT_EXPIRING
//       already on the network (txStatus)       -> 402 PAYMENT_USED; lookup failed -> 502 TX_STATUS_UNKNOWN (fail closed)
//       facilitator /verify refuses             -> 402 with its invalidReason (fee_payer_not_managed_by_facilitator also
//                                                   re-reads /supported once)
//       a durable "running" record is written (cannot be written -> 500, the handler does not run), the handler runs:
//         fails (>= 400 / throws)  -> running record removed, nothing settled, the payment stays usable
//         succeeds                 -> response kept as "settling", then /settle:
//           settled                       -> PAYMENT-RESPONSE, done
//           DUPLICATE on this first try   -> it was settled elsewhere: 402 PAYMENT_USED, nothing delivered, burned
//           definitely failed             -> 402 SETTLEMENT_FAILED, nothing delivered, burned
//           indeterminate                 -> 502 SETTLEMENT_UNKNOWN, kept settling: resend the SAME payload
//
// "Indeterminate" = a transport error / timeout, or errorReason "transaction_failed" (every submission error, including
// the SDK's DUPLICATE_TRANSACTION precheck). It is resolved with confirmSettlement (mirror node): a SUCCESS crediting payTo
// is success ONLY for a payment this store submitted (a timeout on our own first try, or a retry of our own settling
// claim); "not found" after expiry + mirror lag + clock skew is a definite failure; anything else stays settling.
import { createHash } from "node:crypto";
import { HEADERS, type PaymentRequirements } from "@fabswarm/core";
import type { PaidEnv } from "@fabswarm/core/server";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import { x402ResourceServer, type FacilitatorClient } from "@x402/core/server";
import { SettleError, VerifyError, type Network, type PaymentPayload, type PaymentRequirements as X402Requirements, type SettleResponse } from "@x402/core/types";
import { assertSupportedHederaNetwork, isValidHederaAsset, Transaction } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import type { Context, MiddlewareHandler, Next } from "hono";
import { MemoryX402Claims, type X402Claims, type X402Record } from "./claims.ts";
import { mirrorNodeSettlementCheck, mirrorNodeTxStatus, type SettlementCheck, type TxStatusCheck } from "./settlement.ts";

export const NO_MATCH = "No matching payment requirements"; // @x402/core's own wording for this failure
// The Hiero SDK signs with validStart backdated 3-8 s and a 120 s validDuration, so a payload lives 112-117 s from
// signing. A seller must not advertise a payment window longer than that.
export const MAX_TIMEOUT_SECONDS = 110;
export const DEFAULT_HANDLER_BUDGET_SECONDS = 30;
// A validStart further ahead than this is refused. Its own small allowance, NOT the clock-skew allowance: Hedera refuses
// a transaction whose valid start is still in the future, and /verify does not look at time, so every second allowed here
// is a window in which a payload could run the handler and never settle. The seller also waits for validStart to pass
// before it settles (a few seconds at most).
export const DEFAULT_MAX_FUTURE_START_SECONDS = 10;
export const DEFAULT_MAX_VALID_DURATION_SECONDS = 180; // Hedera's maximum transactionValidDuration
export const DEFAULT_CLOCK_SKEW_SECONDS = 120;
const RESERVED_EXTRA = ["feePayer", "paymentFlow", "assetTransferMethod"]; // filled in or decided here, never by the caller
const PLAIN_TX_ID = /^\d+\.\d+\.\d+@\d+\.\d{9}$/; // no scheduled / nonce ids
const ALREADY_SETTLED = "already_settled";

interface Decoded {
  payload: PaymentPayload;
  txId: string;
  txHash: string;
  validStart: number; // ms
  duration: number; // s
  expiresAt: number; // ms
}

// A PAYMENT-SIGNATURE value -> the payload plus what the signed transaction itself says (parsed with the Hiero SDK).
function decodeSignature(sig: string): Decoded | null {
  try {
    const payload = decodePaymentSignatureHeader(sig);
    if (payload.x402Version !== 2 || !payload.accepted || typeof payload.accepted !== "object" || !payload.payload || typeof payload.payload !== "object") return null;
    const transaction = (payload.payload as { transaction?: unknown }).transaction;
    if (typeof transaction !== "string" || !transaction) return null;
    const bytes = Buffer.from(transaction, "base64"); // the same decoding the facilitator applies
    const tx = Transaction.fromBytes(bytes);
    const id = tx.transactionId;
    const validStart = id?.validStart?.toDate().getTime();
    const txId = id?.toString();
    if (!txId || !PLAIN_TX_ID.test(txId) || validStart === undefined || !Number.isFinite(validStart)) return null;
    const duration = tx.transactionValidDuration ?? 120;
    return { payload, txId, txHash: createHash("sha256").update(bytes).digest("hex"), validStart, duration, expiresAt: validStart + duration * 1000 };
  } catch {
    return null;
  }
}

// The paymentRef requireX402Payment gives its handler (the Hedera transaction id), read from a PAYMENT-SIGNATURE value,
// for code that looks at the presented payment before the middleware runs. Unverified: it only decodes.
export function x402PaymentRefOf(sig: string): string | null {
  return decodeSignature(sig)?.txId ?? null;
}

export interface RequireX402PaymentOptions {
  // Same contract as requirePayment: the same request must give the same requirements, no timestamps or nonces in
  // `extra`, cheap preconditions here. It runs only for requests that do not present a payload this store holds.
  getRequirements(c: Context): Promise<PaymentRequirements | { status: 400 | 404 | 409; code: string }>;
  facilitator: FacilitatorClient; // an HTTPFacilitatorClient in the services
  network: string; // "hedera:testnet"
  assetId: string; // "0.0.0" (HBAR); amounts are tinybars
  claims?: X402Claims; // default in memory (one per middleware); a service needs openX402FileClaims(path), ONE per payTo
  maxTimeoutSeconds?: number; // the advertised window, <= MAX_TIMEOUT_SECONDS (checked here, once); longer values from getRequirements are clamped to it
  handlerBudgetSeconds?: number; // seconds the handler plus settlement may take; default 30 (with settleFirst: only the settlement)
  // Settle BEFORE the handler runs (default: after). For handlers that cannot be undone and must not start unpaid (a print,
  // an on-chain mark): a definite settlement failure means the handler never ran; a settled payment whose handler then fails
  // stays "paid", and a retry of the SAME payload runs the handler again without settling. So the handler MUST be idempotent
  // for one payment reference (txId). The payload's ~112 s window then covers only verify + settle, not the handler.
  settleFirst?: boolean;
  maxFutureStartSeconds?: number; // default 10; separate from clockSkewSeconds, which only widens the expiry side
  maxValidDurationSeconds?: number; // default 180
  clockSkewSeconds?: number; // allowance for this server's clock against the network's; default 120
  txStatus?: TxStatusCheck; // default mirrorNodeTxStatus(); asked before a fresh payload's handler runs
  confirmSettlement?: SettlementCheck; // default mirrorNodeSettlementCheck()
  mirrorLagSeconds?: number; // default 60
  supportedTtlSeconds?: number; // default 3600
  now?: () => number; // ms
  sleep?: (ms: number) => Promise<void>; // default setTimeout; used to wait for a just-future validStart before settling
}

type Outcome = { kind: "paid"; receipt: string } | { kind: "not_paid"; reason: string } | { kind: "unknown" };

export function requireX402Payment(o: RequireX402PaymentOptions): MiddlewareHandler<PaidEnv> {
  assertSupportedHederaNetwork(o.network);
  if (!isValidHederaAsset(o.assetId)) throw new Error(`requireX402Payment: ${o.assetId} is not a Hedera asset id`);
  const maxTimeout = o.maxTimeoutSeconds ?? MAX_TIMEOUT_SECONDS;
  if (!(Number.isInteger(maxTimeout) && maxTimeout >= 1 && maxTimeout <= MAX_TIMEOUT_SECONDS)) {
    throw new Error(`requireX402Payment: maxTimeoutSeconds must be 1..${MAX_TIMEOUT_SECONDS} (a Hedera payment lives 112-117 s from signing)`);
  }
  const budget = o.handlerBudgetSeconds ?? DEFAULT_HANDLER_BUDGET_SECONDS;
  if (!(budget >= 0 && budget < MAX_TIMEOUT_SECONDS)) throw new Error(`requireX402Payment: handlerBudgetSeconds must be between 0 and ${MAX_TIMEOUT_SECONDS}`);
  const network = o.network as Network;
  const claims = o.claims ?? new MemoryX402Claims();
  const check = o.confirmSettlement ?? mirrorNodeSettlementCheck();
  const txStatus = o.txStatus ?? mirrorNodeTxStatus();
  const futureMs = (o.maxFutureStartSeconds ?? DEFAULT_MAX_FUTURE_START_SECONDS) * 1000;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const maxDuration = o.maxValidDurationSeconds ?? DEFAULT_MAX_VALID_DURATION_SECONDS;
  const burnAfterMs = ((o.mirrorLagSeconds ?? 60) + (o.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS)) * 1000;
  const ttlMs = (o.supportedTtlSeconds ?? 3600) * 1000;
  const now = o.now ?? (() => Date.now());
  // Matching a payload against stored requirements needs only the registered scheme, not /supported.
  const matcher = new x402ResourceServer(o.facilitator).register(network, new ExactHederaScheme());

  // /supported, cached. A refresh builds a new resource server and swaps it in only once it has loaded, because
  // x402ResourceServer.initialize() clears its tables before fetching.
  let server: x402ResourceServer | null = null;
  let loadedAt = 0;
  let loading: Promise<void> | null = null;
  const refresh = () =>
    (loading ??= (async () => {
      const next = new x402ResourceServer(o.facilitator).register(network, new ExactHederaScheme());
      await next.initialize();
      server = next;
      loadedAt = now();
    })().finally(() => {
      loading = null;
    }));
  const ready = async (force = false): Promise<x402ResourceServer> => {
    if (!server || force || now() - loadedAt >= ttlMs) {
      try {
        await refresh();
      } catch (e) {
        if (!server) throw e; // keep serving with the last /supported when a refresh fails
      }
    }
    return server!;
  };

  const json = (body: unknown, status: number, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const challenge = async (srv: x402ResourceServer, url: string, accepts: X402Requirements, error?: string, body?: Record<string, unknown>): Promise<Response> => {
    const pr = await srv.createPaymentRequiredResponse([accepts], { url }, error);
    return json(body ?? { code: error ?? "PAYMENT_REQUIRED" }, 402, { [HEADERS.required]: encodePaymentRequiredHeader(pr) });
  };
  const replay = (rec: X402Record) => new Response(rec.body, { status: rec.status, headers: { "content-type": rec.contentType, ...(rec.receipt ? { [HEADERS.response]: rec.receipt } : {}) } });

  // Settle a payment whose handler has run. `ours` = this store submitted it before (a retry of its own settling claim),
  // so a confirmed duplicate is our own earlier attempt; on the first try a DUPLICATE means someone else settled it.
  const settle = async (srv: x402ResourceServer, d: Decoded, match: X402Requirements, ours: boolean): Promise<Outcome> => {
    let settled: SettleResponse | null = null;
    try {
      settled = await srv.settlePayment(d.payload, match);
    } catch (e) {
      if (e instanceof SettleError) settled = { success: false, errorReason: e.errorReason ?? "settle_failed", ...(e.errorMessage ? { errorMessage: e.errorMessage } : {}), transaction: e.transaction, network: e.network };
    }
    if (settled?.success) return { kind: "paid", receipt: encodePaymentResponseHeader(settled) };
    if (!ours) {
      // First attempt: an answer that is not a submission error means nothing was submitted (verify-type refusal), and a
      // DUPLICATE means someone else settled this transaction before us.
      if (settled && settled.errorReason !== "transaction_failed") return { kind: "not_paid", reason: settled.errorReason ?? "settle_failed" };
      if (settled && /DUPLICATE_TRANSACTION/.test(settled.errorMessage ?? "")) return { kind: "not_paid", reason: ALREADY_SETTLED };
    }
    // A retry of our own claim: settle re-runs /verify (balance preflight, fee payer still managed), which can fail
    // precisely BECAUSE our first attempt landed (the payer was debited) or for reasons unrelated to it (fee payer rotated).
    // So any non-success, like any indeterminate first attempt, is decided by the network: confirmSettlement.
    const status = await check({ transactionId: d.txId, network: o.network, payTo: match.payTo, amount: match.amount }).catch(() => "unknown" as const);
    if (status === "success") return { kind: "paid", receipt: encodePaymentResponseHeader({ success: true, transaction: d.txId, network }) };
    if (status === "failed") return { kind: "not_paid", reason: settled?.errorReason ?? "transaction_failed" };
    if (status === "not_found" && now() > d.expiresAt + burnAfterMs) return { kind: "not_paid", reason: settled?.errorReason ?? "transaction_failed" };
    return { kind: "unknown" };
  };
  // Record what settle() decided. The receipt when paid, otherwise the Response to send.
  const finish = async (srv: x402ResourceServer, url: string, d: Decoded, out: Outcome, rec: X402Record): Promise<string | Response> => {
    if (out.kind === "paid") {
      try {
        await claims.complete(d.txId, { ...rec, receipt: out.receipt, at: now() });
      } catch (e) {
        // Paid and delivered. Memory and disk both still say settling, so a retry re-confirms; nothing runs twice.
        console.error(`requireX402Payment: payment ${d.txId} settled but its claim could not be saved: ${(e as Error).message}`);
      }
      await claims.release(d.txId);
      return out.receipt;
    }
    if (out.kind === "not_paid") {
      try {
        await claims.fail(d.txId, { ...rec, reason: out.reason, at: now() });
      } finally {
        await claims.release(d.txId);
      }
      const issued = rec.issued as X402Requirements;
      return out.reason === ALREADY_SETTLED
        ? challenge(srv, url, issued, "PAYMENT_USED", { code: "PAYMENT_USED", reason: ALREADY_SETTLED })
        : challenge(srv, url, issued, out.reason, { code: "SETTLEMENT_FAILED", reason: out.reason });
    }
    await claims.release(d.txId); // stays settling
    return json({ code: "SETTLEMENT_UNKNOWN" }, 502);
  };

  // settle-first: the payment is settled, the handler has not succeeded yet. Run it (again), and keep its response.
  // The receipt goes on every answer, handler failure included: the buyer must learn it WAS charged and must resend the
  // SAME payload, never sign a fresh one.
  const deliver = async (c: Context, next: Next, d: Decoded, rec: X402Record): Promise<void> => {
    c.set("payment", { paymentRef: d.txId, requirements: rec.issued as PaymentRequirements });
    try {
      await next();
    } catch (e) {
      await claims.release(d.txId); // stays "paid": a retry runs the handler again
      throw e;
    }
    const res = c.res;
    res.headers.set(HEADERS.response, rec.receipt!);
    if (res.status >= 400) {
      await claims.release(d.txId);
      return;
    }
    const done: X402Record = { ...rec, status: res.status, contentType: res.headers.get("content-type") ?? "application/json", body: await res.clone().text(), at: now() };
    try {
      await claims.complete(d.txId, done);
    } catch (e) {
      console.error(`requireX402Payment: payment ${d.txId} was delivered but its claim could not be saved: ${(e as Error).message}`); // stays "paid": a retry runs the idempotent handler again
    }
    await claims.release(d.txId);
  };

  return async (c, next) => {
    const url = c.req.url;
    const sig = c.req.header(HEADERS.signature);
    const d = sig ? decodeSignature(sig) : null;

    // 1. A payload this store already holds: resolved before the gate.
    let verdict: { code: string; body?: Record<string, unknown> } | null = null;
    if (d) {
      const held = await claims.claim(d.txId);
      const same = (rec: X402Record) => rec.txHash === d.txHash && !!matcher.findMatchingRequirements([rec.issued as X402Requirements], d.payload);
      if (held.state === "busy") return c.json({ code: "PAYMENT_PENDING" }, 409);
      if (held.state === "done") {
        if (same(held.record)) return replay(held.record);
        verdict = { code: "PAYMENT_USED" };
      } else if (held.state === "failed") {
        const reason = held.record.reason ?? "settle_failed";
        verdict = same(held.record) && reason !== ALREADY_SETTLED ? { code: "PAYMENT_FAILED", body: { code: "PAYMENT_FAILED", reason } } : { code: "PAYMENT_USED" };
      } else if (held.state === "paid") {
        if (!same(held.record)) {
          await claims.release(d.txId);
          verdict = { code: "PAYMENT_USED" };
        } else {
          await deliver(c, next, d, held.record); // settled earlier, the handler did not succeed: run it again, never settle again
          return;
        }
      } else if (held.state === "settling") {
        if (!same(held.record)) {
          await claims.release(d.txId);
          verdict = { code: "PAYMENT_USED" };
        } else {
          try {
            let srv: x402ResourceServer;
            try {
              srv = await ready();
            } catch {
              await claims.release(d.txId);
              return c.json({ code: "FACILITATOR_UNAVAILABLE" }, 502);
            }
            const first = await settle(srv, d, held.record.issued as X402Requirements, true);
            if (held.record.status === 0 && first.kind === "paid") {
              // a settle-first record: the handler never ran. Settled now, so run it.
              const rec = { ...held.record, receipt: first.receipt, at: now() };
              await claims.paid(d.txId, rec);
              await deliver(c, next, d, rec);
              return;
            }
            const out = await finish(srv, url, d, first, held.record);
            return typeof out === "string" ? replay({ ...held.record, receipt: out }) : out;
          } catch (e) {
            await claims.release(d.txId);
            throw e;
          }
        }
      } else {
        await claims.release(d.txId); // fresh: claimed again below, after the gate
      }
    }

    // 2. The gate and the 402.
    const r = await o.getRequirements(c);
    if ("code" in r && "status" in r) return c.json({ code: r.code }, r.status);
    const base = r as PaymentRequirements;
    if (base.scheme !== "exact" || base.network !== o.network || base.asset !== o.assetId) {
      throw new Error(`requireX402Payment: getRequirements gave ${base.scheme}/${base.network}/${base.asset}, this route takes exact/${o.network}/${o.assetId}`);
    }
    const reserved = RESERVED_EXTRA.filter((k) => k in (base.extra ?? {}));
    if (reserved.length) throw new Error(`requireX402Payment: extra.${reserved.join(", extra.")} is set by the adapter, not by getRequirements`);
    const build = async (srv: x402ResourceServer) =>
      ((await srv.buildPaymentRequirements({
        scheme: "exact",
        network,
        payTo: base.payTo,
        price: { amount: base.amount, asset: o.assetId },
        maxTimeoutSeconds: Math.min(base.maxTimeoutSeconds, maxTimeout),
        extra: base.extra,
      })) as [X402Requirements])[0];
    let srv: x402ResourceServer;
    let req: X402Requirements;
    try {
      srv = await ready();
      req = await build(srv);
    } catch {
      return c.json({ code: "FACILITATOR_UNAVAILABLE" }, 502);
    }
    if (typeof req.extra.feePayer !== "string") return c.json({ code: "FACILITATOR_NO_FEE_PAYER" }, 502);
    if (verdict) return challenge(srv, url, req, verdict.code, verdict.body);
    if (!sig) return challenge(srv, url, req);
    if (!d) return challenge(srv, url, req, "INVALID_PAYMENT");

    // 3. A fresh payload.
    const { payload, txId } = d;
    const claim = await claims.claim(txId);
    if (claim.state !== "fresh") {
      if (claim.state === "settling") await claims.release(txId);
      return c.json({ code: "PAYMENT_PENDING" }, 409); // raced with another request for the same payload: try again
    }
    const giveUp = async () => {
      try {
        await claims.abandon(txId);
      } catch (e) {
        console.error(`requireX402Payment: running record of ${txId} could not be removed: ${(e as Error).message}`);
      }
      await claims.release(txId);
    };
    try {
      const match = srv.findMatchingRequirements([req], payload);
      if (!match) {
        await claims.release(txId);
        return challenge(srv, url, req, NO_MATCH, { code: "NO_MATCHING_REQUIREMENTS" });
      }
      if (d.validStart > now() + futureMs || d.duration > maxDuration) {
        await claims.release(txId);
        return challenge(srv, url, req, "PAYMENT_WINDOW");
      }
      if (now() + budget * 1000 > d.expiresAt) {
        await claims.release(txId);
        return challenge(srv, url, req, "PAYMENT_EXPIRING");
      }
      const onNetwork = await txStatus({ transactionId: txId, network: o.network }).catch(() => "unknown" as const);
      if (onNetwork !== "not_found") {
        await claims.release(txId);
        return onNetwork === "known" ? challenge(srv, url, req, "PAYMENT_USED") : c.json({ code: "TX_STATUS_UNKNOWN" }, 502);
      }
      let verified: { isValid: boolean; invalidReason?: string };
      try {
        verified = await srv.verifyPayment(payload, match);
      } catch (e) {
        if (!(e instanceof VerifyError)) {
          await claims.release(txId);
          return c.json({ code: "FACILITATOR_UNAVAILABLE" }, 502);
        }
        verified = { isValid: false, ...(e.invalidReason ? { invalidReason: e.invalidReason } : {}) };
      }
      if (!verified.isValid) {
        await claims.release(txId);
        const reason = verified.invalidReason ?? "PAYMENT_REJECTED";
        if (reason === "fee_payer_not_managed_by_facilitator") {
          try {
            const fresh = await ready(true);
            return await challenge(fresh, url, await build(fresh), reason);
          } catch {
            // fall through with the cached requirements
          }
        }
        return challenge(srv, url, req, reason);
      }

      const base0: X402Record = { issued: match, txHash: d.txHash, expiresAt: d.expiresAt, status: 0, contentType: "", body: "", at: now() };
      await claims.start(txId, base0); // durable before the handler; if it cannot be written: 500, the handler does not run
      if (o.settleFirst) {
        await claims.settling(txId, base0); // durable BEFORE settling: a crash after the facilitator submitted is confirmed on the network, never burned
        if (d.validStart >= now()) await sleep(d.validStart - now() + 1000); // the network refuses a not-yet-valid transaction
        const out = await settle(srv, d, match, false);
        if (out.kind === "paid") {
          const rec: X402Record = { ...base0, receipt: out.receipt, at: now() };
          await claims.paid(txId, rec);
          await deliver(c, next, d, rec);
          return;
        }
        return (await finish(srv, url, d, out, base0)) as Response; // not paid (burned) or unknown (502): the handler never ran
      }
      c.set("payment", { paymentRef: txId, requirements: match as PaymentRequirements });
      try {
        await next();
      } catch (e) {
        await giveUp(); // the handler threw: nothing to settle, the payment stays usable
        throw e;
      }
      const res = c.res;
      if (res.status >= 400) {
        await giveUp();
        return;
      }

      // The handler succeeded: keep its response (settling) before settling. From here it never runs again for txId.
      // If this write fails the running record stays: the payload then reads as interrupted (burned), never re-run.
      const rec: X402Record = { ...base0, status: res.status, contentType: res.headers.get("content-type") ?? "application/json", body: await res.clone().text(), at: now() };
      await claims.settling(txId, rec);
      if (d.validStart >= now()) await sleep(d.validStart - now() + 1000); // the network refuses a not-yet-valid transaction
      const out = await finish(srv, url, d, await settle(srv, d, match, false), rec);
      if (typeof out === "string") {
        res.headers.set(HEADERS.response, out);
        return;
      }
      c.res = undefined;
      c.res = out;
    } catch (e) {
      await claims.release(txId); // drops the lock only: a running or settling record stays as written
      throw e;
    }
  };
}
