// A job NUMBER is not a job: when the API database is reset, ids restart at 1 while the kit's state.json (in the
// user's home) still holds the records of the previous database. Every per-job record carries the fingerprint of the
// job it belongs to.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { doctor, getQuotes, payAndPrint } from "../src/client.ts";
import { jobFingerprint } from "../src/budget.ts";
import { commitLayout, revealLayout } from "../src/designer.ts";
import { budgetStatus } from "../src/client.ts";
import { cleanup, DRAFT, DURATIONS, KEY_CLIENT, KEY_DESIGNER, MILL_PRICE, setup, tmpDir, type Harness } from "./harness.ts";
import { postJob } from "../src/client.ts";

afterAll(cleanup);
const MILL_NAME = "mill.fabswarm.eth";
const paidKeys = (s: Harness, c: Harness["client"]) => Object.keys(s.stateOf(c).paidJobs);

// "make demo" twice: a fresh API (job ids start at 1 again, a later clock) and the SAME kit home.
async function twoRuns(policy: Parameters<typeof setup>[0] = {}) {
  const run1 = await setup(policy);
  const home = run1.homeOf(run1.client);
  const job1 = await run1.finalizedJob();
  const first = await payAndPrint(run1.client, job1.jobId, MILL_NAME);

  const run2 = await setup(policy);
  run2.api.clock.t = 50_000; // a later demo: a different clock, so a different job instance
  const client2 = run2.ctx(KEY_CLIENT, { home, policy: policy.policy });
  const job2 = await run2.finalizedJob(client2);
  return { run1, run2, home, job1, job2, first, client2 };
}

describe("the same job number in a different database is a different job", () => {
  test("both are job 1, the instances have different fingerprints", async () => {
    const { run1, run2, job1, job2 } = await twoRuns();
    expect(job1.jobId).toBe(1);
    expect(job2.jobId).toBe(1);
    expect(jobFingerprint(await run1.board.getJob(1))).not.toBe(jobFingerprint(await run2.board.getJob(1)));
  });

  test("each can be bountied and paid once: the old bounty:1 and print:1 records do not refuse the new job 1", async () => {
    const { run2, job2, client2 } = await twoRuns();
    const r = await payAndPrint(client2, job2.jobId, MILL_NAME);
    expect(r).toMatchObject({ amount: MILL_PRICE, status: "printing" });
    expect(run2.transfers()).toBe(1);
    expect((await run2.board.getJob(1)).state).toBe("Printing");
  });

  test("nothing is deleted: both instances' bounty and print records are in state, each with its own fingerprint", async () => {
    const { run1, run2, client2, job2 } = await twoRuns();
    await payAndPrint(client2, job2.jobId, MILL_NAME);
    const paid = run2.stateOf(client2).paidJobs as Record<string, { fp?: string; status: string; amount: number }>;
    const keys = Object.keys(paid);
    expect(keys.filter((k) => k.startsWith("bounty:1@"))).toHaveLength(2);
    expect(keys.filter((k) => k.startsWith("print:1@"))).toHaveLength(2);
    expect(new Set(Object.values(paid).map((e) => e.fp)).size).toBe(2);
    expect(Object.values(paid).every((e) => e.status === "paid")).toBe(true);
    void run1;
  });

  test("the old record still counts toward the daily cap", async () => {
    // run 1 spent 300M + 67.64M; run 2's bounty brings it to 667.64M; a second print would reach 735.28M
    const { run2, job2, client2 } = await twoRuns({ policy: { maxPerDay: 700_000_000 } });
    expect(client2.budget.spentToday()).toBe(300_000_000 + MILL_PRICE + 300_000_000);
    await expect(payAndPrint(client2, job2.jobId, MILL_NAME)).rejects.toThrow(/daily limit.*ask the human/is);
    expect(run2.transfers()).toBe(0);
  });

  test("an unresolved record of the other instance stays visible and does not block the new job", async () => {
    const run1 = await setup();
    const home = run1.homeOf(run1.client);
    const job1 = await run1.finalizedJob();
    run1.knobs.exportFails = true;
    await expect(payAndPrint(run1.client, job1.jobId, MILL_NAME)).rejects.toThrow(); // print:1@A pending-delivery
    const run2 = await setup();
    run2.api.clock.t = 50_000;
    const client2 = run2.ctx(KEY_CLIENT, { home });
    const job2 = await run2.finalizedJob(client2);
    await payAndPrint(client2, job2.jobId, MILL_NAME);
    const unresolved = budgetStatus(client2).unresolved;
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0]).toMatch(/^print:1@/);
    const d = await doctor(client2);
    expect(d.checks.find((c) => c.name === "payments")).toMatchObject({ ok: false });
  });
});

describe("the SAME job is still never paid twice", () => {
  test("not in the same process, not after a restart", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    await payAndPrint(s.client, jobId, MILL_NAME);
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow();
    const restarted = s.ctx(KEY_CLIENT, { home: s.homeOf(s.client) });
    await expect(payAndPrint(restarted, jobId, MILL_NAME)).rejects.toThrow();
    expect(s.transfers()).toBe(1);
  });

  test("a restart in the middle of a pending delivery resumes the stored payment of that same job, and still pays nothing new", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    s.knobs.exportFails = true;
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow();
    const ref = s.paid(s.client, `print:${jobId}`)!.ref as string;
    s.knobs.exportFails = false;
    const restarted = s.ctx(KEY_CLIENT, { home: s.homeOf(s.client) });
    const r = await payAndPrint(restarted, jobId, MILL_NAME);
    expect(r.paymentRef).toBe(ref);
    expect(r.resumed).toBe(true);
    expect(s.transfers()).toBe(1);
    await expect(payAndPrint(restarted, jobId, MILL_NAME)).rejects.toThrow();
    expect(s.transfers()).toBe(1);
  });

  test("a pending delivery of the OTHER instance is not resumed for the new job: the new job is paid fresh, the old reference is left alone", async () => {
    const run1 = await setup();
    const home = run1.homeOf(run1.client);
    const job1 = await run1.finalizedJob();
    run1.knobs.exportFails = true;
    await expect(payAndPrint(run1.client, job1.jobId, MILL_NAME)).rejects.toThrow();
    const oldRef = run1.paid(run1.client, `print:${job1.jobId}`)!.ref as string;
    const run2 = await setup();
    run2.api.clock.t = 50_000;
    const client2 = run2.ctx(KEY_CLIENT, { home });
    const job2 = await run2.finalizedJob(client2);
    const r = await payAndPrint(client2, job2.jobId, MILL_NAME);
    expect(r.resumed).toBe(false);
    expect(run2.transfers()).toBe(1);
    const prints = Object.entries(run2.stateOf(client2).paidJobs as Record<string, { status: string }>).filter(([k]) => k.startsWith("print:1@"));
    expect(prints.map(([, e]) => e.status).sort()).toEqual(["paid", "pending-delivery"]); // the old one is untouched, the new one is its own record
    void oldRef;
  });

  test("two job instances that are identical in every creation-time field are treated as one job (the conservative side)", async () => {
    const run1 = await setup();
    const home = run1.homeOf(run1.client);
    const job1 = await run1.finalizedJob();
    await payAndPrint(run1.client, job1.jobId, MILL_NAME);
    const run2 = await setup(); // same clock, same draft, same client: indistinguishable
    const client2 = run2.ctx(KEY_CLIENT, { home });
    const job2 = await run2.finalizedJob(client2);
    await expect(payAndPrint(client2, job2.jobId, MILL_NAME)).rejects.toThrow(/ask the human/);
    expect(run2.transfers()).toBe(0);
  });
});

describe("legacy state (written before records carried a fingerprint)", () => {
  const legacy = (over: Record<string, unknown>) => ({ paidJobs: {}, spentByDay: {}, salts: {}, layouts: {}, ...over });

  async function withLegacy(over: Record<string, unknown>, policy?: Parameters<typeof setup>[0]) {
    const s = await setup(policy);
    const home = tmpDir();
    writeFileSync(join(home, "state.json"), JSON.stringify(legacy(over)));
    return { s, home, ctx: s.ctx(KEY_CLIENT, { home }) };
  }

  test("a legacy print:<id> record blocks that job number: it cannot be told apart, so a double payment is impossible; the message says what to do", async () => {
    const { s, ctx } = await withLegacy({ paidJobs: { "print:1": { amount: MILL_PRICE, ref: "L-old", ts: 1 } }, spentByDay: { "1970-01-01": MILL_PRICE } });
    const { jobId } = await s.finalizedJob(ctx);
    const err = await payAndPrint(ctx, jobId, MILL_NAME).then(() => null, (e: Error) => e);
    expect(err?.message).toMatch(/legacy/i);
    expect(err?.message).toMatch(/ask the human/);
    expect(err?.message).toContain("state.json");
    expect(s.transfers()).toBe(0);
  });

  test("it does not touch other job numbers, is never deleted, and still counts toward the day", async () => {
    const { s, ctx, home } = await withLegacy({ paidJobs: { "print:7": { amount: MILL_PRICE, ref: "L-old", ts: 1 } }, spentByDay: { "1970-01-01": MILL_PRICE } });
    const { jobId } = await s.finalizedJob(ctx);
    expect(jobId).toBe(1);
    await payAndPrint(ctx, jobId, MILL_NAME);
    const st = JSON.parse(readFileSync(join(home, "state.json"), "utf8"));
    expect(st.paidJobs["print:7"]).toMatchObject({ amount: MILL_PRICE, ref: "L-old", status: "paid" });
    expect(ctx.budget.spentToday()).toBe(MILL_PRICE + 300_000_000 + MILL_PRICE);
  });

  test("a legacy pending-delivery record is NOT resumed (we cannot know it belongs to this job)", async () => {
    const { s, ctx } = await withLegacy({ paidJobs: { "print:1": { amount: MILL_PRICE, ref: "L-old", ts: 1, status: "pending-delivery", reqHash: `0x${"ab".repeat(32)}` } } });
    const { jobId } = await s.finalizedJob(ctx);
    await expect(payAndPrint(ctx, jobId, MILL_NAME)).rejects.toThrow(/legacy.*ask the human/is);
    expect(s.transfers()).toBe(0);
    expect((await s.board.getJob(jobId)).prints).toEqual([]);
  });

  test("budget_status and doctor name the legacy records", async () => {
    const { ctx } = await withLegacy({ paidJobs: { "print:1": { amount: 5, ref: "L-old", ts: 1 } } });
    expect(budgetStatus(ctx).legacy).toEqual(["print:1"]);
    const p = (await doctor(ctx)).checks.find((c) => c.name === "payments")!;
    expect(p.detail).toMatch(/legacy/i);
    expect(p.detail).toContain("print:1");
  });

  test("a legacy bounty:<id> record is kept when a new job with that number is posted", async () => {
    const { ctx, home } = await withLegacy({ paidJobs: { "bounty:1": { amount: 7, ref: "E-old", ts: 1 } }, spentByDay: { "1970-01-01": 7 } });
    const r = await postJob(ctx, DRAFT, 100_000_000, DURATIONS);
    expect(r.jobId).toBeGreaterThan(0);
    const st = JSON.parse(readFileSync(join(home, "state.json"), "utf8"));
    expect(st.paidJobs["bounty:1"]).toMatchObject({ amount: 7, ref: "E-old" });
    expect(Object.keys(st.paidJobs).filter((k) => k.startsWith(`bounty:${r.jobId}@`))).toHaveLength(1);
  });

  test("legacy salts (keyed by job number) are still used to reveal, because the board itself rejects a wrong salt", async () => {
    const s = await setup();
    const id = (await postJob(s.client, DRAFT, 100_000_000, DURATIONS)).jobId;
    await commitLayout(s.designer, id, s.writeTmp("a.kicad_pcb", "(kicad_pcb legacy)"));
    // rewrite the state the way an older kit stored it
    const home = s.homeOf(s.designer);
    const st = JSON.parse(readFileSync(join(home, "state.json"), "utf8"));
    const rename = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k.split("@")[0], v]));
    writeFileSync(join(home, "state.json"), JSON.stringify({ ...st, salts: rename(st.salts), layouts: rename(st.layouts) }));
    const restarted = s.ctx(KEY_DESIGNER, { home });
    s.api.clock.t = 1090;
    await revealLayout(restarted, id);
    expect((await s.board.getJob(id)).reveals).toHaveLength(1);
  });
});

describe("commit-reveal records belong to a job instance too", () => {
  test("a salt left by the other database's job 1 is not offered as a commitment for the new job 1", async () => {
    const run1 = await setup();
    const home = run1.homeOf(run1.designer);
    const id1 = (await postJob(run1.client, DRAFT, 100_000_000, DURATIONS)).jobId;
    await commitLayout(run1.designer, id1, run1.writeTmp("a.kicad_pcb", "(kicad_pcb one)"));

    const run2 = await setup();
    run2.api.clock.t = 50_000;
    const designer2 = run2.ctx(KEY_DESIGNER, { home });
    const id2 = (await postJob(run2.client, DRAFT, 100_000_000, DURATIONS)).jobId;
    expect(id2).toBe(id1);
    run2.api.clock.t = 50_090;
    await expect(revealLayout(designer2, id2)).rejects.toThrow(/no commitment/);
  });

  test("committing on the new database keeps the old instance's salt and layout hash", async () => {
    const run1 = await setup();
    const home = run1.homeOf(run1.designer);
    const id1 = (await postJob(run1.client, DRAFT, 100_000_000, DURATIONS)).jobId;
    await commitLayout(run1.designer, id1, run1.writeTmp("a.kicad_pcb", "(kicad_pcb one)"));
    const run2 = await setup();
    run2.api.clock.t = 50_000;
    const designer2 = run2.ctx(KEY_DESIGNER, { home });
    const id2 = (await postJob(run2.client, DRAFT, 100_000_000, DURATIONS)).jobId;
    await commitLayout(designer2, id2, run2.writeTmp("b.kicad_pcb", "(kicad_pcb two)"));
    const st = run2.stateOf(designer2);
    expect(Object.keys(st.salts).filter((k) => k.startsWith("1@"))).toHaveLength(2);
    expect(Object.keys(st.layouts).filter((k) => k.startsWith("1@"))).toHaveLength(2);
    run2.api.clock.t = 50_090;
    await revealLayout(designer2, id2);
    expect((await run2.board.getJob(id2)).reveals).toHaveLength(1);
  });

  test("get_quotes is unaffected", async () => {
    const { run2, job2, client2 } = await twoRuns();
    expect((await getQuotes(client2, job2.jobId)).map((q) => q.verdict?.ok)).toEqual([true, false]);
    void run2;
  });
});
void paidKeys;
