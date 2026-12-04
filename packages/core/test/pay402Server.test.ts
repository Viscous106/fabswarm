import { Hono, type Context } from "hono";
import { describe, expect, test } from "vitest";
import { decodeHeader, encodeHeader, HEADERS } from "../src/pay402.ts";
import type { PaymentRequired, PaymentRequirements } from "../src/payments.ts";
import type { PaymentVerifierPort } from "../src/ports.ts";
import { MemoryClaims, requirePayment, type PaidEnv } from "../src/server/index.ts";

const req: PaymentRequirements = {
  scheme: "exact", network: "local", asset: "HBAR", amount: "10000000",
  payTo: "0x00000000000000000000000000000000000000fe", maxTimeoutSeconds: 60, extra: { jobId: 1, designer: "0x00000000000000000000000000000000000000d1" },
};
const URL = "http://svc.test/verify";
type Handler = (c: Context<PaidEnv>) => Response | Promise<Response>;

function app(
  verify: PaymentVerifierPort["verify"],
  getReq: () => Promise<PaymentRequirements | { status: 409; code: string }> = async () => req,
  handler: Handler = (c) => c.json({ paidWith: c.get("payment").paymentRef }),
) {
  const calls: { ref: string; req: PaymentRequirements }[] = [];
  let runs = 0;
  const verifier: PaymentVerifierPort = { verify: async (ref, r) => (calls.push({ ref, req: r }), verify(ref, r)) };
  const a = new Hono<PaidEnv>();
  a.post("/verify", requirePayment({ getRequirements: getReq, verifier, claims: new MemoryClaims() }), async (c) => {
    runs++;
    return handler(c);
  });
  return { a, calls, runs: () => runs };
}

const ok: PaymentVerifierPort["verify"] = async () => ({ ok: true });
const signed = (paymentRef: string) => ({ [HEADERS.signature]: encodeHeader({ paymentRef }) });
const required = (res: Response) => decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!);
const paid = (ref: string) => ({ method: "POST", headers: signed(ref) });

describe("requirePayment", () => {
  test("without a payment it answers 402 with the requirements in PAYMENT-REQUIRED", async () => {
    const { a, calls } = app(ok);
    const res = await a.request(URL, { method: "POST" });
    expect(res.status).toBe(402);
    expect(required(res)).toEqual({ x402Version: 2, resource: { url: URL }, accepts: [req] });
    expect(calls).toHaveLength(0);
  });

  test("with a valid payment it runs the handler and returns PAYMENT-RESPONSE", async () => {
    const { a, calls } = app(ok);
    const res = await a.request(URL, paid("L-7"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ paidWith: "L-7" });
    expect(decodeHeader(res.headers.get(HEADERS.response)!)).toEqual({ success: true, transactionId: "L-7", network: "local" });
    expect(calls).toEqual([{ ref: "L-7", req }]);
  });

  test("a payment the verifier rejects gets a fresh 402 that says why", async () => {
    const { a } = app(async () => ({ ok: false, reason: "QUOTE_HASH" }));
    const res = await a.request(URL, paid("L-7"));
    expect(res.status).toBe(402);
    expect(required(res)).toMatchObject({ error: "QUOTE_HASH", accepts: [req] });
  });

  test("a malformed PAYMENT-SIGNATURE gets 402 INVALID_PAYMENT without asking the verifier", async () => {
    const { a, calls } = app(ok);
    for (const bad of ["%%%", encodeHeader({ paymentRef: 7 }), encodeHeader("L-7")]) {
      const res = await a.request(URL, { method: "POST", headers: { [HEADERS.signature]: bad } });
      expect(res.status).toBe(402);
      expect(required(res).error).toBe("INVALID_PAYMENT");
    }
    expect(calls).toHaveLength(0);
  });

  test("when the service can't quote, it returns that status and code instead of a 402", async () => {
    const { a, calls } = app(ok, async () => ({ status: 409, code: "JOB_NOT_FINALIZED" }));
    const res = await a.request(URL, paid("L-7"));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "JOB_NOT_FINALIZED" });
    expect(calls).toHaveLength(0);
  });

  test("one payment buys one run: the same reference replays the first response without running the handler again", async () => {
    const { a, calls, runs } = app(ok);
    const first = await a.request(URL, paid("L-7"));
    const again = await a.request(URL, paid("L-7"));
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(await first.json());
    expect(again.headers.get(HEADERS.response)).toBe(first.headers.get(HEADERS.response));
    expect(runs()).toBe(1);
    expect(calls).toHaveLength(1);
  });

  test("a consumed reference presented for a DIFFERENT request is never replayed: it gets a fresh 402", async () => {
    let who = "d1";
    const { a, runs } = app(ok, async () => ({ ...req, extra: { ...req.extra, designer: who } }), (c) => c.json({ for: who }));
    const first = await a.request(URL, paid("L-7"));
    expect(await first.json()).toEqual({ for: "d1" });
    who = "d2"; // same payment, different requirements
    const other = await a.request(URL, paid("L-7"));
    expect(other.status).toBe(402);
    expect(required(other).error).toBe("PAYMENT_USED");
    expect(other.headers.get(HEADERS.response)).toBeNull();
    expect(runs()).toBe(1);
  });

  test("a consumed reference for a different request is judged by the verifier first, so its reason is the one reported", async () => {
    let who = "d1";
    const { a } = app(async (ref, r) => (r.extra.designer === "d1" ? { ok: true } : { ok: false, reason: "QUOTE_HASH" }), async () => ({ ...req, extra: { ...req.extra, designer: who } }));
    await a.request(URL, paid("L-7"));
    who = "d2";
    expect(required(await a.request(URL, paid("L-7"))).error).toBe("QUOTE_HASH");
  });

  test("a failed handler sends no PAYMENT-RESPONSE and does not consume the payment, so the retry runs again", async () => {
    let attempt = 0;
    const { a, runs } = app(ok, undefined, (c) => (++attempt === 1 ? c.json({ code: "NOT_REVEALED" }, 409) : c.json({ done: true })));
    const failed = await a.request(URL, paid("L-7"));
    expect(failed.status).toBe(409);
    expect(failed.headers.get(HEADERS.response)).toBeNull();
    const retried = await a.request(URL, paid("L-7"));
    expect(retried.status).toBe(200);
    expect(await retried.json()).toEqual({ done: true });
    expect(retried.headers.get(HEADERS.response)).not.toBeNull();
    expect(runs()).toBe(2);
  });

  test("a payment the verifier rejected is not left claimed: a later valid attempt with the same reference works", async () => {
    let good = false;
    const { a, runs } = app(async () => (good ? { ok: true } : { ok: false, reason: "NO_TX" }));
    expect((await a.request(URL, paid("L-7"))).status).toBe(402);
    good = true;
    expect((await a.request(URL, paid("L-7"))).status).toBe(200);
    expect(runs()).toBe(1);
  });

  test("a reference that is still being processed is refused with 409 PAYMENT_PENDING", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { a, runs } = app(ok, undefined, async (c) => {
      await gate;
      return c.json({ done: true });
    });
    const inFlight = a.request(URL, paid("L-7"));
    await new Promise((r) => setTimeout(r, 20));
    const second = await a.request(URL, paid("L-7"));
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ code: "PAYMENT_PENDING" });
    release();
    expect((await inFlight).status).toBe(200);
    expect(runs()).toBe(1);
  });
});
