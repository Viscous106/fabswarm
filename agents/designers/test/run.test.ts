import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Draft, JobView, Report, Rules } from "@fabswarm/core";
import { createRunner, type Kit, type RunnerOptions } from "../src/run.ts";
import { draft, rules } from "./fixtures.ts";

const ME = "0x00000000000000000000000000000000000000d1";
const OTHER = "0x00000000000000000000000000000000000000d2";
const H = (n: string) => `0x${n.repeat(32)}` as const;

const job = (jobId: number, over: Partial<JobView> = {}): JobView => ({
  jobId, client: OTHER, bounty: 1, draftHash: H("aa"), rulesHash: H("bb"), commitDl: 1060, revealDl: 1120, scoreDl: 1180, state: "Commit",
  commits: [], reveals: [], scores: [], winner: null, prints: [], ...over,
});
const mine = { designer: ME as `0x${string}`, layoutHash: H("11"), order: 0 };
const score = { designer: ME as `0x${string}`, pass: true, areaMm2: 600, reportHash: H("22") };

function setup(jobs: JobView[], over: { design?: RunnerOptions["design"]; kit?: Partial<Kit>; cap?: { max: number; now: () => number } } = {}) {
  const log: string[] = [];
  const events: string[] = [];
  const state = { jobs };
  const kit: Kit = {
    getJob: async (_c, id) => ({ job: state.jobs.find((j) => j.jobId === id)!, draft: draft as Draft, rules: rules as Rules }),
    commitLayout: async (_c, id, path) => (events.push(`commit ${id} ${path}`), { jobId: id, txRef: "E-1", layoutHash: H("11"), commitment: H("cc") }),
    revealLayout: async (_c, id) => (events.push(`reveal ${id}`), { jobId: id, txRef: "E-2", layoutHash: H("11") }),
    requestVerification: async (_c, id) => (events.push(`verify ${id}`), { reportHash: H("22"), report: { pass: true } as Report }),
    ...over.kit,
  };
  const designs: number[] = [];
  const design: RunnerOptions["design"] =
    over.design ?? (async (_s, _d, _r, dir, o) => (designs.push(o.jobId), { layoutPath: `${dir}/board.kicad_pcb`, report: { pass: true } as Report }));
  const ctx = { account: { address: ME }, ports: { board: { listJobs: async () => state.jobs } } } as never;
  const runner = createRunner({
    ctx, strategy: "greedy", runPipeline: (async () => ({ code: 0 })) as never, image: "img", workRoot: "/work-root", log: (m) => log.push(m), kit, design,
    ...(over.cap ? { maxDesignsPerHour: over.cap.max, now: over.cap.now } : {}),
  });
  return { runner, events, log, designs, state };
}

describe("tick: designing and committing", () => {
  test("cost cap: at most N designs start in a rolling hour; the rest wait (logged once) and start when the hour has room", async () => {
    let t = 0;
    const s = setup([job(1), job(2), job(3)], { cap: { max: 2, now: () => t } });
    await s.runner.tick();
    expect(s.designs).toEqual([1, 2]);
    await s.runner.tick();
    expect(s.designs).toEqual([1, 2]);
    expect(s.log.filter((l) => /job 3: waiting, the cap of 2 designs per hour/.test(l))).toHaveLength(1);
    t = 3_599_999;
    await s.runner.tick();
    expect(s.designs).toEqual([1, 2]);
    t = 3_600_000;
    await s.runner.tick();
    expect(s.designs).toEqual([1, 2, 3]);
  });

  test("without a cap every job in its commit phase is designed", async () => {
    const s = setup([job(1), job(2), job(3)]);
    await s.runner.tick();
    expect(s.designs).toEqual([1, 2, 3]);
  });

  test("a job in its commit phase gets designed once, in its own directory, and committed", async () => {
    const s = setup([job(1)]);
    await s.runner.tick();
    expect(s.designs).toEqual([1]);
    expect(s.events).toEqual([`commit 1 ${join("/work-root", "job-1")}/board.kicad_pcb`]);
    await s.runner.tick();
    expect(s.designs).toEqual([1]); // not designed again
    expect(s.events).toHaveLength(1);
  });

  test("a job I already committed to is never designed again, even after a restart", async () => {
    const s = setup([job(1, { commits: [ME] })]);
    await s.runner.tick();
    expect(s.designs).toEqual([]);
    expect(s.events).toEqual([]);
  });

  test("when the strategy has nothing to offer, nothing is committed and it is not retried every poll", async () => {
    const s = setup([job(1)], { design: async () => null });
    await s.runner.tick();
    await s.runner.tick();
    expect(s.events).toEqual([]);
    expect(s.log.filter((l) => /no passing layout/.test(l))).toHaveLength(1);
  });

  test("a crash while designing is logged and does not stop the other jobs", async () => {
    const s = setup([job(1), job(2)], { design: async (_s, _d, _r, _dir, o) => { if (o.jobId === 1) throw new Error("docker is gone"); return { layoutPath: "/x/b.kicad_pcb", report: {} as Report }; } });
    await s.runner.tick();
    expect(s.log.join("\n")).toMatch(/job 1.*docker is gone/s);
    expect(s.events).toEqual(["commit 2 /x/b.kicad_pcb"]);
  });

  test("a commit that is refused (deadline passed while designing) is logged, not thrown", async () => {
    const s = setup([job(1)], { kit: { commitLayout: async () => { throw new Error("job 1 is not in the commit phase"); } } });
    await expect(s.runner.tick()).resolves.toBeDefined();
    expect(s.log.join("\n")).toMatch(/job 1.*commit phase/s);
  });

  test("the strategy is told the job, the designer and the image so its local check matches the paid one", async () => {
    let seen: unknown;
    const s = setup([job(5)], { design: async (strategy, _d, _r, _dir, o) => { seen = { strategy, jobId: o.jobId, designer: o.designer, image: o.image }; return null; } });
    await s.runner.tick();
    expect(seen).toEqual({ strategy: "greedy", jobId: 5, designer: ME, image: "img" });
  });
});

describe("tick: a long design never delays a reveal", () => {
  test("in background mode tick returns while the design is still running, and the next tick reveals on time", async () => {
    let finishDesign!: () => void;
    const gate = new Promise<void>((r) => (finishDesign = r));
    const s = setup([job(2)], { design: async () => (await gate, { layoutPath: "/x/b.kicad_pcb", report: {} as Report }) });
    await s.runner.tick({ background: true });
    expect(s.events).toEqual([]); // still designing job 2
    s.state.jobs = [job(2), job(1, { state: "Reveal", commits: [ME] })];
    await s.runner.tick({ background: true });
    expect(s.events).toEqual(["reveal 1"]); // not stuck behind the design
    finishDesign();
    await s.runner.idle();
    expect(s.events).toEqual(["reveal 1", "commit 2 /x/b.kicad_pcb"]);
  });

  test("designs run one at a time (each one uses the CPU and the container pool)", async () => {
    let running = 0, peak = 0;
    const s = setup([job(1), job(2), job(3)], { design: async () => { peak = Math.max(peak, ++running); await new Promise((r) => setTimeout(r, 5)); running--; return null; } });
    await s.runner.tick({ background: true });
    await s.runner.idle();
    expect(peak).toBe(1);
  });

  test("a transient error while reading the job does not drop it for good: the next poll tries again", async () => {
    let n = 0;
    const s = setup([job(1)], { kit: { getJob: async (_c, id) => { if (++n === 1) throw new Error("api hiccup"); return { job: job(id), draft: {} as Draft, rules: {} as Rules }; } } });
    await s.runner.tick();
    await s.runner.tick();
    expect(s.designs).toEqual([1]);
  });
});

describe("tick: revealing and paying for verification", () => {
  test("after the commit deadline a committed job is revealed, then verified once the reveal is on the board", async () => {
    const s = setup([job(1, { state: "Reveal", commits: [ME] })]);
    await s.runner.tick();
    expect(s.events).toEqual(["reveal 1"]);
    s.state.jobs = [job(1, { state: "Reveal", commits: [ME], reveals: [mine] })];
    await s.runner.tick();
    expect(s.events).toEqual(["reveal 1", "verify 1"]);
    s.state.jobs = [job(1, { state: "Scoring", commits: [ME], reveals: [mine], scores: [score] })];
    await s.runner.tick();
    expect(s.events).toEqual(["reveal 1", "verify 1"]); // scored: nothing more to do
  });

  test("a job I did not commit to is left alone in every later phase", async () => {
    const s = setup([job(1, { state: "Reveal", commits: [OTHER] }), job(2, { state: "Scoring", commits: [OTHER] })]);
    await s.runner.tick();
    expect(s.events).toEqual([]);
    expect(s.designs).toEqual([]);
  });

  test("committed but never revealed and the reveal phase is over: there is nothing to reveal and nothing to pay for", async () => {
    const s = setup([job(1, { state: "Scoring", commits: [ME] })]);
    await s.runner.tick();
    expect(s.events).toEqual([]);
  });

  test("addresses are compared case-insensitively", async () => {
    const s = setup([job(1, { state: "Reveal", commits: [ME.toUpperCase().replace("0X", "0x") as `0x${string}`] })]);
    await s.runner.tick();
    expect(s.events).toEqual(["reveal 1"]);
  });

  test("a failed reveal is retried on the next poll (the deadline is still open)", async () => {
    let n = 0;
    const s = setup([job(1, { state: "Reveal", commits: [ME] })], { kit: { revealLayout: async (_c, id) => { if (++n === 1) throw new Error("api down"); return { jobId: id, txRef: "E", layoutHash: H("11") }; } } });
    await s.runner.tick();
    await s.runner.tick();
    expect(n).toBe(2);
  });

  test("verification is tried at most 3 times: a failing paid call must not loop forever", async () => {
    let n = 0;
    const s = setup([job(1, { state: "Reveal", commits: [ME], reveals: [mine] })], { kit: { requestVerification: async () => { n++; throw new Error("VERIFY_IN_PROGRESS"); } } });
    for (let i = 0; i < 6; i++) await s.runner.tick();
    expect(n).toBe(3);
    expect(s.log.join("\n")).toMatch(/giving up/);
  });

  test("reveals and verifications are handled before new designs, so a long design never makes a deadline slip", async () => {
    const s = setup([job(2), job(1, { state: "Reveal", commits: [ME] })]);
    await s.runner.tick();
    expect(s.events[0]).toBe("reveal 1");
    expect(s.events[1]).toMatch(/^commit 2/);
  });
});

describe("loop", () => {
  test("polls until aborted, sleeping between polls", async () => {
    const s = setup([]);
    const ac = new AbortController();
    const sleeps: number[] = [];
    let ticks = 0;
    const modes: unknown[] = [];
    s.runner.tick = (async (o?: unknown) => (modes.push(o), { ticked: ++ticks })) as never;
    await s.runner.loop({ signal: ac.signal, pollMs: 5000, sleep: async (ms) => { sleeps.push(ms); if (sleeps.length === 3) ac.abort(); } });
    expect(ticks).toBe(3);
    expect(sleeps).toEqual([5000, 5000, 5000]);
    expect(modes).toEqual(Array(3).fill({ background: true })); // the loop never waits for a design to finish
  });

  test("a tick that throws is logged and the loop keeps going", async () => {
    const s = setup([]);
    const ac = new AbortController();
    let n = 0;
    s.runner.tick = async () => { if (++n === 1) throw new Error("api unreachable"); return {} as never; };
    await s.runner.loop({ signal: ac.signal, pollMs: 1, sleep: async () => { if (n >= 2) ac.abort(); } });
    expect(n).toBe(2);
    expect(s.log.join("\n")).toMatch(/api unreachable/);
  });
});
