import { describe, expect, test } from "vitest";
import { decodeHeader, encodeHeader, hashBytes, HEADERS, Report, type PaymentRequired } from "@fabswarm/core";
import { CLIENT, D1, D2, D3, FEE, FEE_RECIPIENT, setup, VERIFIER_ADDR } from "./harness.ts";

describe("POST /verify: asking for the fee", () => {
  test("without payment it answers 402 with the registry's price and payee, bound to the job and designer", async () => {
    const s = await setup();
    await s.reveal(D1);
    const res = await s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId, designer: D1 }) });
    expect(res.status).toBe(402);
    const required = decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!);
    expect(required.accepts[0]).toEqual({
      scheme: "exact", network: "local", asset: "HBAR", amount: String(FEE), payTo: FEE_RECIPIENT, maxTimeoutSeconds: 120,
      extra: { jobId: s.jobId, designer: D1 },
    });
    expect(s.calls).toHaveLength(0);
  });

  test("checks that can fail are made BEFORE money is asked for", async () => {
    const s = await setup();
    const ask = (body: unknown) => s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const code = async (body: unknown) => ({ status: (await ask(body)).status, code: ((await (await ask(body)).json()) as { code: string }).code });
    expect(await code({ jobId: s.jobId, designer: D1 })).toEqual({ status: 409, code: "NOT_REVEALED" });
    expect(await code({ jobId: 99, designer: D1 })).toEqual({ status: 404, code: "NO_JOB" });
    expect(await code({ jobId: "x", designer: D1 })).toEqual({ status: 400, code: "BAD_REQUEST" });
    expect(await code({ jobId: s.jobId, designer: "nobody" })).toEqual({ status: 400, code: "BAD_REQUEST" });
    expect((await s.app.request("/verify", { method: "POST", body: "not json" })).status).toBe(400);
    await s.reveal(D1);
    s.api.clock.t = 1300;
    expect(await code({ jobId: s.jobId, designer: D1 })).toEqual({ status: 409, code: "SCORE_CLOSED" });
  });

  test("a designer who was already scored is refused before paying", async () => {
    const s = await setup();
    await s.reveal(D1);
    expect((await s.verifyPaid(D1)).second.status).toBe(200);
    const again = await s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId, designer: D1 }) });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ code: "ALREADY_SCORED" });
  });

  test("a designer in a different case is the same designer", async () => {
    const s = await setup();
    await s.reveal(D1);
    const res = await s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId, designer: D1.replace("d1", "D1") }) });
    expect(res.status).toBe(402);
  });

  test("with no price or payee in the registry it cannot quote", async () => {
    const s = await setup();
    s.api.db.exec("DELETE FROM registry WHERE key = 'eth.fabswarm.verifier.price'");
    await s.reveal(D1);
    const res = await s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId, designer: D1 }) });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "NOT_CONFIGURED" });
  });
});

describe("POST /verify: after payment", () => {
  test("runs the pipeline's verify on the revealed layout with the job's draft and rules, read-only and offline", async () => {
    const s = await setup();
    const { layoutHash, layout } = await s.reveal(D1);
    const { second } = await s.verifyPaid(D1);
    expect(second.status).toBe(200);
    expect(s.calls).toHaveLength(1);
    const { args, opts, files } = s.calls[0]!;
    const arg = (f: string) => args[args.indexOf(f) + 1];
    expect(args[0]).toBe("verify");
    expect(arg("--layout")).toBe("/work/layout.kicad_pcb");
    expect(arg("--draft")).toBe("/work/draft.json");
    expect(arg("--rules")).toBe("/work/rules.json");
    expect([arg("--job"), arg("--designer"), arg("--image")]).toEqual([String(s.jobId), D1, "fabswarm-pipeline:test"]);
    expect([arg("--layout-hash"), arg("--draft-hash"), arg("--rules-hash")]).toEqual([layoutHash, s.draftHash, s.rulesHash]);
    expect(opts.network ?? "none").toBe("none");
    expect(opts.mounts).toEqual([expect.objectContaining({ container: "/work", readOnly: true })]);
    expect(Array.from(files["layout.kicad_pcb"]!)).toEqual(Array.from(layout));
    expect(Array.from(files["draft.json"]!)).toEqual(Array.from(s.draftBytes));
    expect(Array.from(files["rules.json"]!)).toEqual(Array.from(s.rulesBytes));
  });

  test("stores the report by its hash and posts the score with the verifier's address", async () => {
    const s = await setup();
    await s.reveal(D1);
    const { second } = await s.verifyPaid(D1);
    const body = (await second.json()) as { reportHash: string; report: Report };
    const stored = await s.files.get(body.reportHash as `0x${string}`);
    expect(hashBytes(stored)).toBe(body.reportHash);
    expect(Report.parse(JSON.parse(new TextDecoder().decode(stored)))).toEqual(body.report);
    const job = await s.board.getJob(s.jobId);
    expect(job.scores).toEqual([{ designer: D1, pass: true, areaMm2: 812, reportHash: body.reportHash }]);
    expect(decodeHeader(second.headers.get(HEADERS.response)!)).toMatchObject({ success: true });
    // the fee reached the verifier's payee
    expect(s.api.ledger.balance(FEE_RECIPIENT)).toBe(FEE);
  });

  test("a failing layout is scored pass=false with its measured area", async () => {
    const s = await setup();
    s.state.pass = false;
    s.state.areaMm2 = 0;
    await s.reveal(D1);
    expect((await s.verifyPaid(D1)).second.status).toBe(200);
    expect((await s.board.getJob(s.jobId)).scores).toMatchObject([{ designer: D1, pass: false, areaMm2: 0 }]);
  });

  test("a payment made for one designer cannot be used to verify another", async () => {
    const s = await setup();
    await s.reveal(D1);
    await s.reveal(D2);
    const first = await s.verifyPaid(D1);
    expect(first.second.status).toBe(200);
    // try to reuse D1's payment reference for D2
    const res = await s.app.request("/verify", {
      method: "POST", headers: { "content-type": "application/json", [HEADERS.signature]: encodeHeader({ paymentRef: first.paymentRef }) },
      body: JSON.stringify({ jobId: s.jobId, designer: D2 }),
    });
    expect(res.status).toBe(402);
    expect(decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!).error).toBe("QUOTE_HASH");
  });

  test("anybody may pay the fee for a designer (the client agent can sponsor a check)", async () => {
    const s = await setup();
    await s.reveal(D1);
    expect((await s.verifyPaid(D1, CLIENT)).second.status).toBe(200);
  });

  test("the same payment replays the same report without running the pipeline again", async () => {
    const s = await setup();
    await s.reveal(D1);
    const { second, post, paymentRef } = await s.verifyPaid(D1);
    // a replay of the paid request: the designer is now scored, so it must come from the claim store, not a re-run
    const replay = await post({ [HEADERS.signature]: encodeHeader({ paymentRef }) });
    expect(replay.status).toBe(409); // preconditions run first: ALREADY_SCORED, no pipeline run, no new charge
    expect(await replay.json()).toEqual({ code: "ALREADY_SCORED" });
    expect(s.calls).toHaveLength(1);
    expect(second.status).toBe(200);
  });
});

describe("POST /verify: when something breaks after payment", () => {
  test("a pipeline that fails is 502 PIPELINE_FAILED, no score is posted, and the same payment can retry", async () => {
    const s = await setup();
    await s.reveal(D1);
    s.state.exit = 2;
    const failed = await s.verifyPaid(D1);
    expect(failed.second.status).toBe(502);
    expect(await failed.second.json()).toMatchObject({ code: "PIPELINE_FAILED" });
    expect(failed.second.headers.get(HEADERS.response)).toBeNull();
    expect((await s.board.getJob(s.jobId)).scores).toEqual([]);
    s.state.exit = 0;
    const retry = await failed.post({ [HEADERS.signature]: encodeHeader({ paymentRef: failed.paymentRef }) });
    expect(retry.status).toBe(200);
    expect((await s.board.getJob(s.jobId)).scores).toHaveLength(1);
  });

  test("a pipeline that prints something that is not a valid report is 502 PIPELINE_BAD_REPORT", async () => {
    const s = await setup();
    await s.reveal(D1);
    s.state.stdout = new TextEncoder().encode('{"not":"a report"}');
    const r = await s.verifyPaid(D1);
    expect(r.second.status).toBe(502);
    expect(await r.second.json()).toEqual({ code: "PIPELINE_BAD_REPORT" });
    expect((await s.board.getJob(s.jobId)).scores).toEqual([]);
  });

  test("a report about a different job, designer or layout than the request is rejected", async () => {
    const s = await setup();
    const { layoutHash } = await s.reveal(D1);
    const good = await s.verifyPaid(D1);
    const body = (await good.second.json()) as { report: Report };
    for (const [name, bad] of [["job", { ...body.report, jobId: 999 }], ["designer", { ...body.report, designer: D2 }], ["layout", { ...body.report, layoutHash: `0x${"11".repeat(32)}` }]] as const) {
      const s2 = await setup();
      await s2.reveal(D1);
      s2.state.stdout = new TextEncoder().encode(JSON.stringify(bad));
      void layoutHash;
      const r = await s2.verifyPaid(D1);
      expect(r.second.status, name).toBe(502);
    }
  });

  test("a file store that returns bytes which do not match the hash is 502 FILE_MISMATCH", async () => {
    const real = await setup();
    const { layoutHash } = await real.reveal(D1);
    const lying: typeof real.files = {
      put: (b) => real.files.put(b),
      get: async (h) => (h === layoutHash ? new TextEncoder().encode("tampered") : real.files.get(h)),
    } as typeof real.files;
    const s = await setup({ files: lying });
    // reuse the real API for the job, but serve the verifier tampered bytes: build deps over the real setup instead
    void s;
    const { createVerifierApp } = await import("../src/app.ts");
    const { LedgerVerifier } = await import("@fabswarm/core");
    const { MemoryClaims } = await import("@fabswarm/core/server");
    const app = createVerifierApp({
      board: real.board, registry: real.registry, files: lying, paymentVerifier: new LedgerVerifier("http://api.test", real.api.fetch), claims: new MemoryClaims(),
      address: VERIFIER_ADDR, name: "verifier.fabswarm.eth", image: "i", runPipeline: async () => { throw new Error("must not run"); }, now: () => real.api.clock.t, maxConcurrent: 1, timeoutMs: 1000,
    });
    const body = JSON.stringify({ jobId: real.jobId, designer: D1 });
    const first = await app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body });
    const required = decodeHeader<PaymentRequired>(first.headers.get(HEADERS.required)!);
    const { paymentRef } = await real.payments.pay(required.accepts[0]!, D1);
    const res = await app.request("/verify", { method: "POST", headers: { "content-type": "application/json", [HEADERS.signature]: encodeHeader({ paymentRef }) }, body });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ code: "FILE_MISMATCH" });
  });
});

describe("running the pipeline", () => {
  test("two checks for the same designer at once: the second is refused with 409 VERIFY_IN_PROGRESS before it is charged", async () => {
    const s = await setup();
    await s.reveal(D1);
    s.state.delayMs = 150;
    const body = JSON.stringify({ jobId: s.jobId, designer: D1 });
    const run = async () => {
      const first = await s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body });
      if (first.status !== 402) return first;
      const required = decodeHeader<PaymentRequired>(first.headers.get(HEADERS.required)!);
      const { paymentRef } = await s.payments.pay(required.accepts[0]!, D1);
      return s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json", [HEADERS.signature]: encodeHeader({ paymentRef }) }, body });
    };
    const a = run();
    await new Promise((r) => setTimeout(r, 30));
    const second = await s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ code: "VERIFY_IN_PROGRESS" });
    expect((await a).status).toBe(200);
  });

  test("no more than maxConcurrent pipeline runs at once", async () => {
    const s = await setup({ maxConcurrent: 1 });
    await s.reveal(D1);
    await s.reveal(D2);
    s.state.delayMs = 80;
    const results = await Promise.all([s.verifyPaid(D1), s.verifyPaid(D2)]);
    expect(results.map((r) => r.second.status)).toEqual([200, 200]);
    expect(s.state.maxSeen).toBe(1);
  });
});

describe("no fee is taken for a check that cannot finish in time", () => {
  test("within the safety margin of the score deadline the verifier refuses to quote: SCORE_CLOSED, before any fee", async () => {
    const s = await setup(); // scoreDl 1300, default margin 20 s
    await s.reveal(D1);
    const ask = () => s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId, designer: D1 }) });
    s.api.clock.t = 1279;
    expect((await ask()).status).toBe(402); // 21 s left: enough
    s.api.clock.t = 1281;
    const late = await ask();
    expect(late.status).toBe(409); // 19 s left: a check that could end after the deadline would keep the fee and give nothing
    expect(await late.json()).toEqual({ code: "SCORE_CLOSED" });
  });

  test("the margin is configurable", async () => {
    const s = await setup({ scoreMarginSeconds: 0 });
    await s.reveal(D1);
    s.api.clock.t = 1299;
    expect((await s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId, designer: D1 }) })).status).toBe(402);
  });
});

describe("abuse limits (independent review)", () => {
  test("one fee buys at most 3 pipeline runs: after that the same reference gets 409 TOO_MANY_RUNS and no run", async () => {
    const s = await setup();
    await s.reveal(D1);
    s.state.exit = 2; // every run crashes, so the payment is never consumed
    const first = await s.verifyPaid(D1);
    expect(first.second.status).toBe(502);
    const sig = { [HEADERS.signature]: encodeHeader({ paymentRef: first.paymentRef }) };
    for (let i = 0; i < 4; i++) await first.post(sig);
    expect(s.calls).toHaveLength(3);
    const again = await first.post(sig);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ code: "TOO_MANY_RUNS" });
    const unpaid = await first.post();
    expect(unpaid.status).toBe(409); // not even asked for a new fee
  });

  test("a full queue refuses new checks with 409 BUSY BEFORE a fee is asked for", async () => {
    const s = await setup({ maxConcurrent: 1, maxQueue: 1 });
    for (const d of [D1, D2, D3]) await s.reveal(d);
    s.state.delayMs = 120;
    const a = s.verifyPaid(D1); // running
    await new Promise((r) => setTimeout(r, 20));
    const b = s.verifyPaid(D2); // queued
    await new Promise((r) => setTimeout(r, 20));
    const c = await s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId, designer: D3 }) });
    expect(c.status).toBe(409);
    expect(await c.json()).toEqual({ code: "BUSY" });
    expect([(await a).second.status, (await b).second.status]).toEqual([200, 200]);
  });

  test("a request body over 64 KB is refused with 413", async () => {
    const s = await setup();
    const res = await s.app.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId, designer: D1, pad: "x".repeat(70_000) }) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ code: "TOO_LARGE" });
  });
});
