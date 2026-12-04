// Two jobs the way GET /jobs/:id serves them: job 1 went through the whole cycle (3 designers, a winner, a print),
// job 2 had no passing layout and was refunded.
import type { JobView } from "@fabswarm/core";
import {
  CLIENT, D1, D2, D3, DRAFT_HASH, LAYOUT_D1, LAYOUT_D2, LAYOUT_D3, MILL, PHOTO_HASH, REPORT_D1, REPORT_D2, REPORT_D3, RULES_HASH,
} from "./addresses.ts";

export const T0 = 1796133600; // 2026-12-01 14:00:00 UTC

export const FULL_JOB: JobView = {
  jobId: 1,
  client: CLIENT,
  bounty: 500_000_000,
  draftHash: DRAFT_HASH,
  rulesHash: RULES_HASH,
  commitDl: T0 + 10,
  revealDl: T0 + 20,
  scoreDl: T0 + 30,
  state: "Done",
  commits: [D1, D2, D3],
  reveals: [
    { designer: D1, layoutHash: LAYOUT_D1, order: 1 },
    { designer: D2, layoutHash: LAYOUT_D2, order: 2 },
    { designer: D3, layoutHash: LAYOUT_D3, order: 3 },
  ],
  scores: [
    { designer: D1, pass: true, areaMm2: 1560, reportHash: REPORT_D1 },
    { designer: D2, pass: true, areaMm2: 1104, reportHash: REPORT_D2 },
    { designer: D3, pass: true, areaMm2: 812, reportHash: REPORT_D3 },
  ],
  winner: D3,
  prints: [
    { type: "PrintStarted", manufacturer: MILL, ref: "L-7" },
    { type: "PrintDone", manufacturer: MILL, ref: PHOTO_HASH },
  ],
};

export const REFUNDED_JOB: JobView = {
  jobId: 2,
  client: CLIENT,
  bounty: 200_000_000,
  draftHash: DRAFT_HASH,
  rulesHash: RULES_HASH,
  commitDl: T0 + 110,
  revealDl: T0 + 120,
  scoreDl: T0 + 130,
  state: "Refunded",
  commits: [D1],
  reveals: [{ designer: D1, layoutHash: LAYOUT_D1, order: 1 }],
  scores: [{ designer: D1, pass: false, areaMm2: 1500, reportHash: REPORT_D1 }],
  winner: null,
  prints: [],
};

// A job nobody has touched yet.
export const FRESH_JOB: JobView = {
  jobId: 3,
  client: CLIENT,
  bounty: 100_000_000,
  draftHash: DRAFT_HASH,
  rulesHash: RULES_HASH,
  commitDl: T0 + 210,
  revealDl: T0 + 220,
  scoreDl: T0 + 230,
  state: "Commit",
  commits: [],
  reveals: [],
  scores: [],
  winner: null,
  prints: [],
};
