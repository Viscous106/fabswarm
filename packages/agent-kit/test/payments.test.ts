// Concurrency and recovery of the paying path (reviewer findings A and B): the MCP server runs tool calls in parallel,
// and the phase-1 ledger moves money BEFORE the seller agrees to deliver.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { doctor, getQuotes, payAndPrint, postJob } from "../src/client.ts";
import { commitLayout, requestVerification, revealLayout } from "../src/designer.ts";
import { cleanup, DRAFT, DURATIONS, FEE, FEE_RECIPIENT, KEY_CLIENT, MILL, MILL_PRICE, RATECARD, setup, type Harness } from "./harness.ts";

afterAll(cleanup);
const MILL_NAME = "mill.fabswarm.eth";
const isTransfer = (url: string) => url.endsWith("/ledger/transfer");
const isPaidPrint = (url: string, init?: RequestInit) => url.endsWith(":8791/print") && new Headers(init?.headers).has("payment-signature");
const newCard = JSON.stringify({ v: 1, base: 60_000_000, perCm2: 2_000_000, perHole: 100_000, perExtraLayer: 30_000_000 });
const entry = (s: Harness, key: string) => s.paid(s.client, key) as Record<string, unknown> | undefined;

describe("A. parallel payments (reserve, then pay)", () => {
  test("two parallel payAndPrint for one job make exactly ONE payment", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const r = await Promise.allSettled([payAndPrint(s.client, jobId, MILL_NAME), payAndPrint(s.client, jobId, MILL_NAME)]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(r.filter((x) => x.status === "rejected")).toHaveLength(1);
    expect(s.transfers()).toBe(1);
    expect(s.api.ledger.balance(MILL)).toBe(MILL_PRICE);
    expect((await s.board.getJob(jobId)).prints).toHaveLength(1);
  });

  test("the daily cap holds under parallel payments for different jobs: only the one that fits is paid", async () => {
    const s = await setup({ policy: { maxPerDay: 700_000_000 } }); // two 300M bounties, then room for ONE print (67.64M), not two
    const a = await s.finalizedJob();
    const b = await s.finalizedJob();
    const r = await Promise.allSettled([payAndPrint(s.client, a.jobId, MILL_NAME), payAndPrint(s.client, b.jobId, MILL_NAME)]);
    expect(r.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    const rejected = r.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect(String(rejected.reason.message)).toMatch(/ask the human/);
    expect(s.transfers()).toBe(1);
  });

  test("the reservation is on disk BEFORE the money is sent", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    let atTransfer: unknown;
    s.intercept = async (url, init, next) => {
      if (isTransfer(url)) atTransfer = entry(s, `print:${jobId}`);
      return next(url, init);
    };
    await payAndPrint(s.client, jobId, MILL_NAME);
    expect(atTransfer).toMatchObject({ status: "reserved", ref: null, amount: MILL_PRICE });
    expect(entry(s, `print:${jobId}`)).toMatchObject({ status: "paid", amount: MILL_PRICE });
  });

  test("a payment whose outcome is unknown (the request died) keeps the reservation: a restarted kit asks the human instead of paying", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.intercept = async (url, init, next) => {
      if (isTransfer(url)) {
        await next(url, init); // the transfer lands, the answer is lost
        throw new TypeError("fetch failed: connection reset");
      }
      return next(url, init);
    };
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/may have been made.*ask the human/is);
    expect(entry(s, `print:${jobId}`)).toMatchObject({ status: "reserved" });
    s.intercept = null;
    const restarted = s.ctx(KEY_CLIENT, { home: s.homeOf(s.client) });
    await expect(payAndPrint(restarted, jobId, MILL_NAME)).rejects.toThrow(/MAY have been paid.*ask the human/is);
    expect(s.transfers()).toBe(1);
  });

  test("a payment the ledger REFUSED provably moved no money: the reservation is released and the job can be paid later", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const spentBefore = Object.values(s.stateOf(s.client).spentByDay).at(-1);
    s.intercept = async (url, init, next) => (isTransfer(url) ? new Response(JSON.stringify({ code: "INSUFFICIENT_FUNDS" }), { status: 409 }) : next(url, init));
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/INSUFFICIENT_FUNDS/);
    expect(entry(s, `print:${jobId}`)).toBeUndefined();
    expect(Object.values(s.stateOf(s.client).spentByDay).at(-1)).toBe(spentBefore);
    s.intercept = null;
    expect((await payAndPrint(s.client, jobId, MILL_NAME)).amount).toBe(MILL_PRICE);
    expect(s.transfers()).toBe(1);
  });

  test("post_job under parallel calls: the daily cap lets only one of two bounties through", async () => {
    const s = await setup({ policy: { maxPerDay: 500_000_000 } });
    const r = await Promise.allSettled([postJob(s.client, DRAFT, 300_000_000, DURATIONS), postJob(s.client, DRAFT, 300_000_000, DURATIONS)]);
    expect(r.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await s.board.listJobs()).toHaveLength(1);
  });

  test("a bounty the board refused releases its reservation; one whose outcome is unknown keeps it", async () => {
    const s = await setup();
    s.intercept = async (url, init, next) => (url.endsWith("/jobs") && init?.method === "POST" ? new Response(JSON.stringify({ code: "INSUFFICIENT_FUNDS" }), { status: 409 }) : next(url, init));
    await expect(postJob(s.client, DRAFT, 300_000_000, DURATIONS)).rejects.toThrow(/INSUFFICIENT_FUNDS/);
    expect(s.stateOf(s.client).paidJobs).toEqual({});
    expect(s.stateOf(s.client).spentByDay).toEqual({ "1970-01-01": 0 });
    s.intercept = async (url, init, next) => {
      if (url.endsWith("/jobs") && init?.method === "POST") throw new TypeError("fetch failed");
      return next(url, init);
    };
    await expect(postJob(s.client, DRAFT, 300_000_000, DURATIONS)).rejects.toThrow(/may have been posted/i);
    expect(Object.values(s.stateOf(s.client).paidJobs)).toEqual([expect.objectContaining({ status: "reserved", amount: 300_000_000 })]);
  });
});

describe("B. paid but not delivered: resume with the SAME payment, never pay twice", () => {
  test("EXPORT_FAILED (502) after payment: the next payAndPrint retries the stored reference and the print starts, one payment in all", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.knobs.exportFails = true;
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/call .* again.*same payment|retry/is);
    const e = entry(s, `print:${jobId}`)!;
    expect(e).toMatchObject({ status: "pending-delivery", amount: MILL_PRICE });
    expect(e.ref).toMatch(/^L-/);
    expect(e.reqHash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(s.transfers()).toBe(1);

    s.knobs.exportFails = false;
    const r = await payAndPrint(s.client, jobId, MILL_NAME);
    expect(r.paymentRef).toBe(e.ref);
    expect(r.status).toBe("printing");
    expect(s.transfers()).toBe(1); // no second payment
    expect(entry(s, `print:${jobId}`)).toMatchObject({ status: "paid", ref: e.ref });
    expect((await s.board.getJob(jobId)).prints).toEqual([{ type: "PrintStarted", manufacturer: MILL, ref: e.ref }]);
  });

  test("a network error on the paid retry is resumable too (the seller never saw the reference)", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.intercept = async (url, init, next) => {
      if (isPaidPrint(url, init)) throw new TypeError("fetch failed: ETIMEDOUT");
      return next(url, init);
    };
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/ETIMEDOUT/);
    expect(entry(s, `print:${jobId}`)).toMatchObject({ status: "pending-delivery" });
    s.intercept = null;
    const r = await payAndPrint(s.client, jobId, MILL_NAME);
    expect(r.status).toBe("printing");
    expect(s.transfers()).toBe(1);
  });

  test("409 PAYMENT_PENDING is retryable", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    let once = true;
    s.intercept = async (url, init, next) => {
      if (once && isPaidPrint(url, init)) {
        once = false;
        return new Response(JSON.stringify({ code: "PAYMENT_PENDING" }), { status: 409 });
      }
      return next(url, init);
    };
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/PAYMENT_PENDING/);
    expect(entry(s, `print:${jobId}`)).toMatchObject({ status: "pending-delivery" });
    expect((await payAndPrint(s.client, jobId, MILL_NAME)).status).toBe("printing");
    expect(s.transfers()).toBe(1);
  });

  test("the quote changed while the delivery was pending: no second payment, the old reference is not even presented, and the message says the earlier payment is lost", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    let presented = 0;
    s.intercept = async (url, init, next) => {
      if (isPaidPrint(url, init)) {
        presented++;
        throw new TypeError("fetch failed: ETIMEDOUT");
      }
      return next(url, init);
    };
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/ETIMEDOUT/);
    const ref = entry(s, `print:${jobId}`)!.ref as string;
    s.intercept = async (url, init, next) => {
      if (isPaidPrint(url, init)) presented++;
      return next(url, init);
    };
    s.api.registry.setText(MILL_NAME, RATECARD, newCard);
    const err = await payAndPrint(s.client, jobId, MILL_NAME).then(() => null, (e: Error) => e);
    expect(err?.message).toMatch(/lost/i);
    expect(err?.message).toContain(ref);
    expect(err?.message).toMatch(/Do NOT pay again/);
    expect(err?.message).toMatch(/ask the human/);
    expect(presented).toBe(1); // only the original attempt: the kit never sent the reference against a changed quote
    expect(s.transfers()).toBe(1);
    expect((await s.board.getJob(jobId)).state).toBe("Finalized");
  });

  test("the seller rejecting the stored reference as a changed quote (402 QUOTE_HASH) marks it lost: no more attempts, no new payment", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.knobs.exportFails = true;
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow();
    const ref = entry(s, `print:${jobId}`)!.ref as string;
    s.knobs.exportFails = false;
    s.api.registry.setText(MILL_NAME, RATECARD, newCard); // the seller started with our reference, then its card changed
    const err = await payAndPrint(s.client, jobId, MILL_NAME).then(() => null, (e: Error) => e);
    expect(err?.message).toMatch(/lost/i);
    expect(err?.message).toContain(ref);
    expect(entry(s, `print:${jobId}`)).toMatchObject({ status: "lost" });
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/lost.*ask the human|ask the human.*lost/is);
    expect(s.transfers()).toBe(1);
  });

  test("a delivery refused for good (not a retryable outcome) is lost at once, with the reference", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.intercept = async (url, init, next) => (isPaidPrint(url, init) ? new Response(JSON.stringify({ code: "NOT_CONFIGURED" }), { status: 409 }) : next(url, init));
    const err = await payAndPrint(s.client, jobId, MILL_NAME).then(() => null, (e: Error) => e);
    expect(err?.message).toMatch(/lost/i);
    expect(err?.message).toMatch(/L-\d+/);
    expect(entry(s, `print:${jobId}`)).toMatchObject({ status: "lost", note: expect.stringContaining("NOT_CONFIGURED") });
    s.intercept = null;
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/ask the human/);
    expect(s.transfers()).toBe(1);
  });

  test("an IDENTICAL quote that no longer verifies (the registry moved on) is not resumed: nothing is presented, nothing is paid", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    let captured: Response | undefined;
    let paidRetries = 0;
    s.intercept = async (url, init, next) => {
      if (isPaidPrint(url, init)) {
        paidRetries++;
        throw new TypeError("fetch failed: ETIMEDOUT");
      }
      const res = await next(url, init);
      if (url.endsWith(":8791/print")) captured ??= res.clone();
      return res;
    };
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/ETIMEDOUT/);
    s.api.registry.setText(MILL_NAME, RATECARD, (await s.registry.getText(MILL_NAME, RATECARD))!); // same card, new block: the old quote is stale
    s.intercept = async (url, init, next) => {
      if (isPaidPrint(url, init)) paidRetries++;
      return url.endsWith(":8791/print") && !isPaidPrint(url, init) ? captured!.clone() : next(url, init);
    };
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/no longer verified.*CARD_STALE/s);
    expect(paidRetries).toBe(1);
    expect(s.transfers()).toBe(1);
  });

  test("an unverified quote is never resumed or paid even when a delivery is pending", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.intercept = async (url, init, next) => {
      if (isPaidPrint(url, init)) throw new TypeError("fetch failed: ETIMEDOUT");
      return next(url, init);
    };
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow();
    s.intercept = null;
    s.api.registry.setText(MILL_NAME, "eth.fabswarm.hedera-account", "0x00000000000000000000000000000000000000bb"); // payee in the registry moved: the old quote is no longer verified
    // (the mill reads the same record, so its new quote differs; either way nothing may be paid or resumed with the old quote)
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/Do NOT pay again/);
    expect(s.transfers()).toBe(1);
  });

  test("request_verification resumes too: the pipeline failed after the fee was paid, the retry uses the same payment", async () => {
    const s = await setup();
    const id = (await postJob(s.client, DRAFT, 300_000_000, DURATIONS)).jobId;
    const path = s.writeTmp("a.kicad_pcb", "(kicad_pcb x)");
    await commitLayout(s.designer, id, path);
    s.api.clock.t = 1090;
    await revealLayout(s.designer, id);
    s.knobs.verifyFails = true;
    await expect(requestVerification(s.designer, id)).rejects.toThrow(/PIPELINE_FAILED/);
    const stored = (s.paid(s.designer, `verify:${id}`) as Record<string, unknown>)!;
    expect(stored).toMatchObject({ status: "pending-delivery", amount: FEE });
    expect(s.transfers()).toBe(1);
    s.knobs.verifyFails = false;
    const r = await requestVerification(s.designer, id);
    expect(r.report.pass).toBe(true);
    expect(s.transfers()).toBe(1);
    expect(s.api.ledger.balance(FEE_RECIPIENT)).toBe(FEE);
    expect((s.paid(s.designer, `verify:${id}`) as Record<string, unknown>)).toMatchObject({ status: "paid", ref: stored.ref });
  });

  test("doctor lists payments that need the human (reserved, pending delivery, lost)", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    expect((await doctor(s.client)).checks.find((c) => c.name === "payments")).toMatchObject({ ok: true });
    s.knobs.exportFails = true;
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow();
    const p = (await doctor(s.client)).checks.find((c) => c.name === "payments")!;
    expect(p.ok).toBe(false);
    expect(p.detail).toContain(`print:${jobId}`);
    expect(p.fix).toMatch(/ask the human|human/i);
  });

  test("get_quotes is unaffected by a pending delivery (it only reads)", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.knobs.exportFails = true;
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow();
    const q = await getQuotes(s.client, jobId);
    expect(q).toHaveLength(2);
  });

  test("the state file shows the pending payment to the human", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.knobs.exportFails = true;
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow();
    const raw = readFileSync(join(s.homeOf(s.client), "state.json"), "utf8");
    expect(raw).toContain("pending-delivery");
    expect(raw).toContain("reqHash");
  });
});
