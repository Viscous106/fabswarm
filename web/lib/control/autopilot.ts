// The autopilot: the same cycle as scripts/src/autopilot.ts, run server-side as a background task the page watches.
//   post a job -> wait for the designers and the verifier -> finalize -> ask every manufacturer for a quote and recompute
//   each -> pay the cheapest quote that VERIFIED -> follow the print to Done.
// It goes through the kit only (the deps are the kit's client functions), so the budget guard and "never pay an
// unverified quote" apply exactly as they do to an agent. One run at a time. Every step is kept for the page.
import type { PrintPurchase, QuoteEntry } from "@fabswarm/agent-kit";
import type { JobView } from "@fabswarm/core";
import { formatHbar } from "../money.ts";
import { chooseQuote, summarizeQuotes } from "./quoteTable.ts";

export interface AutopilotParams {
  preset: string;
  bountyTinybar: number;
  windowMinutes: number;
}

export interface AutopilotDeps {
  now(): number; // unix seconds
  sleep(ms: number): Promise<void>;
  post(p: AutopilotParams): Promise<{ jobId: number; scoreDl: number }>;
  getJob(jobId: number): Promise<JobView>;
  finalize(jobId: number): Promise<{ winner: string | null }>;
  quotes(jobId: number): Promise<QuoteEntry[]>;
  pay(jobId: number, manufacturer: string): Promise<PrintPurchase>;
  // Optional follow-ups (escrow / ratings): each answers like a panel action; a refusal is reported and the run still ends "done".
  release?(jobId: number): Promise<{ ok: boolean; message: string }>;
  rate?(jobId: number, manufacturer: string, manufacturerScore: number, designerScore: number): Promise<{ ok: boolean; message: string; lines?: string[] }>;
}

export type RunStatus = "running" | "done" | "stopped" | "failed";

export interface RunStep {
  at: number;
  text: string;
  tone: "info" | "ok" | "bad";
}

export interface RunState {
  id: number;
  params: AutopilotParams;
  status: RunStatus;
  jobId: number | null;
  steps: RunStep[];
  startedAt: number;
  endedAt: number | null;
}

export class AutopilotBusy extends Error {
  constructor() {
    super("The autopilot is already running. Only one run at a time: wait for it to finish or stop it.");
  }
}

class Stopped extends Error {}

const PRINT_WAIT_SECONDS = 120;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class AutopilotRunner {
  private run: RunState | null = null;
  private stopRequested = false;
  private nextId = 1;

  current(): RunState | null {
    return this.run;
  }

  stop(): boolean {
    if (this.run?.status !== "running") return false;
    this.stopRequested = true;
    return true;
  }

  // Returns at once. `done` settles with the final state and never rejects.
  start(params: AutopilotParams, deps: AutopilotDeps): { state: RunState; done: Promise<RunState> } {
    if (this.run?.status === "running") throw new AutopilotBusy();
    const run: RunState = { id: this.nextId++, params, status: "running", jobId: null, steps: [], startedAt: deps.now(), endedAt: null };
    this.run = run;
    this.stopRequested = false;
    const done = this.execute(run, deps).then(() => run);
    return { state: run, done };
  }

  private async execute(run: RunState, deps: AutopilotDeps): Promise<void> {
    const say = (text: string, tone: RunStep["tone"] = "info") => void run.steps.push({ at: deps.now(), text, tone });
    const check = () => {
      if (this.stopRequested) throw new Stopped();
    };
    const wait = async (ms: number) => {
      await deps.sleep(ms);
      check();
    };
    try {
      const { bountyTinybar: bounty, windowMinutes: m } = run.params;
      say(`Posting a job for ${formatHbar(bounty)} HBAR, with ${m} min each to commit, reveal and be scored.`);
      check();
      const posted = await deps.post(run.params);
      run.jobId = posted.jobId;
      say(`Posted job ${posted.jobId}. Designers have ${m} min to commit.`, "ok");

      let seen = "";
      for (let i = 0; deps.now() <= posted.scoreDl; i++) {
        if (i % 5 === 0) {
          const j = await deps.getJob(posted.jobId);
          const progress = `${j.commits.length} committed, ${j.reveals.length} revealed, ${j.scores.length} scored`;
          if (progress !== seen) {
            seen = progress;
            say(`Designers so far: ${progress}.`);
          }
        }
        await wait(1000);
      }
      check();
      say("The score window closed. Finalizing.");
      let winner: string | null;
      try {
        ({ winner } = await deps.finalize(posted.jobId));
      } catch (e) {
        run.status = "stopped";
        say(`The board refused to finalize: ${errMsg(e)}. If no layout passed, use "Refund bounty" on the job.`, "bad");
        return;
      }
      if (!winner) {
        run.status = "stopped";
        say("No passing board: nothing to print. The bounty can be refunded on the job.", "bad");
        return;
      }
      say(`Finalized. Winner ${winner}.`, "ok");
      check();

      const quotes = await deps.quotes(posted.jobId);
      for (const [i, line] of summarizeQuotes(quotes).entries()) say(line, quotes[i]?.verdict?.ok === true ? "ok" : quotes[i]?.verdict ? "bad" : "info");
      check();
      const pick = chooseQuote(quotes);
      if (!pick) {
        say("No manufacturer's quote verified: nothing was paid.", "bad");
        run.status = "done";
        return;
      }
      say(`Paying the cheapest verified quote: ${pick.manufacturer}.`);
      const bought = await deps.pay(posted.jobId, pick.manufacturer);
      say(`Paid ${formatHbar(bought.amount)} HBAR to ${pick.manufacturer} (payment ${bought.paymentRef}); print status: ${bought.status}.`, "ok");

      const until = deps.now() + PRINT_WAIT_SECONDS;
      let done = false;
      while (deps.now() < until && !done) {
        done = (await deps.getJob(posted.jobId)).state === "Done";
        if (!done) await wait(1000);
      }
      say(done ? "Print done." : "The print has not finished after 2 minutes; it keeps running on the manufacturer.", done ? "ok" : "info");
      // escrow: the money moves to the manufacturer only now; ratings: what the next client's choice reads
      if (done && deps.release) {
        const rel = await deps.release(posted.jobId);
        say(rel.ok ? rel.message : `Payment not released: ${rel.message}`, rel.ok ? "ok" : "info");
      }
      if (deps.rate) {
        const rated = await deps.rate(posted.jobId, pick.manufacturer, done ? 5 : 2, 5);
        say(rated.ok ? `${rated.message} ${(rated.lines ?? []).join(" | ")}` : `Not rated: ${rated.message}`, rated.ok ? "ok" : "info");
      }
      run.status = "done";
    } catch (e) {
      if (e instanceof Stopped) {
        run.status = "stopped";
        say("Stopped by the owner. Nothing further was done.");
      } else {
        run.status = "failed";
        say(errMsg(e), "bad");
      }
    } finally {
      run.endedAt = deps.now();
    }
  }
}
