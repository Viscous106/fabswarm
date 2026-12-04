// requireX402Payment against the LOCAL MOCK facilitator and MOCK mirror node (test/mockFacilitator.ts). Nothing here
// touches Hedera or a real facilitator: these tests show the adapter's own rules, not live behaviour.
import { decodeHeader, HEADERS, type PaymentRequirements } from "@fabswarm/core";
import type { PaidEnv } from "@fabswarm/core/server";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, decodePaymentSignatureHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { HTTPFacilitatorClient } from "@x402/core/server";
import type { PaymentPayload } from "@x402/core/types";
import { AccountId, createClientHederaSigner, Hbar, inspectHederaTransaction, PrivateKey, Transaction, TransactionId, TransferTransaction } from "@x402/hedera";
import { Hono } from "hono";
import { afterEach, describe, expect, test, vi } from "vitest";
import { MemoryX402Claims, type X402Claims } from "../src/claims.ts";
import { MAX_TIMEOUT_SECONDS, requireX402Payment, x402PaymentRefOf, type RequireX402PaymentOptions } from "../src/seller.ts";
import { FEE_PAYER, HBAR, NETWORK, PAYEE, PAYER, requirement, START_BALANCE, world, type World } from "./world.ts";

type Gate = PaymentRequirements | { status: 400 | 404 | 409; code: string };

interface Shop {
  app: Hono<PaidEnv>;
  runs: { paymentRef: string; requirements: PaymentRequirements }[];
  handler: { status: number; throws?: boolean; during?: () => void };
}

function shop(w: World, getRequirements: () => Promise<Gate> | Gate = () => requirement(), over: Partial<RequireX402PaymentOptions> = {}): Shop {
  const s: Shop = { app: new Hono<PaidEnv>(), runs: [], handler: { status: 200 } };
  s.app.post(
    "/buy",
    requireX402Payment({ getRequirements: async () => getRequirements(), facilitator: w.facilitator, network: NETWORK, assetId: HBAR, confirmSettlement: w.check, txStatus: w.txStatus, now: w.now,
      sleep: async (ms: number) => void (w.clock.ms = (w.clock.ms ?? Date.now()) + ms), // the test clock moves instead of waiting
      ...over }),
    (c) => {
      s.runs.push(c.get("payment"));
      s.handler.during?.();
      if (s.handler.throws) throw new Error("handler blew up");
      return c.json({ ok: s.handler.status < 400, run: s.runs.length }, s.handler.status as 200);
    },
  );
  return s;
}

const post = (s: Shop, sig?: string) => s.app.request("/buy", { method: "POST", headers: sig ? { [HEADERS.signature]: sig } : {} });

async function challenge(s: Shop) {
  const res = await post(s);
  expect(res.status).toBe(402);
  const header = res.headers.get(HEADERS.required);
  expect(header).toBeTruthy();
  return decodePaymentRequiredHeader(header!);
}

const txOf = (paymentRef: string) => (decodePaymentSignatureHeader(paymentRef).payload as { transaction: string }).transaction;
const txIdOf = (paymentRef: string) => inspectHederaTransaction(txOf(paymentRef)).transactionId;
const b64json = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");

async function paid(w: World, s: Shop) {
  const req = (await challenge(s)).accepts[0] as PaymentRequirements;
  return { req, ...(await w.buyer().pay(req, w.payerEvm)) };
}

let w: World;
afterEach(async () => w?.close());

describe("402 challenge", () => {
  test("asks for HBAR in tinybars, with the facilitator's fee payer filled in from /supported and the caller's extra kept", async () => {
    w = await world();
    const pr = await challenge(shop(w));
    expect(pr.x402Version).toBe(2);
    expect(pr.accepts).toHaveLength(1);
    expect(pr.accepts[0]).toEqual({
      scheme: "exact", network: NETWORK, asset: HBAR, amount: "50000000", payTo: PAYEE, maxTimeoutSeconds: 60,
      extra: { jobId: 7, designer: "0xabc", feePayer: FEE_PAYER },
    });
    expect(w.mock.supportedCalls).toBe(1);
  });

  test("the same request gets identical requirements every time (extra stays deterministic)", async () => {
    w = await world();
    const s = shop(w);
    const a = (await post(s)).headers.get(HEADERS.required);
    const b = (await post(s)).headers.get(HEADERS.required);
    expect(decodePaymentRequiredHeader(a!).accepts).toEqual(decodePaymentRequiredHeader(b!).accepts);
    expect(w.mock.supportedCalls).toBe(1);
  });

  test("/supported is cached for supportedTtlSeconds, then read again", async () => {
    w = await world();
    w.clock.ms = Date.now();
    const s = shop(w, undefined, { supportedTtlSeconds: 60 });
    await challenge(s);
    w.clock.ms += 30_000;
    await challenge(s);
    expect(w.mock.supportedCalls).toBe(1);
    w.clock.ms += 31_000;
    await challenge(s);
    expect(w.mock.supportedCalls).toBe(2);
  });

  test("a precondition failure answers before money is asked for and before the facilitator is contacted", async () => {
    w = await world();
    const res = await post(shop(w, () => ({ status: 409, code: "JOB_NOT_FINALIZED" })));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "JOB_NOT_FINALIZED" });
    expect(res.headers.get(HEADERS.required)).toBeNull();
    expect(w.mock.supportedCalls).toBe(0);
  });

  test("an unreadable PAYMENT-SIGNATURE gets a fresh 402 INVALID_PAYMENT", async () => {
    w = await world();
    const s = shop(w);
    for (const bad of ["%%%", Buffer.from("not json").toString("base64"), encodePaymentSignatureHeader({ x402Version: 2 } as never), b64json({ x402Version: 2, accepted: {}, payload: { transaction: "AAAA" } })]) {
      const res = await post(s, bad);
      expect(res.status).toBe(402);
      expect(await res.json()).toEqual({ code: "INVALID_PAYMENT" });
    }
    expect(s.runs).toHaveLength(0);
  });

  test("a facilitator that cannot be reached is a 502, not a 402 with a guessed fee payer", async () => {
    w = await world();
    const res = await post(shop(w, undefined, { facilitator: new HTTPFacilitatorClient({ url: "http://127.0.0.1:1", timeoutMs: 2_000 }) }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ code: "FACILITATOR_UNAVAILABLE" });
  });

  test("requirements for another network or asset, or reserved extra keys, are a configuration error", async () => {
    w = await world();
    for (const bad of [requirement({ asset: "0.0.429274" }), requirement({ network: "hedera:mainnet" }), requirement({ extra: { feePayer: "0.0.666" } }), requirement({ extra: { paymentFlow: "upfront" } })]) {
      expect((await post(shop(w, () => bad))).status).toBe(500);
    }
  });

  test("the advertised payment window is checked ONCE at construction; a longer per-request value is clamped to it, never a 500", async () => {
    w = await world();
    expect(MAX_TIMEOUT_SECONDS).toBe(110);
    expect(() => shop(w, undefined, { maxTimeoutSeconds: MAX_TIMEOUT_SECONDS + 1 })).toThrow(/maxTimeoutSeconds/);
    expect(() => shop(w, undefined, { handlerBudgetSeconds: MAX_TIMEOUT_SECONDS })).toThrow(/handlerBudgetSeconds/);
    expect((await challenge(shop(w, () => requirement({ maxTimeoutSeconds: 120 })))).accepts[0]!.maxTimeoutSeconds).toBe(MAX_TIMEOUT_SECONDS);
    expect((await challenge(shop(w, () => requirement({ maxTimeoutSeconds: 60 }), { maxTimeoutSeconds: 50 }))).accepts[0]!.maxTimeoutSeconds).toBe(50);
    expect((await challenge(shop(w, () => requirement({ maxTimeoutSeconds: 60 })))).accepts[0]!.maxTimeoutSeconds).toBe(60);
  });
});

describe("402 -> sign -> paid retry -> settle (MOCK facilitator)", () => {
  test("the handler runs once, then the payment is settled and PAYMENT-RESPONSE carries the Hedera transaction id", async () => {
    w = await world();
    const s = shop(w);
    const { req, paymentRef } = await paid(w, s);
    expect(w.mock.settleCalls).toHaveLength(0); // signing moved nothing

    const res = await post(s, paymentRef);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, run: 1 });

    const txId = txIdOf(paymentRef);
    expect(decodePaymentResponseHeader(res.headers.get(HEADERS.response)!)).toMatchObject({ success: true, transaction: txId, network: NETWORK, payer: PAYER });
    expect(s.runs).toEqual([{ paymentRef: txId, requirements: req }]);
    expect(w.mock.verifyCalls).toHaveLength(1);
    expect(w.mock.settleCalls).toHaveLength(1);
    expect(w.mock.submitted).toEqual([txId]);
    expect(w.mock.accounts[PAYER]!.balance).toBe(START_BALANCE - 50_000_000n);
    expect(w.mock.accounts[PAYEE]!.balance).toBe(50_000_000n);
  });

  test("the same payment presented again for the same requirements replays the response: no second run, no second settle", async () => {
    w = await world();
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    const first = await post(s, paymentRef);
    const again = await post(s, paymentRef);
    expect(again.status).toBe(200);
    expect(await again.text()).toBe(await first.text());
    expect(again.headers.get(HEADERS.response)).toBe(first.headers.get(HEADERS.response));
    expect(s.runs).toHaveLength(1);
    expect(w.mock.settleCalls).toHaveLength(1);
  });

  test("a durable claim store replays the stored response and receipt after a restart (a new middleware on the same store)", async () => {
    w = await world();
    const claims = new MemoryX402Claims();
    const s1 = shop(w, undefined, { claims });
    const { paymentRef } = await paid(w, s1);
    const first = await post(s1, paymentRef);
    const s2 = shop(w, undefined, { claims });
    const again = await post(s2, paymentRef);
    expect(again.status).toBe(200);
    expect(await again.text()).toBe(await first.text());
    expect(again.headers.get(HEADERS.response)).toBe(first.headers.get(HEADERS.response));
    expect(s2.runs).toHaveLength(0);
  });
});

describe("the claim is the Hedera transaction id from the signed bytes, not client-controlled JSON", () => {
  test("re-encoded copies of a settled payment (extra field, padding dropped, key order changed) never run the handler or settle again", async () => {
    w = await world();
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    const first = await post(s, paymentRef);
    expect(first.status).toBe(200);
    const p = decodePaymentSignatureHeader(paymentRef) as PaymentPayload & { payload: { transaction: string } };
    const variants = [
      encodePaymentSignatureHeader({ ...p, payload: { ...p.payload, x: 1 } }),
      encodePaymentSignatureHeader({ ...p, payload: { transaction: p.payload.transaction.replace(/=+$/, "") } }),
      b64json({ payload: p.payload, accepted: Object.fromEntries(Object.entries(p.accepted).reverse()), resource: p.resource, x402Version: 2 }),
    ];
    for (const v of variants) {
      const res = await post(s, v);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(await first.clone().text());
    }
    expect(s.runs).toHaveLength(1);
    expect(w.mock.settleCalls).toHaveLength(1);
    expect(w.mock.verifyCalls).toHaveLength(1);
  });

  test("a settled payment with a different job in accepted.extra (same price, so Hedera's checks pass) gets PAYMENT_USED, never a run", async () => {
    w = await world();
    let job = 7;
    const s = shop(w, () => requirement({ extra: { jobId: job, designer: "0xabc" } }));
    const { paymentRef } = await paid(w, s);
    expect((await post(s, paymentRef)).status).toBe(200);
    job = 8;
    const p = decodePaymentSignatureHeader(paymentRef);
    const redirected = encodePaymentSignatureHeader({ ...p, accepted: { ...p.accepted, extra: { ...p.accepted.extra, jobId: 8 } } });
    const res = await post(s, redirected);
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "PAYMENT_USED" });
    expect(s.runs).toHaveLength(1);
    expect(w.mock.settleCalls).toHaveLength(1);
  });

  test("other signed bytes under the same transaction id (e.g. rebuilt from the public id) are refused, never replayed", async () => {
    w = await world();
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    expect((await post(s, paymentRef)).status).toBe(200);
    const original = Transaction.fromBytes(Buffer.from(txOf(paymentRef), "base64"));
    const forged = new TransferTransaction()
      .addHbarTransfer(AccountId.fromString(PAYER), Hbar.fromTinybars(-50_000_000))
      .addHbarTransfer(AccountId.fromString(PAYEE), Hbar.fromTinybars(50_000_000))
      .setTransactionId(original.transactionId!)
      .setNodeAccountIds([AccountId.fromString("0.0.3")])
      .freeze();
    await forged.sign(PrivateKey.generateECDSA());
    const p = decodePaymentSignatureHeader(paymentRef);
    const res = await post(s, encodePaymentSignatureHeader({ ...p, payload: { transaction: Buffer.from(forged.toBytes()).toString("base64") } }));
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "PAYMENT_USED" });
    expect(s.runs).toHaveLength(1);
  });
});

describe("the payload's own validity window (Hedera: validStart + transactionValidDuration)", () => {
  test("an expired payload is refused with 402 PAYMENT_EXPIRING before /verify and before the handler", async () => {
    w = await world();
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    w.clock.ms = Date.now() + 130_000;
    const res = await post(s, paymentRef);
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "PAYMENT_EXPIRING" });
    expect(decodePaymentRequiredHeader(res.headers.get(HEADERS.required)!).error).toBe("PAYMENT_EXPIRING");
    expect(w.mock.verifyCalls).toHaveLength(0);
    expect(s.runs).toHaveLength(0);
  });

  test("a payload that would expire within the handler budget is refused; with a smaller budget it is accepted", async () => {
    w = await world();
    const strict = shop(w); // default budget 30 s
    const { paymentRef } = await paid(w, strict);
    w.clock.ms = Date.now() + 100_000; // 12-17 s left (the SDK backdates validStart 3-8 s)
    expect(await (await post(strict, paymentRef)).json()).toEqual({ code: "PAYMENT_EXPIRING" });
    expect(strict.runs).toHaveLength(0);
    const lenient = shop(w, undefined, { handlerBudgetSeconds: 5 });
    expect((await post(lenient, paymentRef)).status).toBe(200);
    expect(lenient.runs).toHaveLength(1);
  });
});

describe("settle only after the handler succeeds", () => {
  test("a failing handler (>= 400) settles nothing, and the same payment then buys the resource", async () => {
    w = await world();
    const s = shop(w);
    const { paymentRef } = await paid(w, s);

    s.handler.status = 500;
    const failed = await post(s, paymentRef);
    expect(failed.status).toBe(500);
    expect(failed.headers.get(HEADERS.response)).toBeNull();
    expect(w.mock.settleCalls).toHaveLength(0);
    expect(w.mock.accounts[PAYER]!.balance).toBe(START_BALANCE);

    s.handler.status = 409;
    expect((await post(s, paymentRef)).status).toBe(409);
    expect(w.mock.settleCalls).toHaveLength(0);

    s.handler.status = 200;
    expect((await post(s, paymentRef)).status).toBe(200);
    expect(w.mock.settleCalls).toHaveLength(1);
    expect(s.runs).toHaveLength(3);
    expect(w.mock.accounts[PAYEE]!.balance).toBe(50_000_000n);
  });

  test("a handler that throws settles nothing and leaves the payment usable", async () => {
    w = await world();
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    s.handler.throws = true;
    expect((await post(s, paymentRef)).status).toBe(500);
    expect(w.mock.settleCalls).toHaveLength(0);
    s.handler.throws = false;
    expect((await post(s, paymentRef)).status).toBe(200);
    expect(w.mock.settleCalls).toHaveLength(1);
  });

  test("a settlement that definitely failed is not delivered (402 SETTLEMENT_FAILED) and burns the payload: it never runs the handler again", async () => {
    // The handler outlasts the transaction's validity: the (MOCK) network refuses it as expired and the (MOCK) mirror
    // never shows it, long enough after expiry to be sure.
    w = await world();
    const s = shop(w, undefined, { handlerBudgetSeconds: 5 });
    const { paymentRef } = await paid(w, s);
    s.handler.during = () => {
      w.clock.ms = Date.now() + 400_000;
    };
    const res = await post(s, paymentRef);
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "SETTLEMENT_FAILED", reason: "transaction_failed" });
    expect(res.headers.get(HEADERS.response)).toBeNull();
    expect(w.mock.submitted).toHaveLength(0);
    s.handler.during = undefined;
    const again = await post(s, paymentRef);
    expect(again.status).toBe(402);
    expect(await again.json()).toEqual({ code: "PAYMENT_FAILED", reason: "transaction_failed" });
    expect(s.runs).toHaveLength(1);
  });
});

describe("indeterminate settlement: the claim stays 'settling', the handler never runs twice", () => {
  test("facilitator times out after submitting, mirror not yet showing it: 502 SETTLEMENT_UNKNOWN; retries only retry settle; a DUPLICATE confirmed on the mirror is success", async () => {
    w = await world({}, 1_500);
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    const txId = txIdOf(paymentRef);
    w.mock.hangAfterSubmit = 1;
    w.mock.mirrorHidden = true;

    const first = await post(s, paymentRef);
    expect(first.status).toBe(502);
    expect(await first.json()).toEqual({ code: "SETTLEMENT_UNKNOWN" });
    expect(w.mock.submitted).toEqual([txId]); // it did go through
    expect(s.runs).toHaveLength(1);

    const stillHidden = await post(s, paymentRef); // settle again -> DUPLICATE -> mirror lag -> still unknown
    expect(stillHidden.status).toBe(502);
    expect(s.runs).toHaveLength(1);

    w.mock.mirrorHidden = false;
    const ok = await post(s, paymentRef);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, run: 1 }); // the response the one run produced
    expect(decodePaymentResponseHeader(ok.headers.get(HEADERS.response)!)).toMatchObject({ success: true, transaction: txId, network: NETWORK });
    expect(s.runs).toHaveLength(1);
    expect(w.mock.submitted).toEqual([txId]);
    expect(w.mock.accounts[PAYEE]!.balance).toBe(50_000_000n); // paid once

    const replay = await post(s, paymentRef);
    expect(replay.status).toBe(200);
    expect(s.runs).toHaveLength(1);
  });

  test("a timeout after submitting is success at once when the mirror already shows the transfer", async () => {
    w = await world({}, 1_500);
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    w.mock.hangAfterSubmit = 1;
    const res = await post(s, paymentRef);
    expect(res.status).toBe(200);
    expect(decodePaymentResponseHeader(res.headers.get(HEADERS.response)!).transaction).toBe(txIdOf(paymentRef));
    expect(s.runs).toHaveLength(1);
  });

  test("a facilitator that disappears between verify and settle: 502 SETTLEMENT_UNKNOWN, and re-presenting never re-runs the handler", async () => {
    w = await world();
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    s.handler.during = () => void w.served.close();
    const res = await post(s, paymentRef);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ code: "SETTLEMENT_UNKNOWN" });
    expect(res.headers.get(HEADERS.response)).toBeNull();
    s.handler.during = undefined;
    expect((await post(s, paymentRef)).status).toBe(502);
    expect(s.runs).toHaveLength(1);
  });

  test("a claim store that cannot save after a successful settlement still delivers, and never runs the handler again", async () => {
    w = await world();
    const inner = new MemoryX402Claims();
    const claims: X402Claims = {
      claim: (id) => inner.claim(id),
      release: (id) => inner.release(id),
      settling: (id, r) => inner.settling(id, r),
      paid: (id, r) => inner.paid(id, r),
      start: (id, r) => inner.start(id, r),
      abandon: (id) => inner.abandon(id),
      fail: (id, r) => inner.fail(id, r),
      complete: async () => {
        throw new Error("disk full");
      },
    };
    const s = shop(w, undefined, { claims });
    const { paymentRef } = await paid(w, s);
    const res = await post(s, paymentRef);
    expect(res.status).toBe(200);
    expect(res.headers.get(HEADERS.response)).toBeTruthy();
    const again = await post(s, paymentRef);
    expect(again.status).toBe(200);
    expect(s.runs).toHaveLength(1);
    expect(w.mock.submitted).toHaveLength(1);
  });
});

describe("refusals", () => {
  test("a payload signed for other requirements is refused with 'No matching payment requirements' and the handler never runs", async () => {
    w = await world();
    const s = shop(w);
    const other = requirement({ amount: "10000000", extra: { jobId: 8, designer: "0xabc", feePayer: FEE_PAYER } });
    const { paymentRef } = await w.buyer().pay(other, w.payerEvm);
    const res = await post(s, paymentRef);
    expect(res.status).toBe(402);
    expect(decodePaymentRequiredHeader(res.headers.get(HEADERS.required)!).error).toBe("No matching payment requirements");
    expect(s.runs).toHaveLength(0);
    expect(w.mock.verifyCalls).toHaveLength(0);
    expect(w.mock.settleCalls).toHaveLength(0);
  });

  test("non-deterministic extra (a nonce per request) is detected: the paid retry cannot match", async () => {
    w = await world();
    let n = 0;
    const s = shop(w, () => requirement({ extra: { jobId: 7, nonce: n++ } }));
    const { paymentRef } = await paid(w, s);
    const res = await post(s, paymentRef);
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "NO_MATCHING_REQUIREMENTS" });
    expect(decodePaymentRequiredHeader(res.headers.get(HEADERS.required)!).error).toBe("No matching payment requirements");
    expect(s.runs).toHaveLength(0);
    expect(w.mock.settleCalls).toHaveLength(0);
  });

  test("a bought payment is replayed against the requirements it was ISSUED for: the seller changing its price later does not orphan it", async () => {
    w = await world();
    let amount = "50000000";
    const s = shop(w, () => requirement({ amount }));
    const { paymentRef } = await paid(w, s);
    const first = await post(s, paymentRef);
    amount = "60000000";
    const res = await post(s, paymentRef);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(await first.text());
    expect(s.runs).toHaveLength(1);
    expect(w.mock.settleCalls).toHaveLength(1);
  });

  test("a transfer of less than the requirement (with the requirement echoed in `accepted`) is refused by the facilitator's verify", async () => {
    w = await world();
    const s = shop(w);
    const req = (await challenge(s)).accepts[0]!;
    const transaction = await createClientHederaSigner(PAYER, w.payerKey).createPartiallySignedTransferTransaction({ ...req, amount: "1" });
    const res = await post(s, encodePaymentSignatureHeader({ x402Version: 2, accepted: req, payload: { transaction } }));
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "invalid_exact_hedera_payload_amount_mismatch" });
    expect(s.runs).toHaveLength(0);
    expect(w.mock.settleCalls).toHaveLength(0);
  });

  test("a transfer signed with a key that is not the payer's is refused (also when the facilitator answers failures with HTTP 400)", async () => {
    w = await world({ failureStatus: 400 });
    const s = shop(w);
    const req = (await challenge(s)).accepts[0]!;
    const transaction = await createClientHederaSigner(PAYER, PrivateKey.generateECDSA()).createPartiallySignedTransferTransaction(req);
    const res = await post(s, encodePaymentSignatureHeader({ x402Version: 2, accepted: req, payload: { transaction } }));
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "invalid_exact_hedera_payload_signature_invalid" });
    expect(s.runs).toHaveLength(0);
  });

  test("fee_payer_not_managed_by_facilitator re-reads /supported once, so the fresh 402 names the facilitator's current fee payer", async () => {
    w = await world();
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    w.mock.feePayers.splice(0, 1, "0.0.9001");
    const res = await post(s, paymentRef);
    expect(res.status).toBe(402);
    const pr = decodePaymentRequiredHeader(res.headers.get(HEADERS.required)!);
    expect(pr.error).toBe("fee_payer_not_managed_by_facilitator");
    expect(pr.accepts[0]!.extra.feePayer).toBe("0.0.9001");
    expect(w.mock.supportedCalls).toBe(2);
    expect(s.runs).toHaveLength(0);
  });

  test("a payment still in flight is 409 PAYMENT_PENDING", async () => {
    w = await world();
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = new Hono<PaidEnv>();
    slow.post("/buy", requireX402Payment({ getRequirements: async () => requirement(), facilitator: w.facilitator, network: NETWORK, assetId: HBAR, confirmSettlement: w.check, txStatus: w.txStatus }), async (c) => {
      await gate;
      return c.json({ ok: true });
    });
    const first = slow.request("/buy", { method: "POST", headers: { [HEADERS.signature]: paymentRef } });
    await new Promise((r) => setTimeout(r, 300));
    const second = await slow.request("/buy", { method: "POST", headers: { [HEADERS.signature]: paymentRef } });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ code: "PAYMENT_PENDING" });
    release();
    expect((await first).status).toBe(200);
  });
});

test("the 402 body and headers use the same names as @fabswarm/core's requirePayment", async () => {
  w = await world();
  const res = await post(shop(w));
  expect(await res.json()).toEqual({ code: "PAYMENT_REQUIRED" });
  expect(decodeHeader<{ x402Version: number }>(res.headers.get(HEADERS.required)!).x402Version).toBe(2);
});

test("x402PaymentRefOf reads the paymentRef handlers see (the Hedera transaction id) from a PAYMENT-SIGNATURE value, or null", async () => {
  w = await world();
  const { paymentRef } = await w.buyer().pay(requirement({ extra: { jobId: 7, feePayer: FEE_PAYER } }), w.payerEvm);
  const txId = txIdOf(paymentRef);
  expect(x402PaymentRefOf(paymentRef)).toBe(txId);
  expect(txId.startsWith(`${FEE_PAYER}@`)).toBe(true); // the id names the fee payer's account, not the payer's
  expect(x402PaymentRefOf("%%%")).toBeNull();
  expect(x402PaymentRefOf(b64json({ paymentRef: "ledger-ref" }))).toBeNull();
});

// A payload built by hand with the SDK, to control the transaction's own window.
async function handMade(w: World, req: PaymentRequirements, o: { startMs?: number; duration?: number } = {}) {
  const ms = o.startMs ?? Date.now() - 5_000;
  const secs = Math.floor(ms / 1000);
  const nanos = String((ms % 1000) * 1_000_000).padStart(9, "0");
  const amount = Number(req.amount);
  const tx = new TransferTransaction()
    .addHbarTransfer(AccountId.fromString(PAYER), Hbar.fromTinybars(-amount))
    .addHbarTransfer(AccountId.fromString(PAYEE), Hbar.fromTinybars(amount))
    .setTransactionId(TransactionId.fromString(`${FEE_PAYER}@${secs}.${nanos}`))
    .setNodeAccountIds([AccountId.fromString("0.0.3")]);
  if (o.duration !== undefined) tx.setTransactionValidDuration(o.duration);
  tx.freeze();
  await tx.sign(w.payerKey);
  return encodePaymentSignatureHeader({ x402Version: 2, resource: { url: "" }, accepted: req as never, payload: { transaction: Buffer.from(tx.toBytes()).toString("base64") } });
}

describe("the transaction's window must be one Hedera would accept (validStart not in the future, duration <= 180 s)", () => {
  test("a hand-made payload with a normal window is accepted (the helper is sound)", async () => {
    w = await world();
    const s = shop(w);
    const req = (await challenge(s)).accepts[0] as PaymentRequirements;
    expect((await post(s, await handMade(w, req))).status).toBe(200);
  });

  test("a valid start 10 minutes in the future is refused with 402 PAYMENT_WINDOW: no /verify, no handler", async () => {
    w = await world();
    const s = shop(w);
    const req = (await challenge(s)).accepts[0] as PaymentRequirements;
    const res = await post(s, await handMade(w, req, { startMs: Date.now() + 600_000 }));
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "PAYMENT_WINDOW" });
    expect(s.runs).toHaveLength(0);
    expect(w.mock.verifyCalls).toHaveLength(0);
  });

  test("a valid duration of 1e6 s is refused with 402 PAYMENT_WINDOW", async () => {
    w = await world();
    const s = shop(w);
    const req = (await challenge(s)).accepts[0] as PaymentRequirements;
    const res = await post(s, await handMade(w, req, { duration: 1_000_000 }));
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "PAYMENT_WINDOW" });
    expect(s.runs).toHaveLength(0);
  });
});

describe("a paid payload is resolved BEFORE the gate (getRequirements runs only for fresh payloads)", () => {
  test("after SETTLEMENT_UNKNOWN, a gate that now answers 409 ALREADY_SCORED does not block the retry: settle is retried and the response delivered", async () => {
    w = await world({}, 1_500);
    let scored = false;
    const s = shop(w, () => (scored ? { status: 409, code: "ALREADY_SCORED" } : requirement()));
    s.handler.during = () => {
      scored = true;
    };
    const { paymentRef } = await paid(w, s);
    w.mock.hangAfterSubmit = 1;
    w.mock.mirrorHidden = true;
    expect((await post(s, paymentRef)).status).toBe(502);
    w.mock.mirrorHidden = false;
    const ok = await post(s, paymentRef);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, run: 1 });
    expect(s.runs).toHaveLength(1);
    expect((await post(s)).status).toBe(409); // a fresh request still meets the gate
  });

  test("a done payment is replayed even when the gate now refuses", async () => {
    w = await world();
    let scored = false;
    const s = shop(w, () => (scored ? { status: 409, code: "ALREADY_SCORED" } : requirement()));
    const { paymentRef } = await paid(w, s);
    const first = await post(s, paymentRef);
    scored = true;
    const again = await post(s, paymentRef);
    expect(again.status).toBe(200);
    expect(await again.text()).toBe(await first.text());
  });

  test("a /supported refresh that changes the fee payer does not orphan a settling payment", async () => {
    w = await world({}, 1_500);
    w.clock.ms = Date.now();
    const s = shop(w, undefined, { supportedTtlSeconds: 1 });
    const { paymentRef } = await paid(w, s);
    w.mock.hangAfterSubmit = 1;
    w.mock.mirrorHidden = true;
    expect((await post(s, paymentRef)).status).toBe(502);
    w.mock.feePayers.push("0.0.9001");
    vi.spyOn(Math, "random").mockReturnValue(0.99); // the MOCK facilitator now advertises 0.0.9001
    w.clock.ms += 2_000;
    w.mock.mirrorHidden = false;
    const ok = await post(s, paymentRef);
    expect(ok.status).toBe(200);
    expect(s.runs).toHaveLength(1);
    expect((await challenge(s)).accepts[0]!.extra.feePayer).toBe("0.0.9001");
    vi.restoreAllMocks();
  });
});

describe("a payload settled elsewhere (store miss) never buys a delivery", () => {
  test("a second middleware with its own store refuses an already-settled payload before the handler (network lookup): 402 PAYMENT_USED", async () => {
    w = await world();
    const a = shop(w);
    const { paymentRef } = await paid(w, a);
    expect((await post(a, paymentRef)).status).toBe(200);
    const b = shop(w); // same payTo and amount, separate in-memory store (or a restart within ~117 s)
    const res = await post(b, paymentRef);
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "PAYMENT_USED" });
    expect(b.runs).toHaveLength(0);
    expect(w.mock.settleCalls).toHaveLength(1);
  });

  test("within mirror lag the handler may run, but a DUPLICATE on the first settle is a refusal: nothing delivered, payload burned", async () => {
    w = await world();
    const a = shop(w);
    const { paymentRef } = await paid(w, a);
    expect((await post(a, paymentRef)).status).toBe(200);
    w.mock.mirrorHidden = true;
    const b = shop(w);
    const res = await post(b, paymentRef);
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ code: "PAYMENT_USED", reason: "already_settled" });
    expect(res.headers.get(HEADERS.response)).toBeNull();
    const again = await post(b, paymentRef);
    expect(await again.json()).toEqual({ code: "PAYMENT_USED" });
    expect(b.runs).toHaveLength(1);
  });

  test("when the network lookup cannot answer, a fresh payload is refused (fail closed): 502 TX_STATUS_UNKNOWN, no handler", async () => {
    w = await world();
    const s = shop(w, undefined, { txStatus: async () => "unknown" });
    const { paymentRef } = await paid(w, s);
    const res = await post(s, paymentRef);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ code: "TX_STATUS_UNKNOWN" });
    expect(s.runs).toHaveLength(0);
  });
});

test("if the durable 'running' record cannot be written, the answer is 500 and the handler does not run", async () => {
  w = await world();
  const inner = new MemoryX402Claims();
  let broken = true;
  const claims: X402Claims = {
    claim: (id) => inner.claim(id),
    release: (id) => inner.release(id),
    start: async (id, r) => {
      if (broken) throw new Error("disk full");
      return inner.start(id, r);
    },
    abandon: (id) => inner.abandon(id),
    settling: (id, r) => inner.settling(id, r),
    paid: (id, r) => inner.paid(id, r),
    complete: (id, r) => inner.complete(id, r),
    fail: (id, r) => inner.fail(id, r),
  };
  const s = shop(w, undefined, { claims });
  const { paymentRef } = await paid(w, s);
  expect((await post(s, paymentRef)).status).toBe(500);
  expect(s.runs).toHaveLength(0);
  broken = false;
  expect((await post(s, paymentRef)).status).toBe(200);
  expect(s.runs).toHaveLength(1);
});

test("a seller clock running fast (within clockSkewSeconds) does not burn a payment that landed but the mirror has not shown yet", async () => {
  w = await world({}, 1_500);
  let seller: number | null = null;
  const s = shop(w, undefined, { now: () => seller ?? Date.now() });
  const { paymentRef } = await paid(w, s);
  w.mock.hangAfterSubmit = 1;
  w.mock.mirrorHidden = true;
  seller = Date.now() + 70_000;
  expect((await post(s, paymentRef)).status).toBe(502);
  seller = Date.now() + 190_000; // 70 s fast, retried two minutes later: past expiry + mirror lag by its own clock
  expect((await post(s, paymentRef)).status).toBe(502); // still unknown, not burned
  w.mock.mirrorHidden = false;
  expect((await post(s, paymentRef)).status).toBe(200);
  expect(s.runs).toHaveLength(1);
});

describe("a future validStart gets only its own small allowance (maxFutureStartSeconds, default 10), not the clock-skew allowance", () => {
  const T = Math.floor(Date.now() / 1000) * 1000; // a fixed clock for the seller and the MOCK network
  for (const [ahead, allowed] of [
    [5_000, true],
    [10_000, true], // the boundary itself
    [11_000, false],
    [30_000, false],
    [60_000, false],
  ] as const) {
    test(`validStart ${ahead / 1000} s ahead: ${allowed ? "accepted, settled only once its start has passed" : "402 PAYMENT_WINDOW, no handler"}`, async () => {
      w = await world();
      w.clock.ms = T;
      const s = shop(w);
      const req = (await challenge(s)).accepts[0] as PaymentRequirements;
      const res = await post(s, await handMade(w, req, { startMs: T + ahead }));
      if (allowed) {
        expect(res.status).toBe(200);
        expect(s.runs).toHaveLength(1);
        expect(w.mock.submitted).toHaveLength(1); // the (strict) MOCK network accepted it: the seller waited for validStart
        expect(w.clock.ms).toBeGreaterThan(T + ahead);
      } else {
        expect(res.status).toBe(402);
        expect(await res.json()).toEqual({ code: "PAYMENT_WINDOW" });
        expect(s.runs).toHaveLength(0);
        expect(w.mock.verifyCalls).toHaveLength(0);
      }
    });
  }
});

describe("a retry of OUR OWN settling claim never burns on a re-verify failure: it asks the network first", () => {
  async function settlingThen(change: (w: World) => void) {
    w = await world({}, 1_500);
    const s = shop(w);
    const { paymentRef } = await paid(w, s);
    w.mock.hangAfterSubmit = 1;
    w.mock.mirrorHidden = true;
    expect((await post(s, paymentRef)).status).toBe(502); // submitted, answer lost, mirror lagging
    expect(w.mock.submitted).toHaveLength(1);
    change(w);
    const lagging = await post(s, paymentRef);
    expect(lagging.status).toBe(502); // NOT 402 SETTLEMENT_FAILED: the buyer is never told "not paid"
    expect(await lagging.json()).toEqual({ code: "SETTLEMENT_UNKNOWN" });
    w.mock.mirrorHidden = false;
    const ok = await post(s, paymentRef);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, run: 1 });
    expect(s.runs).toHaveLength(1);
    expect(w.mock.submitted).toHaveLength(1);
  }

  test("the payer's balance was debited (and spent) between the first settle and the retry: preflight fails, the mirror decides", async () => {
    await settlingThen((w) => {
      w.mock.accounts[PAYER]!.balance = 10n;
    });
  });

  test("the facilitator rotated the old fee payer out between the first settle and the retry: fee_payer_not_managed, the mirror decides", async () => {
    await settlingThen((w) => {
      w.mock.feePayers.splice(0, w.mock.feePayers.length, "0.0.9001");
    });
  });
});

describe("settleFirst: the payment is settled BEFORE the handler runs (a print must not start unpaid)", () => {
  const first = { settleFirst: true } as const;

  test("the handler runs after settlement, the receipt is on the answer, and a replay never runs it or charges again", async () => {
    w = await world();
    const s = shop(w, undefined, first);
    const { paymentRef } = await paid(w, s);
    const txId = txIdOf(paymentRef);
    let settledWhenItRan = -1;
    s.handler.during = () => void (settledWhenItRan = w.mock.submitted.length);
    const res = await post(s, paymentRef);
    expect(res.status).toBe(200);
    expect(settledWhenItRan).toBe(1); // already on the (MOCK) network when the handler started
    expect(decodePaymentResponseHeader(res.headers.get(HEADERS.response)!)).toMatchObject({ success: true, transaction: txId });
    expect(w.mock.accounts[PAYEE]!.balance).toBe(50_000_000n);
    const replay = await post(s, paymentRef);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ ok: true, run: 1 });
    expect(s.runs).toHaveLength(1);
    expect(w.mock.submitted).toEqual([txId]);
  });

  test("a settlement that definitely fails means the handler NEVER ran, and the payload is burned", async () => {
    w = await world();
    const inner = new MemoryX402Claims();
    // The balance disappears between the facilitator's verify and its settle (settling() is written in between).
    const claims: X402Claims = {
      claim: (id) => inner.claim(id), release: (id) => inner.release(id), start: (id, r) => inner.start(id, r), abandon: (id) => inner.abandon(id),
      paid: (id, r) => inner.paid(id, r), complete: (id, r) => inner.complete(id, r), fail: (id, r) => inner.fail(id, r),
      settling: async (id, r) => {
        w.mock.accounts[PAYER]!.balance = 0n;
        return inner.settling(id, r);
      },
    };
    const s = shop(w, undefined, { ...first, claims });
    const { paymentRef } = await paid(w, s);
    const res = await post(s, paymentRef);
    expect(res.status).toBe(402);
    expect((await res.json()) as { code: string }).toMatchObject({ code: "SETTLEMENT_FAILED" });
    expect(s.runs).toHaveLength(0); // nothing started unpaid
    expect(w.mock.submitted).toHaveLength(0);
    const again = await post(s, paymentRef);
    expect(again.status).toBe(402);
    expect(((await again.json()) as { code: string }).code).toBe("PAYMENT_FAILED");
    expect(s.runs).toHaveLength(0);
  });

  test("a handler that fails AFTER settlement answers with the receipt; the SAME payload runs it again, and is charged once", async () => {
    w = await world();
    const s = shop(w, undefined, first);
    const { paymentRef } = await paid(w, s);
    s.handler.status = 409;
    const refused = await post(s, paymentRef);
    expect(refused.status).toBe(409);
    expect(decodePaymentResponseHeader(refused.headers.get(HEADERS.response)!)).toMatchObject({ success: true }); // the buyer learns it was charged
    expect(w.mock.accounts[PAYEE]!.balance).toBe(50_000_000n);

    s.handler.status = 200;
    w.mock.mirrorHidden = true; // the retry must not depend on the mirror node's lag, nor ask the facilitator to settle again
    const retried = await post(s, paymentRef);
    expect(retried.status).toBe(200);
    expect(w.mock.settleCalls).toHaveLength(1);
    expect(s.runs).toHaveLength(2); // the handler ran again for the same payment reference
    expect(s.runs[1]!.paymentRef).toBe(s.runs[0]!.paymentRef);
    expect(w.mock.submitted).toHaveLength(1); // settled once
    expect(w.mock.accounts[PAYEE]!.balance).toBe(50_000_000n);

    const replay = await post(s, paymentRef);
    expect(replay.status).toBe(200);
    expect(s.runs).toHaveLength(2); // done: replayed, not run
  });

  test("a handler that throws after settlement is retried the same way", async () => {
    w = await world();
    const s = shop(w, undefined, first);
    const { paymentRef } = await paid(w, s);
    s.handler.throws = true;
    expect((await post(s, paymentRef)).status).toBe(500);
    s.handler.throws = false;
    expect((await post(s, paymentRef)).status).toBe(200);
    expect(w.mock.submitted).toHaveLength(1);
  });

  test("an indeterminate settlement (facilitator timed out after submitting): 502, the handler has not run; once the network shows it, the retry runs it once", async () => {
    w = await world({}, 1_500);
    const s = shop(w, undefined, first);
    const { paymentRef } = await paid(w, s);
    const txId = txIdOf(paymentRef);
    w.mock.hangAfterSubmit = 1;
    w.mock.mirrorHidden = true;
    const unknown = await post(s, paymentRef);
    expect(unknown.status).toBe(502);
    expect(await unknown.json()).toEqual({ code: "SETTLEMENT_UNKNOWN" });
    expect(s.runs).toHaveLength(0); // never started on an unconfirmed payment
    expect(w.mock.submitted).toEqual([txId]);

    w.mock.mirrorHidden = false;
    const ok = await post(s, paymentRef);
    expect(ok.status).toBe(200);
    expect(s.runs).toHaveLength(1);
    expect(w.mock.submitted).toEqual([txId]);
    expect(w.mock.accounts[PAYEE]!.balance).toBe(50_000_000n);
  });

  test("a payload that was never accepted cannot be redirected to another route's store: PAYMENT_USED once spent, even with another price", async () => {
    w = await world();
    const s = shop(w, undefined, first);
    const { paymentRef } = await paid(w, s);
    expect((await post(s, paymentRef)).status).toBe(200);
    const dearer = shop(w, () => requirement({ amount: "60000000" }), { ...first, claims: new MemoryX402Claims() });
    const res = await post(dearer, paymentRef);
    expect(res.status).toBe(402); // a different store never saw it, and the network already has it
    expect(dearer.runs).toHaveLength(0);
  });
});
