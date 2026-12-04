// The event log for the two jobs in jobs.ts, in the order the API appends them. Note the API appends a job's
// Payment (bounty, award, refund) BEFORE the JobPosted / Finalized / Refunded event of the same call.
import type { BoardEvent, BoardEventType } from "@fabswarm/core";
import {
  CLIENT, D1, D2, D3, DRAFT_HASH, LAYOUT_D1, LAYOUT_D2, LAYOUT_D3, MILL, PHOTO_HASH, REPORT_D1, REPORT_D2, REPORT_D3, RULES_HASH,
  SIGNATURE_MILL, SIGNATURE_SIM, SIM, VERIFIER,
} from "./addresses.ts";
import { T0 } from "./jobs.ts";

let seq = 0;
function ev(type: BoardEventType, jobId: number, dt: number, data: Record<string, unknown>): BoardEvent {
  seq += 1;
  return { seq, type, jobId, data, ts: T0 + dt };
}
const pay = (jobId: number, dt: number, txId: string, from: string, to: string, amount: number, reason: string) =>
  ev("Payment", jobId, dt, { txId, from, to, amount, reason, memo: jobId > 0 ? { jobId } : null });

export const EVENTS: BoardEvent[] = [
  pay(0, -60, "L-1", "faucet", CLIENT, 2_000_000_000, "faucet"),
  // job 1
  pay(1, 0, "L-2", CLIENT, "escrow:job:1", 500_000_000, "bounty"),
  ev("JobPosted", 1, 0, {
    client: CLIENT, bounty: 500_000_000, draftHash: DRAFT_HASH, rulesHash: RULES_HASH, commitDl: T0 + 10, revealDl: T0 + 20, scoreDl: T0 + 30,
  }),
  ev("Committed", 1, 2, { designer: D1, commitment: `0x${"c1".repeat(32)}` }),
  ev("Committed", 1, 3, { designer: D2, commitment: `0x${"c2".repeat(32)}` }),
  ev("Committed", 1, 4, { designer: D3, commitment: `0x${"c3".repeat(32)}` }),
  ev("Revealed", 1, 11, { designer: D1, layoutHash: LAYOUT_D1, order: 1 }),
  ev("Revealed", 1, 12, { designer: D2, layoutHash: LAYOUT_D2, order: 2 }),
  ev("Revealed", 1, 13, { designer: D3, layoutHash: LAYOUT_D3, order: 3 }),
  pay(1, 14, "L-3", D1, VERIFIER, 10_000_000, "402-payment"),
  ev("Scored", 1, 15, { designer: D1, pass: true, areaMm2: 1560, reportHash: REPORT_D1 }),
  pay(1, 16, "L-4", D2, VERIFIER, 10_000_000, "402-payment"),
  ev("Scored", 1, 17, { designer: D2, pass: true, areaMm2: 1104, reportHash: REPORT_D2 }),
  pay(1, 18, "L-5", D3, VERIFIER, 10_000_000, "402-payment"),
  ev("Scored", 1, 19, { designer: D3, pass: true, areaMm2: 812, reportHash: REPORT_D3 }),
  pay(1, 31, "L-6", "escrow:job:1", D3, 500_000_000, "award"),
  ev("Finalized", 1, 31, { winner: D3, bounty: 500_000_000, caller: CLIENT }),
  ev("QuoteLog", 1, 40, {
    jobId: 1, manufacturer: "sim.fabswarm.eth", ok: false, amount: "54348000", expected: 38_820_000, reasons: ["AMOUNT"], signer: CLIENT,
    ts: T0 + 40, signature: SIGNATURE_SIM,
  }),
  ev("QuoteLog", 1, 41, {
    jobId: 1, manufacturer: "mill.fabswarm.eth", ok: true, amount: "67640000", expected: 67_640_000, reasons: [], signer: CLIENT,
    ts: T0 + 41, signature: SIGNATURE_MILL,
  }),
  pay(1, 42, "L-7", CLIENT, MILL, 67_640_000, "402-payment"),
  ev("PrintStarted", 1, 43, { manufacturer: MILL, paymentRef: "L-7" }),
  ev("PrintDone", 1, 90, { manufacturer: MILL, photoHash: PHOTO_HASH }),
  // job 2: nobody passed
  pay(2, 100, "L-8", CLIENT, "escrow:job:2", 200_000_000, "bounty"),
  ev("JobPosted", 2, 100, {
    client: CLIENT, bounty: 200_000_000, draftHash: DRAFT_HASH, rulesHash: RULES_HASH, commitDl: T0 + 110, revealDl: T0 + 120, scoreDl: T0 + 130,
  }),
  ev("Committed", 2, 102, { designer: D1, commitment: `0x${"c1".repeat(32)}` }),
  ev("Revealed", 2, 111, { designer: D1, layoutHash: LAYOUT_D1, order: 1 }),
  pay(2, 112, "L-9", D1, VERIFIER, 10_000_000, "402-payment"),
  ev("Scored", 2, 113, { designer: D1, pass: false, areaMm2: 1500, reportHash: REPORT_D1 }),
  pay(2, 131, "L-10", "escrow:job:2", CLIENT, 200_000_000, "refund"),
  ev("Refunded", 2, 131, { client: CLIENT, bounty: 200_000_000, caller: CLIENT }),
];

export const eventsOf = (jobId: number): BoardEvent[] => EVENTS.filter((e) => e.jobId === jobId);
