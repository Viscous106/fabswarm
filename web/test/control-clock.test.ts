import { describe, expect, it } from "vitest";
import { clockOffsetMs, countdownText, jobClock, secondsLeft } from "../lib/control/clock.ts";
import { FRESH_JOB, FULL_JOB, REFUNDED_JOB, T0 } from "./fixtures/jobs.ts";

// FRESH_JOB: commit T0+210, reveal T0+220, score T0+230, state Commit, no scores.
const job = FRESH_JOB;
const scored = (pass: boolean) => ({ ...job, state: "Scoring" as const, scores: [{ designer: FULL_JOB.scores[0]!.designer, pass, areaMm2: 100, reportHash: FULL_JOB.scores[0]!.reportHash }] });

describe("countdownText", () => {
  it.each([[0, "0:00"], [5, "0:05"], [59, "0:59"], [60, "1:00"], [61, "1:01"], [3599, "59:59"], [3600, "1:00:00"], [3725, "1:02:05"], [-3, "0:00"], [Number.NaN, "–"]])("%s -> %s", (s, want) => {
    expect(countdownText(s)).toBe(want);
  });
});

describe("secondsLeft: the client-side timer, from the server's clock", () => {
  it("rounds up, so the timer reads 0:00 only when the deadline has passed", () => {
    expect(secondsLeft(100, 99_000)).toBe(1);
    expect(secondsLeft(100, 99_001)).toBe(1);
    expect(secondsLeft(100, 99_999)).toBe(1);
    expect(secondsLeft(100, 100_000)).toBe(0);
    expect(secondsLeft(100, 105_000)).toBe(-5);
  });
  it("clockOffsetMs makes the browser follow the server's clock, whatever the browser's own is", () => {
    const serverNow = 1_000_000; // seconds, as the server rendered
    const browserNowAtRender = 5_000_000_000; // a wrong clock
    const offset = clockOffsetMs(serverNow, browserNowAtRender);
    expect(secondsLeft(serverNow + 90, browserNowAtRender + offset)).toBe(90);
    expect(secondsLeft(serverNow + 90, browserNowAtRender + 30_000 + offset)).toBe(60);
  });
});

describe("jobClock: which window the job is in, how long it has, and what may be done now", () => {
  it("commit window: counting down to the commit deadline, nothing to do", () => {
    const c = jobClock(job, T0 + 200);
    expect(c).toMatchObject({ stage: "commit", deadline: T0 + 210, secondsLeft: 10, canFinalize: false, canRefund: false });
    expect(c.label).toMatch(/commit/i);
    expect(c.windowSeconds).toBeNull(); // the commit window starts when the job was posted: pass postedAt
  });

  it("the stage follows the clock even though the job's own state has not changed yet", () => {
    expect(jobClock(job, T0 + 215)).toMatchObject({ stage: "reveal", deadline: T0 + 220, secondsLeft: 5 });
    expect(jobClock(job, T0 + 225)).toMatchObject({ stage: "scoring", deadline: T0 + 230, secondsLeft: 5, canFinalize: false });
  });

  it("the commit window's start is when the job was posted, so it has no fixed length: windowSeconds is null for it unless given", () => {
    expect(jobClock(job, T0 + 200, { postedAt: T0 + 150 }).windowSeconds).toBe(60);
  });

  it("exactly at the score deadline the window is closed (the board allows finalize at now >= scoreDl)", () => {
    expect(jobClock(scored(true), T0 + 229).canFinalize).toBe(false);
    expect(jobClock(scored(true), T0 + 230)).toMatchObject({ stage: "closed", canFinalize: true, canRefund: false, secondsLeft: 0 });
  });

  it("closed with no passing board: the bounty can be refunded, not finalized", () => {
    expect(jobClock(scored(false), T0 + 240)).toMatchObject({ stage: "closed", canFinalize: false, canRefund: true });
    expect(jobClock(job, T0 + 240)).toMatchObject({ stage: "closed", canFinalize: false, canRefund: true });
  });

  it("a settled job has no countdown and nothing to finalize", () => {
    expect(jobClock(FULL_JOB, T0 + 9999)).toMatchObject({ stage: "settled", deadline: null, secondsLeft: null, canFinalize: false, canRefund: false });
    expect(jobClock({ ...FULL_JOB, state: "Finalized" }, T0 + 9999).stage).toBe("settled");
    expect(jobClock(REFUNDED_JOB, T0 + 9999).stage).toBe("settled");
  });
});
