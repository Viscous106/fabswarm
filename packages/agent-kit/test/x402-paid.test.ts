// The kit's buyer flow with a SIGNING port (x402): the paymentRef is a bearer payload that goes into PAYMENT-SIGNATURE as it
// is and never into an error or a state field that is shown; a 402 after signing means "not paid"; the same payload is
// resent after an unknown settlement; a rotating fee payer does not turn a quote into a lost payment.
import { afterAll, describe, expect, test, vi } from "vitest";
import { encodeHeader, HEADERS, type Hex, type PaymentRequirements, type PaymentsPort } from "@fabswarm/core";
import { privateKeyToAccount } from "viem/accounts";
import { DEFAULT_POLICY, openBudget } from "../src/budget.ts";
import type { KitCtx } from "../src/ctx.ts";
import { quotedFrom } from "../src/client.ts";
import { purchase, type PurchaseOptions } from "../src/paid.ts";
import { cleanup, tmpDir } from "./harness.ts";

afterAll(cleanup);

const BEARER = `BEARER-PAYLOAD-${"x".repeat(60)}`;
const SHOWN = "0.0.9185802@1700000000.000000001";
const PAYEE = "0.0.11702097";
const FP: Hex = `0x${"ab".repeat(32)}`;
const req = (feePayer = "0.0.9185802"): PaymentRequirements => ({
  scheme: "exact", network: "hedera:testnet", asset: "0.0.0", amount: "30000000", payTo: PAYEE, maxTimeoutSeconds: 110,
  extra: { jobId: 1, designer: "0x00000000000000000000000000000000000000d1", feePayer },
});

function rig(answers: (() => Response)[], quoteReq: () => PaymentRequirements = () => req()) {
  const pay = vi.fn(async (_r: PaymentRequirements, _p: string, _e?: { payTo?: string }) => ({ paymentRef: BEARER }));
  const payments: PaymentsPort = { pay, signatureHeader: (r) => r, display: () => SHOWN };
  const sent: string[] = [];
  const fetchFn = (async (_url: string, init?: RequestInit) => {
    sent.push(new Headers(init?.headers).get(HEADERS.signature) ?? "");
    const next = answers.shift();
    if (!next) throw new Error("unscripted request");
    return next();
  }) as unknown as typeof fetch;
  const budget = openBudget(tmpDir(), DEFAULT_POLICY, () => 1_700_000_000);
  const ctx = {
    apiUrl: "http://api.test", account: privateKeyToAccount(`0x${"22".repeat(32)}`), budget, network: "hedera:testnet", asset: "0.0.0", fetch: fetchFn,
    ports: { payments, board: {}, files: {}, registry: {} },
  } as unknown as KitCtx;
  const opts: PurchaseOptions = {
    who: "verifier.fabswarm.eth", url: "http://verifier.test/verify", body: { jobId: 1 }, jobId: 1, fp: FP, kind: "verify",
    quote: async () => ({ req: quoteReq(), problems: [], payee: PAYEE }),
  };
  return { ctx, opts, pay, sent, budget };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("x402 buyer flow (a signing port)", () => {
  test("pays only the payee the caller verified, sends the payload as PAYMENT-SIGNATURE, reads the settlement receipt", async () => {
    const r = rig([json(200, { ok: true }, { [HEADERS.response]: encodeHeader({ success: true, transaction: "0.0.9185802@1700000099.000000002", network: "hedera:testnet" }) })]);
    const paid = await purchase(r.ctx, r.opts);
    expect(r.pay.mock.calls[0]![2]).toEqual({ payTo: PAYEE });
    expect(r.sent).toEqual([BEARER]); // the port's header form, not { paymentRef } wrapped
    expect(paid).toMatchObject({ paymentRef: SHOWN, transactionId: "0.0.9185802@1700000099.000000002", resumed: false });
    expect(r.budget.lookup("verify", 1, FP)?.entry).toMatchObject({ status: "paid", ref: SHOWN });
  });

  test("the bearer payload is stored apart from the shown ref and never appears in an error or in a refusal message", async () => {
    const r = rig([json(502, { code: "SETTLEMENT_UNKNOWN" })]);
    const err = (await purchase(r.ctx, r.opts).catch((e: unknown) => e)) as Error;
    expect(String(err.message)).toContain(SHOWN);
    expect(String(err.message)).not.toContain(BEARER);
    const held = r.budget.lookup("verify", 1, FP)!.entry;
    expect(held).toMatchObject({ status: "pending-delivery", ref: SHOWN, sig: BEARER });
    // a second purchase attempt with a quote the budget refuses explains itself without the payload
    const second = await Promise.resolve().then(() => r.budget.authorize(30_000_000, 1, "verify", FP)).catch((e) => e as Error);
    expect(String(second instanceof Error ? second.message : second)).not.toContain(BEARER);
  });

  test("a 502 SETTLEMENT_UNKNOWN is resumed with the SAME payload: nothing is signed or paid again", async () => {
    const r = rig([json(502, { code: "SETTLEMENT_UNKNOWN" }), json(200, { ok: true })]);
    await expect(purchase(r.ctx, r.opts)).rejects.toThrow(/retry delivery/);
    const paid = await purchase(r.ctx, r.opts);
    expect(paid.resumed).toBe(true);
    expect(r.pay).toHaveBeenCalledTimes(1);
    expect(r.sent).toEqual([BEARER, BEARER]);
  });

  test("a resume survives a facilitator that rotated its fee payer between two 402s", async () => {
    let n = 0;
    const r = rig([json(502, { code: "SETTLEMENT_UNKNOWN" }), json(200, { ok: true })], () => req(n++ === 0 ? "0.0.9185802" : "0.0.7777777"));
    await expect(purchase(r.ctx, r.opts)).rejects.toThrow(/retry delivery/);
    const paid = await purchase(r.ctx, r.opts);
    expect(paid.resumed).toBe(true);
  });

  test("a resume is still refused when the price changed", async () => {
    let n = 0;
    const r = rig([json(502, { code: "SETTLEMENT_UNKNOWN" })], () => ({ ...req(), amount: n++ === 0 ? "30000000" : "31000000" }));
    await expect(purchase(r.ctx, r.opts)).rejects.toThrow(/retry delivery/);
    await expect(purchase(r.ctx, r.opts)).rejects.toThrow(/quote changed after it was paid/);
  });

  test.each(["SETTLEMENT_FAILED", "PAYMENT_EXPIRING", "PAYMENT_WINDOW", "PAYMENT_FAILED", "INVALID_PAYMENT"])(
    "a 402 %s means NOT paid: the reservation and the day's spending are given back",
    async (code) => {
      const r = rig([json(402, { code })]);
      await expect(purchase(r.ctx, r.opts)).rejects.toThrow(/Nothing was paid/);
      expect(r.budget.lookup("verify", 1, FP)).toBeUndefined();
      expect(r.budget.status().spentToday).toBe(0);
    },
  );

  test("a 402 PAYMENT_USED means that payload is already spent: lost, the human decides", async () => {
    const r = rig([json(402, { code: "PAYMENT_USED" })]);
    await expect(purchase(r.ctx, r.opts)).rejects.toThrow(/LOST/);
    expect(r.budget.lookup("verify", 1, FP)!.entry.status).toBe("lost");
  });
});

describe("the print quote hands the registry-verified payee to the payment", () => {
  test("quotedFrom carries the payee (without it a signing port refuses: PAY_TO, expected payee none)", () => {
    const fresh = { req: req() as never, verdict: { ok: true, expected: 69638, reasons: [], issues: [] } as never, payee: PAYEE };
    expect(quotedFrom(fresh)).toMatchObject({ payee: PAYEE, problems: [] });
    expect(quotedFrom({ ...fresh, verdict: { ok: false, expected: 1, reasons: ["AMOUNT"], issues: [] } as never }).problems).toEqual(["AMOUNT"]);
  });

  test("end to end through purchase: the port is asked to pay exactly that payee", async () => {
    const r = rig([json(200, { ok: true })]);
    const fresh = { req: req() as never, verdict: { ok: true, expected: 1, reasons: [], issues: [] } as never, payee: PAYEE };
    await purchase(r.ctx, { ...r.opts, quote: async () => quotedFrom(fresh) });
    expect(r.pay.mock.calls[0]![2]).toEqual({ payTo: PAYEE });
  });
});
