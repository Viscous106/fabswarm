import { BudgetError, type PrintPurchase, type QuoteEntry } from "@fabswarm/agent-kit";
import type { JobView } from "@fabswarm/core";
import { describe, expect, it } from "vitest";
import { AutopilotBusy, AutopilotRunner, type AutopilotDeps } from "../lib/control/autopilot.ts";
import { FULL_JOB, FRESH_JOB, T0 } from "./fixtures/jobs.ts";

const PARAMS = { preset: "sensor-led", bountyTinybar: 300_000_000, windowMinutes: 1 };

const q = (manufacturer: string, amount: string, ok: boolean, expected: number, reasons: string[] = []): QuoteEntry =>
  ({ manufacturer, amount, req: null, verdict: { ok, expected, reasons } as QuoteEntry["verdict"] }) as QuoteEntry;
const SIM_REFUSED = q("sim.fabswarm.eth", "54348000", false, 38820000, ["AMOUNT"]);
const MILL_OK = q("mill.fabswarm.eth", "67640000", true, 67640000);
const bought = (manufacturer: string): PrintPurchase => ({
  jobId: 3, manufacturer, amount: 67640000, paymentRef: "L-7", transactionId: "L-7", status: "printing", printStatusLink: "http://api/jobs/3", manifestHash: null, resumed: false,
});

// A job on a fake clock: sleep() moves time, and the job turns Done a few seconds after the payment.
function world(opts: Partial<AutopilotDeps> & { quoted?: QuoteEntry[]; doneAfterPay?: boolean } = {}) {
  const { quoted, doneAfterPay, ...over } = opts;
  let now = T0;
  const calls: string[] = [];
  let paidAt: number | null = null;
  const posted = { ...FRESH_JOB, commitDl: T0 + 60, revealDl: T0 + 120, scoreDl: T0 + 180 };
  const deps: AutopilotDeps = {
    now: () => now,
    sleep: async (ms) => {
      now += Math.ceil(ms / 1000);
    },
    post: async () => (calls.push("post"), { jobId: 3, scoreDl: posted.scoreDl }),
    getJob: async (): Promise<JobView> => {
      const done = doneAfterPay !== false && paidAt !== null && now >= paidAt + 3;
      return { ...FULL_JOB, jobId: 3, scoreDl: posted.scoreDl, state: done ? "Done" : paidAt !== null ? "Printing" : "Scoring" };
    },
    finalize: async () => (calls.push("finalize"), { winner: "0x00000000000000000000000000000000000000d3" }),
    quotes: async () => (calls.push("quotes"), quoted ?? [SIM_REFUSED, MILL_OK]),
    pay: async (_id, m) => {
      calls.push(`pay:${m}`);
      paidAt = now;
      return bought(m);
    },
    ...over,
  };
  return { deps, calls, clock: () => now };
}

describe("AutopilotRunner: post, wait, finalize, quote, pay the cheapest VERIFIED quote", () => {
  it("runs the whole cycle and pays the honest manufacturer, not the cheaper cheater", async () => {
    const w = world();
    const runner = new AutopilotRunner();
    const { done } = runner.start(PARAMS, w.deps);
    const run = await done;
    expect(w.calls).toEqual(["post", "finalize", "quotes", "pay:mill.fabswarm.eth"]);
    expect(run.status).toBe("done");
    expect(run.jobId).toBe(3);
    const text = run.steps.map((s) => s.text).join("\n");
    expect(text).toMatch(/posted job 3/i);
    expect(text).toMatch(/sim\.fabswarm\.eth.*REFUSED \(AMOUNT\)/);
    expect(text).toMatch(/Paid 0\.6764 HBAR to mill\.fabswarm\.eth.*L-7/);
    expect(text).toMatch(/print done/i);
    expect(run.steps.find((s) => /REFUSED/.test(s.text))?.tone).toBe("bad");
  });

  it("waits for the score window to close before finalizing (the board refuses earlier)", async () => {
    const w = world();
    let finalizedAt = 0;
    w.deps.finalize = async () => ((finalizedAt = w.clock()), { winner: "w" });
    await new AutopilotRunner().start(PARAMS, w.deps).done;
    expect(finalizedAt).toBeGreaterThanOrEqual(T0 + 180);
  });

  it("start returns at once, with the run already 'running'", async () => {
    const w = world();
    const runner = new AutopilotRunner();
    const { state, done } = runner.start(PARAMS, w.deps);
    expect(state.status).toBe("running");
    expect(runner.current()?.status).toBe("running");
    await done;
    expect(runner.current()?.status).toBe("done");
  });

  it("picks the cheaper of two verified quotes", async () => {
    const w = world({ quoted: [MILL_OK, q("b.fabswarm.eth", "60000000", true, 60000000)] });
    await new AutopilotRunner().start(PARAMS, w.deps).done;
    expect(w.calls).toContain("pay:b.fabswarm.eth");
  });

  it("pays nothing when no quote verified, and says so", async () => {
    const w = world({ quoted: [SIM_REFUSED] });
    const run = await new AutopilotRunner().start(PARAMS, w.deps).done;
    expect(w.calls.some((c) => c.startsWith("pay"))).toBe(false);
    expect(run.status).toBe("done");
    expect(run.steps.at(-1)?.text).toMatch(/nothing was paid/i);
  });

  it("stops with the board's own message when nobody passed, instead of pretending", async () => {
    const w = world({ finalize: async () => { throw new Error("NO_PASS"); } });
    const run = await new AutopilotRunner().start(PARAMS, w.deps).done;
    expect(run.status).toBe("stopped");
    expect(run.steps.at(-1)?.text).toContain("NO_PASS");
    expect(w.calls).not.toContain("quotes");
  });

  it("a budget refusal fails the run and is shown verbatim", async () => {
    const msg = "Budget refused the print of job 3: 0.6764 HBAR would take today's spending over the daily limit. Do not pay. Stop and ask the human.";
    const w = world({ pay: async () => { throw new BudgetError("PER_DAY", msg); } });
    const run = await new AutopilotRunner().start(PARAMS, w.deps).done;
    expect(run.status).toBe("failed");
    expect(run.steps.at(-1)).toMatchObject({ text: msg, tone: "bad" });
  });

  it("fails cleanly, with the message only, when posting fails", async () => {
    const w = world({ post: async () => { throw new Error("invalid draft: parts: required"); } });
    const run = await new AutopilotRunner().start(PARAMS, w.deps).done;
    expect(run.status).toBe("failed");
    expect(run.jobId).toBeNull();
    expect(JSON.stringify(run)).not.toMatch(/\bat \w+.*\.ts:\d+/); // no stack
  });

  it("only one run at a time: a second start is refused while the first is running, and allowed after", async () => {
    const w = world();
    const runner = new AutopilotRunner();
    const first = runner.start(PARAMS, w.deps);
    expect(() => runner.start(PARAMS, world().deps)).toThrow(AutopilotBusy);
    await first.done;
    const second = runner.start(PARAMS, world().deps);
    expect((await second.done).status).toBe("done");
    expect(second.state.id).toBeGreaterThan(first.state.id);
  });

  it("two starts in the same tick: exactly one runs", async () => {
    const runner = new AutopilotRunner();
    const results = await Promise.allSettled([
      Promise.resolve().then(() => runner.start(PARAMS, world().deps).done),
      Promise.resolve().then(() => runner.start(PARAMS, world().deps).done),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("stop() ends the run between steps and nothing more is called", async () => {
    const w = world();
    const runner = new AutopilotRunner();
    const origSleep = w.deps.sleep;
    w.deps.sleep = async (ms) => {
      runner.stop();
      await origSleep(ms);
    };
    const run = await runner.start(PARAMS, w.deps).done;
    expect(run.status).toBe("stopped");
    expect(w.calls).toEqual(["post"]);
  });

  it("gives up waiting for the print after two minutes, and says the print keeps going", async () => {
    const w = world({ doneAfterPay: false });
    const run = await new AutopilotRunner().start(PARAMS, w.deps).done;
    expect(run.status).toBe("done");
    expect(run.steps.at(-1)?.text).toMatch(/not finished after 2 minutes/);
  });

  it("timestamps every step with the clock it was given", async () => {
    const run = await new AutopilotRunner().start(PARAMS, world().deps).done;
    expect(run.steps[0]!.at).toBe(T0);
    expect(run.steps.every((s, i, a) => i === 0 || s.at >= a[i - 1]!.at)).toBe(true);
    expect(run.endedAt).not.toBeNull();
  });
});
