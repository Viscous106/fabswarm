import { describe, expect, it } from "vitest";
import { phases } from "../lib/phases.ts";
import { FRESH_JOB, FULL_JOB, REFUNDED_JOB, T0 } from "./fixtures/jobs.ts";

describe("phases: the job's states from HLD 6.9 as a strip", () => {
  it("shows a job in its commit window: commit is current, the rest upcoming, with the deadlines", () => {
    expect(phases(FRESH_JOB)).toEqual([
      { name: "Commit", closes: T0 + 210, status: "current" },
      { name: "Reveal", closes: T0 + 220, status: "upcoming" },
      { name: "Scoring", closes: T0 + 230, status: "upcoming" },
      { name: "Finalized", closes: null, status: "upcoming" },
      { name: "Printing", closes: null, status: "upcoming" },
      { name: "Done", closes: null, status: "upcoming" },
    ]);
  });

  it("marks everything before the current state as passed", () => {
    const reveal = phases({ ...FRESH_JOB, state: "Reveal" });
    expect(reveal.map((p) => p.status)).toEqual(["passed", "current", "upcoming", "upcoming", "upcoming", "upcoming"]);
    const scoring = phases({ ...FRESH_JOB, state: "Scoring" });
    expect(scoring.map((p) => p.status)).toEqual(["passed", "passed", "current", "upcoming", "upcoming", "upcoming"]);
  });

  it("a finished job has Done as the current phase and all before it passed", () => {
    expect(phases(FULL_JOB).map((p) => p.status)).toEqual(["passed", "passed", "passed", "passed", "passed", "current"]);
  });

  it("a printing job", () => {
    expect(phases({ ...FULL_JOB, state: "Printing" }).map((p) => p.status)).toEqual(["passed", "passed", "passed", "passed", "current", "upcoming"]);
  });

  it("a refunded job ends at Refunded and has no print phases", () => {
    expect(phases(REFUNDED_JOB).map((p) => `${p.name}:${p.status}`)).toEqual([
      "Commit:passed",
      "Reveal:passed",
      "Scoring:passed",
      "Refunded:current",
    ]);
  });
});
