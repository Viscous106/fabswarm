// The job's windows against the clock. The board only changes a job's state on events and when asked, so the
// stage here follows the clock itself: a job still marked "Commit" is in its reveal window once commitDl has passed.
// The countdown runs in the browser from the server's clock (clockOffsetMs), never from the browser's own.
import type { JobView } from "@fabswarm/core";

export type Stage = "commit" | "reveal" | "scoring" | "closed" | "settled";

export interface JobClock {
  stage: Stage;
  label: string; // what the countdown counts to, e.g. "Commit window closes in"
  deadline: number | null; // unix seconds of the window now running
  secondsLeft: number | null;
  windowSeconds: number | null; // length of that window, when it is known (for a progress bar)
  canFinalize: boolean; // the score window has closed and a layout passed
  canRefund: boolean; // the score window has closed and no layout passed
}

export function countdownText(seconds: number): string {
  if (!Number.isFinite(seconds)) return "–";
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

// Whole seconds until `deadline`, rounded up: it reads 0:00 only once the deadline has really passed.
export function secondsLeft(deadline: number, nowMs: number): number {
  return Math.ceil(deadline - nowMs / 1000);
}

// How far the server's clock is ahead of the browser's, measured when the page was rendered.
export const clockOffsetMs = (serverNowSeconds: number, browserNowMs: number): number => serverNowSeconds * 1000 - browserNowMs;

export function jobClock(job: JobView, nowSec: number, opts: { postedAt?: number } = {}): JobClock {
  if (job.state === "Finalized" || job.state === "Printing" || job.state === "Done" || job.state === "Refunded") {
    return { stage: "settled", label: "Settled", deadline: null, secondsLeft: null, windowSeconds: null, canFinalize: false, canRefund: false };
  }
  const run = (stage: Stage, label: string, deadline: number, start: number | undefined): JobClock => ({
    stage, label, deadline, secondsLeft: Math.max(0, deadline - nowSec), windowSeconds: start === undefined ? null : deadline - start, canFinalize: false, canRefund: false,
  });
  if (nowSec < job.commitDl) return run("commit", "Commit window closes in", job.commitDl, opts.postedAt);
  if (nowSec < job.revealDl) return run("reveal", "Reveal window closes in", job.revealDl, job.commitDl);
  if (nowSec < job.scoreDl) return run("scoring", "Score window closes in", job.scoreDl, job.revealDl);
  const passed = job.scores.some((s) => s.pass);
  return { stage: "closed", label: "Score window closed", deadline: job.scoreDl, secondsLeft: 0, windowSeconds: job.scoreDl - job.revealDl, canFinalize: passed, canRefund: !passed };
}
