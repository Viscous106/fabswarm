// The designer agent's loop. Each poll it looks at every job on the board and does the next step it owes:
//   job in its commit phase, not committed by me   → design a layout locally (never paying), commit its hash
//   committed, reveal phase, not revealed          → reveal the layout (uploads the bytes)
//   revealed, not scored                           → pay the verifier for the score (at most 3 attempts)
// Reveals and verifications go first: a long design must never make a deadline slip. A designer only ever pays for a
// board its own local `verify` already passed, so the fee is not wasted on a layout that will fail.
import { join } from "node:path";
import * as agentKit from "@fabswarm/agent-kit";
import type { KitCtx } from "@fabswarm/agent-kit";
import type { Address, Draft, JobView, Report, Rules } from "@fabswarm/core";
import type { RunOptions, RunResult } from "@fabswarm/pipeline-client";
import type { LlmConfig } from "./llm.ts";
import { designOnce, type Designed, type DesignOptions, type Strategy } from "./strategies.ts";

export const MAX_VERIFY_TRIES = 3;

export interface Kit {
  getJob: typeof agentKit.getJob;
  commitLayout: typeof agentKit.commitLayout;
  revealLayout: typeof agentKit.revealLayout;
  requestVerification: typeof agentKit.requestVerification;
}

export interface RunnerOptions {
  ctx: Pick<KitCtx, "account" | "ports"> & Partial<KitCtx>;
  strategy: Strategy;
  runPipeline: (args: string[], opts: RunOptions) => Promise<RunResult>;
  image: string;
  workRoot: string; // each job is designed in <workRoot>/job-<id>
  llm?: LlmConfig;
  log?: (line: string) => void;
  kit?: Kit;
  design?: (strategy: Strategy, draft: Draft, rules: Rules, workdir: string, o: DesignOptions) => Promise<Designed | null>;
  // Cost cap: at most this many new designs start in any rolling hour (each llm design is up to MAX_TRIES paid model
  // requests). A job over the cap is not dropped: it waits for the next poll with room, while its commit phase lasts.
  maxDesignsPerHour?: number;
  now?: () => number; // ms clock, for tests
}

export interface TickSummary {
  committed: number[];
  revealed: number[];
  verified: number[];
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function createRunner(o: RunnerOptions) {
  const kit: Kit = o.kit ?? agentKit;
  const design = o.design ?? designOnce;
  const log = o.log ?? ((l: string) => console.log(l));
  const ctx = o.ctx as KitCtx;
  const me = ctx.account.address.toLowerCase() as Address;
  const attempted = new Set<number>(); // jobs already designed (or tried): a design is never redone, whatever the outcome
  const verifyTries = new Map<number, number>();
  const now = o.now ?? Date.now;
  const started: number[] = []; // when each design was queued, for the hourly cap
  const capLogged = new Set<number>();
  const HOUR = 3_600_000;
  function underCap(): boolean {
    if (o.maxDesignsPerHour === undefined) return true;
    while (started.length && started[0]! <= now() - HOUR) started.shift();
    return started.length < o.maxDesignsPerHour;
  }

  async function guarded(what: string, fn: () => Promise<void>): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (e) {
      log(`${what}: ${(e as Error).message}`);
      return false;
    }
  }

  // Designs run one at a time, in the background of the poll loop, so a long design never delays a reveal or a payment.
  let queue: Promise<void> = Promise.resolve();
  const idle = () => queue;

  async function tick(opts: { background?: boolean } = {}): Promise<TickSummary> {
    const out: TickSummary = { committed: [], revealed: [], verified: [] };
    const jobs: JobView[] = await ctx.ports.board.listJobs();
    const committedByMe = (j: JobView) => j.commits.some((c) => same(c, me));

    for (const j of jobs.filter((x) => committedByMe(x) && (x.state === "Reveal" || x.state === "Scoring"))) {
      const revealed = j.reveals.some((r) => same(r.designer, me));
      const scored = j.scores.some((s) => same(s.designer, me));
      if (!revealed && j.state === "Reveal") {
        if (await guarded(`job ${j.jobId}: reveal`, async () => void (await kit.revealLayout(ctx, j.jobId)))) {
          out.revealed.push(j.jobId);
          log(`job ${j.jobId}: revealed`);
        }
      } else if (revealed && !scored) {
        const n = verifyTries.get(j.jobId) ?? 0;
        if (n >= MAX_VERIFY_TRIES) {
          if (n === MAX_VERIFY_TRIES) log(`job ${j.jobId}: giving up on verification after ${n} attempts`), verifyTries.set(j.jobId, n + 1);
          continue;
        }
        verifyTries.set(j.jobId, n + 1);
        if (await guarded(`job ${j.jobId}: verification`, async () => void (await kit.requestVerification(ctx, j.jobId)))) {
          out.verified.push(j.jobId);
          log(`job ${j.jobId}: verified and scored`);
        }
      }
    }

    for (const j of jobs.filter((x) => x.state === "Commit" && !committedByMe(x) && !attempted.has(x.jobId))) {
      if (!underCap()) {
        if (!capLogged.has(j.jobId)) capLogged.add(j.jobId), log(`job ${j.jobId}: waiting, the cap of ${o.maxDesignsPerHour} designs per hour is reached`);
        continue;
      }
      started.push(now());
      attempted.add(j.jobId);
      queue = queue.then(async () => {
        let loaded: Awaited<ReturnType<Kit["getJob"]>>;
        try {
          loaded = await kit.getJob(ctx, j.jobId);
        } catch (e) {
          attempted.delete(j.jobId); // a transient read error must not drop the job: the next poll tries again
          return void log(`job ${j.jobId}: ${(e as Error).message}`);
        }
        await guarded(`job ${j.jobId}`, async () => {
          const result = await design(o.strategy, loaded.draft, loaded.rules, join(o.workRoot, `job-${j.jobId}`), {
            runPipeline: o.runPipeline, image: o.image, jobId: j.jobId, designer: me, ...(o.llm ? { llm: o.llm } : {}),
          });
          if (!result) return void log(`job ${j.jobId}: no passing layout from ${o.strategy}`);
          await kit.commitLayout(ctx, j.jobId, result.layoutPath);
          out.committed.push(j.jobId);
          log(`job ${j.jobId}: committed a layout of ${result.report.features?.areaMm2 ?? "?"} mm2`);
        });
      });
    }
    if (!opts.background) await queue;
    return out;
  }

  async function loop(l: { signal: AbortSignal; pollMs: number; sleep?: (ms: number) => Promise<void> }): Promise<void> {
    const sleep =
      l.sleep ??
      ((ms: number) => new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        l.signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
      }));
    while (!l.signal.aborted) {
      try {
        await runner.tick({ background: true });
      } catch (e) {
        log(`poll failed: ${(e as Error).message}`);
      }
      if (l.signal.aborted) break;
      await sleep(l.pollMs);
    }
  }

  const runner = { tick, loop, idle };
  return runner;
}
