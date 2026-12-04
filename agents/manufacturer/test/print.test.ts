import { describe, expect, test } from "vitest";
import { canonicalize, DEFAULT_ORDER, decodeHeader, encodeHeader, hashJson, HEADERS, MILL_CARD, Rules, verifyQuote, type PaymentRequired, type QuoteRequirements } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { createManufacturer } from "../src/app.ts";
import { CLIENT, MILL, MILL_PRICE, setup, SIM, SIM_HONEST, SIM_QUOTED } from "./harness.ts";

const text = new TextDecoder();

describe("POST /print: quoting", () => {
  test("asks for exactly the rate card applied to the winner's measured board, bound to the job, layout and report", async () => {
    const s = await setup();
    const { res, required } = await s.quote();
    expect(res.status).toBe(402);
    const q = required!.accepts[0] as unknown as QuoteRequirements;
    expect(q).toMatchObject({ scheme: "exact", network: "local", asset: "HBAR", amount: String(MILL_PRICE), payTo: MILL });
    expect(q.extra).toMatchObject({ jobId: s.jobId, layoutHash: s.layoutHash, reportHash: s.reportHash, rateCardBlock: 1 });
    expect(s.exportCalls).toHaveLength(0);
  });

  test("the cheating sim asks for x1.4 its own card, which is still cheaper than the mill", async () => {
    const s = await setup({ name: "sim.fabswarm.eth" });
    const q = (await s.quote()).required!.accepts[0]!;
    expect(q.amount).toBe(String(SIM_QUOTED));
    expect(Number(q.amount)).toBeLessThan(MILL_PRICE);
    expect(q.payTo).toBe(SIM);
  });

  test("THE POINT: the client's own check accepts the mill's real quote and refuses the sim's", async () => {
    for (const [name, want, expected] of [["mill.fabswarm.eth", true, MILL_PRICE], ["sim.fabswarm.eth", false, SIM_HONEST]] as const) {
      const s = await setup({ name });
      const q = (await s.quote()).required!.accepts[0] as unknown as QuoteRequirements;
      const reportBytes = await s.files.get(q.extra.reportHash);
      const cardText = (await s.registry.getText(name, "eth.fabswarm.pcb.ratecard"))!;
      const verdict = verifyQuote({
        req: q, jobId: s.jobId, expectedNetwork: "local", expectedAsset: "HBAR", winner: { layoutHash: s.layoutHash, reportHash: s.reportHash }, reportBytes,
        cardAtBlock: JSON.parse(cardText), currentBlock: await s.registry.currentBlock(name, "eth.fabswarm.pcb.ratecard"),
        expectedPayTo: (await s.registry.getText(name, "eth.fabswarm.hedera-account"))!,
        jobRules: Rules.parse(JSON.parse(text.decode(s.rulesBytes))), mfrRules: Rules.parse(JSON.parse((await s.registry.getText(name, "eth.fabswarm.pcb.rules"))!)),
        order: DEFAULT_ORDER,
      });
      expect(verdict.ok, name).toBe(want);
      expect(verdict.expected, name).toBe(expected);
      if (!want) expect(verdict.reasons).toEqual(["AMOUNT"]);
    }
  });

  test("before the job is finalized there is nothing to print: 409 JOB_NOT_FINALIZED, not a 402", async () => {
    const s = await setup({ finalize: false });
    const res = await s.post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "JOB_NOT_FINALIZED" });
  });

  test("an unknown job, a malformed body and a job the machine cannot make are refused before asking for money", async () => {
    const s = await setup();
    expect(await (await s.post({}, { jobId: 99 })).json()).toEqual({ code: "NO_JOB" });
    expect((await s.post({}, { jobId: "x" })).status).toBe(400);
    expect((await s.m.app.request("/print", { method: "POST", body: "nope" })).status).toBe(400);
    // the machine's own capabilities got stricter than the job's rules
    s.api.registry.setText("mill.fabswarm.eth", "eth.fabswarm.pcb.rules", JSON.stringify({ v: 1, layers: 1, minTrack: 60, minClearance: 40, minDrill: 80, edgeClearance: 100, maxWidth: 10000, maxHeight: 7500 }));
    const res = await s.post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "RULES_NOT_SUPPORTED" });
  });

  test("with no rate card or payee in the registry it cannot quote", async () => {
    const s = await setup();
    s.api.db.exec("DELETE FROM registry WHERE key = 'eth.fabswarm.hedera-account' AND name = 'mill.fabswarm.eth'");
    const res = await s.post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "NOT_CONFIGURED" });
  });
});

describe("POST /print: the order is checked like a fab checks it", () => {
  test("the mill refuses an order it cannot make (ENIG, green mask) with 409 CANNOT_MAKE and says why, before any 402", async () => {
    const s = await setup({ name: "mill.fabswarm.eth", order: { ...DEFAULT_ORDER, finish: "enig", mask: "green" } });
    const res = await s.post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "CANNOT_MAKE", message: "ENIG finish is not offered; green solder mask is not offered" });
    expect(res.headers.get(HEADERS.required)).toBeNull();
  });

  test("the mill refuses more boards than it takes per order", async () => {
    const s = await setup({ name: "mill.fabswarm.eth", order: { ...DEFAULT_ORDER, qty: 11 } });
    const res = await s.post();
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toMatch(/at most 10 per order/);
  });

  test("the JLC-style fab quotes the same order, priced for it: the $5 offer for 10 boards plus ENIG, x1.4", async () => {
    const s = await setup({ name: "sim.fabswarm.eth", order: { ...DEFAULT_ORDER, qty: 10, finish: "enig", mask: "green" } });
    const { res, required } = await s.quote();
    expect(res.status).toBe(402);
    expect(required!.accepts[0]!.amount).toBe(String(Math.round((50_000_000 + 177_000_000) * 1.4)));
  });
});

describe("POST /print: after payment", () => {
  test("marks the print started with the payment reference, exports the winner's layout offline, then marks it done after the print time", async () => {
    const s = await setup();
    const { res, paymentRef } = await s.paid();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ jobId: s.jobId, status: "printing" });
    expect(decodeHeader(res.headers.get(HEADERS.response)!)).toMatchObject({ success: true });
    let job = await s.board.getJob(s.jobId);
    expect(job.state).toBe("Printing");
    expect(job.prints).toEqual([{ type: "PrintStarted", manufacturer: MILL, ref: paymentRef }]);

    expect(s.exportCalls).toHaveLength(1);
    const { args, opts, layout } = s.exportCalls[0]!;
    expect(args).toEqual(["export", "--layout", "/in/layout.kicad_pcb", "-o", "/out"]);
    expect(opts.network).toBe("none");
    expect(opts.mounts.find((m) => m.container === "/in")?.readOnly).toBe(true);
    expect(text.decode(layout)).toBe("(kicad_pcb the winning layout)");

    await s.finish();
    expect(s.sleeps).toEqual([5000]); // simulated machine: wait printSeconds
    job = await s.board.getJob(s.jobId);
    expect(job.state).toBe("Done");
    expect(job.prints[1]).toEqual({ type: "PrintDone", manufacturer: MILL, ref: hashJson(s.fab) });
  });

  test("the fab files and their manifest are stored by hash for anyone to fetch", async () => {
    const s = await setup();
    const body = (await (await s.paid()).res.json()) as { fab: { files: { name: string; sha256: string; hash: `0x${string}` }[] } };
    expect(body.fab.files.map((f) => f.name)).toEqual(["board-B_Cu.gbr", "board.drl"]);
    for (const f of body.fab.files) expect(text.decode(await s.files.get(f.hash))).toBe(f.name.endsWith(".drl") ? "M48" : "G04 copper*");
  });

  test("the same payment retried returns the same answer and prints nothing twice", async () => {
    const s = await setup();
    const first = await s.paid();
    const body = await first.res.clone().json();
    const retry = await s.post({ [HEADERS.signature]: encodeHeader({ paymentRef: first.paymentRef }) });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(body);
    await s.finish();
    expect(s.exportCalls).toHaveLength(1);
    expect((await s.board.getJob(s.jobId)).prints.filter((p) => p.type === "PrintStarted")).toHaveLength(1);
  });

  test("a second, different payment for a job that is already paid is refused BEFORE money is asked for: 409 ALREADY_PAID", async () => {
    const s = await setup();
    await s.paid();
    const fresh = await s.post();
    expect(fresh.status).toBe(409);
    expect(await fresh.json()).toEqual({ code: "ALREADY_PAID" });
    const other = await s.payments.pay(({ scheme: "exact", network: "local", asset: "HBAR", amount: "1", payTo: MILL, maxTimeoutSeconds: 60, extra: {} }), CLIENT);
    const withOther = await s.post({ [HEADERS.signature]: encodeHeader({ paymentRef: other.paymentRef }) });
    expect(withOther.status).toBe(409);
    expect(await withOther.json()).toEqual({ code: "ALREADY_PAID" });
  });

  test("a job already being printed by a different manufacturer is 409 ALREADY_PRINTING", async () => {
    const s = await setup();
    await s.board.markPrinting({ jobId: s.jobId, manufacturer: SIM, paymentRef: "L-77" });
    const res = await s.post();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "ALREADY_PRINTING" });
  });

  test("the rate card changing between the 402 and the paid retry gets a fresh 402 with the new block, and nothing prints", async () => {
    const s = await setup();
    const { required } = await s.quote();
    const paymentRef = await s.payFor(required!);
    // the mill raises its setup fee by 0.1 HBAR
    const raised = { ...MILL_CARD, tiers: [{ ...MILL_CARD.tiers[0]!, engineering: MILL_CARD.tiers[0]!.engineering + 10_000_000 }] };
    s.api.registry.setText("mill.fabswarm.eth", "eth.fabswarm.pcb.ratecard", canonicalize(raised));
    const retry = await s.post({ [HEADERS.signature]: encodeHeader({ paymentRef }) });
    expect(retry.status).toBe(402);
    const fresh = decodeHeader<PaymentRequired>(retry.headers.get(HEADERS.required)!);
    expect(fresh.error).toBe("QUOTE_HASH");
    expect(fresh.accepts[0]!.extra.rateCardBlock).toBe(2);
    expect(fresh.accepts[0]!.amount).toBe(String(MILL_PRICE + 10_000_000));
    expect(s.exportCalls).toHaveLength(0);
    expect((await s.board.getJob(s.jobId)).prints).toEqual([]);
  });

  test("an export that fails is a 502 and keeps the payment usable; the retry prints without a second PrintStarted", async () => {
    const s = await setup({ exportExit: 2 });
    const failed = await s.paid();
    expect(failed.res.status).toBe(502);
    expect(await failed.res.json()).toEqual({ code: "EXPORT_FAILED" });
    expect(failed.res.headers.get(HEADERS.response)).toBeNull();
    expect((await s.board.getJob(s.jobId)).prints).toHaveLength(1); // the print was already marked started
  });

  test("a fab file that does not match the hash the pipeline reported is refused: nothing is stored or printed", async () => {
    const s = await setup({ corruptFab: true });
    const { res } = await s.paid();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ code: "EXPORT_FAILED" });
    await s.finish();
    expect((await s.board.getJob(s.jobId)).prints.map((x) => x.type)).toEqual(["PrintStarted"]);
  });

  test("two different payments racing for one job: the first prints, the second gets 409 ALREADY_PAID and no receipt", async () => {
    const s = await setup();
    const { required } = await s.quote();
    const refA = await s.payFor(required!);
    const refB = await s.payFor(required!);
    let releaseB!: () => void;
    const gateB = new Promise<void>((r) => (releaseB = r));
    s.hooks.beforeVerify = async (ref) => {
      if (ref === refB) await gateB; // B passed the cheap checks (nothing started yet) and is now waiting on its payment check
    };
    const b = s.post({ [HEADERS.signature]: encodeHeader({ paymentRef: refB }) });
    await new Promise((r) => setTimeout(r, 20));
    const a = await s.post({ [HEADERS.signature]: encodeHeader({ paymentRef: refA }) });
    expect(a.status).toBe(200);
    releaseB();
    const lost = await b;
    expect(lost.status).toBe(409);
    expect(await lost.json()).toEqual({ code: "ALREADY_PAID" });
    expect(lost.headers.get(HEADERS.response)).toBeNull();
    await s.finish();
    expect((await s.board.getJob(s.jobId)).prints.filter((x) => x.type === "PrintStarted")).toEqual([{ type: "PrintStarted", manufacturer: MILL, ref: refA }]);
  });

  test("the payment can be retried after a failed export and the print then completes exactly once", async () => {
    const s = await setup();
    let calls = 0;
    const real = s.m.deps.runPipeline;
    s.m.deps.runPipeline = async (args, opts) => (++calls === 1 ? { code: 2, stdout: new Uint8Array(), stderr: "disk full", timedOut: false } : real(args, opts));
    const failed = await s.paid();
    expect(failed.res.status).toBe(502);
    const retry = await s.post({ [HEADERS.signature]: encodeHeader({ paymentRef: failed.paymentRef }) });
    expect(retry.status).toBe(200);
    await s.finish();
    const job = await s.board.getJob(s.jobId);
    expect(job.prints.map((p) => p.type)).toEqual(["PrintStarted", "PrintDone"]);
    expect(job.state).toBe("Done");
  });

  test("resume() finishes a print that was started before a restart, once", async () => {
    const s = await setup();
    s.m.deps.sleep = () => new Promise(() => {}); // the first process dies before the print finishes
    await s.paid();
    expect((await s.board.getJob(s.jobId)).state).toBe("Printing");
    const restarted = createManufacturer(s.cfg, { ...s.m.deps, sleep: async () => {}, claims: new MemoryClaims() });
    expect(await restarted.resume()).toBe(1);
    await restarted.settled();
    expect((await s.board.getJob(s.jobId)).prints.map((x) => x.type)).toEqual(["PrintStarted", "PrintDone"]);
    expect(await restarted.resume()).toBe(0);
  });

  test("with a REAL machine, resume() never starts a second cut: a board may already be on the bed", async () => {
    const s = await setup();
    s.m.deps.sleep = () => new Promise(() => {});
    await s.paid(); // the job is Printing; the process "dies" before it finishes
    const prints: unknown[] = [];
    const machine = { print: async (fab: unknown) => (prints.push(fab), "0x" + "ee".repeat(32)) as `0x${string}` };
    const restarted = createManufacturer({ ...s.cfg, simulate: false }, { ...s.m.deps, machine, claims: new MemoryClaims() });
    expect(await restarted.resume()).toBe(0);
    await restarted.settled();
    expect(prints).toEqual([]);
    expect((await s.board.getJob(s.jobId)).state).toBe("Printing"); // left for the operator to settle, not guessed at
  });

  test("resume() ignores jobs another manufacturer is printing and jobs that are not started", async () => {
    const s = await setup();
    expect(await s.m.resume()).toBe(0);
    await s.board.markPrinting({ jobId: s.jobId, manufacturer: SIM, paymentRef: "L-77" });
    expect(await s.m.resume()).toBe(0);
  });

  test("an unlisted address cannot block a job by marking it printing: only listed manufacturers' PrintStarted counts", async () => {
    const s = await setup();
    await s.board.markPrinting({ jobId: s.jobId, manufacturer: "0x00000000000000000000000000000000000000bb", paymentRef: "nothing" });
    const { res } = await s.paid();
    expect(res.status).toBe(200);
    const started = (await s.board.getJob(s.jobId)).prints.filter((x) => x.type === "PrintStarted" && x.manufacturer === MILL);
    expect(started).toHaveLength(1);
  });

  test("two different payments arriving together: exactly one print is started, the other is ALREADY_PAID", async () => {
    const s = await setup();
    const { required } = await s.quote();
    const [refA, refB] = [await s.payFor(required!), await s.payFor(required!)];
    const real = s.board;
    const slow = Object.create(real) as typeof real;
    slow.markPrinting = async (p) => (await new Promise((r) => setTimeout(r, 30)), real.markPrinting(p));
    s.m.deps.board = slow;
    const [a, b] = await Promise.all([refA, refB].map((paymentRef) => s.post({ [HEADERS.signature]: encodeHeader({ paymentRef }) })));
    expect([a!.status, b!.status].sort()).toEqual([200, 409]);
    expect((await real.getJob(s.jobId)).prints.filter((x) => x.type === "PrintStarted")).toHaveLength(1);
  });

  test("a request body over 64 KB is refused with 413 before anything is read from the board", async () => {
    const s = await setup();
    const res = await s.m.app.request("/print", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId, pad: "x".repeat(70_000) }) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ code: "TOO_LARGE" });
  });

  test("resume() carries on past a job whose export fails: the other paid prints still finish", async () => {
    const s = await setup();
    s.m.deps.sleep = () => new Promise(() => {});
    await s.paid();
    const second = await s.addFinalizedJob();
    const q = await s.post({}, { jobId: second.jobId });
    const refB = await s.payFor((decodeHeader<PaymentRequired>(q.headers.get(HEADERS.required)!)));
    expect((await s.post({ [HEADERS.signature]: encodeHeader({ paymentRef: refB }) }, { jobId: second.jobId })).status).toBe(200);
    let calls = 0;
    const real = s.m.deps.runPipeline;
    const restarted = createManufacturer(s.cfg, { ...s.m.deps, sleep: async () => {}, claims: new MemoryClaims(), runPipeline: async (a, o) => (++calls === 1 ? { code: 2, stdout: new Uint8Array(), stderr: "disk full", timedOut: false } : real(a, o)) });
    expect(await restarted.resume()).toBe(1);
    await restarted.settled();
    const states = await Promise.all([s.jobId, second.jobId].map(async (id) => (await s.board.getJob(id)).state));
    expect(states.sort()).toEqual(["Done", "Printing"]);
  });

  test("health", async () => {
    const s = await setup();
    expect(await (await s.m.app.request("/health")).json()).toEqual({ ok: true, name: "mill.fabswarm.eth", simulate: true });
  });
});
