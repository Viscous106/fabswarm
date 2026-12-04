// A kit stand-in for the control service: records every call, so a test can prove a refused request never reached it.
import type { PrintPurchase, QuoteEntry } from "@fabswarm/agent-kit";
import { DEFAULT_POLICY } from "@fabswarm/agent-kit";
import type { Draft, Hex, JobView } from "@fabswarm/core";
import type { Kit } from "../../lib/control/service.ts";
import { FRESH_JOB, T0 } from "./jobs.ts";

export const LIBRARY = `0x${"cd".repeat(32)}` as Hex;

export function fakeKit(over: Partial<Kit> = {}, job: JobView = { ...FRESH_JOB, jobId: 7, commitDl: T0 + 60, revealDl: T0 + 120, scoreDl: T0 + 180 }): Kit & { calls: string[] } {
  const calls: string[] = [];
  const kit: Kit & { calls: string[] } = {
    calls,
    clientAddress: "0x00000000000000000000000000000000000000c1",
    async snapshot() {
      return { policy: DEFAULT_POLICY, spentToday: 0, remainingToday: DEFAULT_POLICY.maxPerDay, unresolved: [], home: "/tmp/kit-home", fault: null, library: LIBRARY };
    },
    async postJob(draft: Draft, bounty: number, minutes: number) {
      calls.push(`postJob:${draft.title}:${bounty}:${minutes}`);
      return { jobId: 7, txRef: "L-1", commitDl: T0 + 60, revealDl: T0 + 120, scoreDl: T0 + 180 };
    },
    async getJob() {
      calls.push("getJob");
      return job;
    },
    async finalize(jobId) {
      calls.push(`finalize:${jobId}`);
      return { winner: "0x00000000000000000000000000000000000000d3", txRef: "E-9" };
    },
    async refund(jobId) {
      calls.push(`refund:${jobId}`);
      return { txRef: "E-10" };
    },
    async getQuotes(jobId): Promise<QuoteEntry[]> {
      calls.push(`quotes:${jobId}`);
      return [
        { manufacturer: "sim.fabswarm.eth", amount: "54348000", req: null, verdict: { ok: false, expected: 38820000, reasons: ["AMOUNT"], issues: [] } as QuoteEntry["verdict"] },
        { manufacturer: "mill.fabswarm.eth", amount: "67640000", req: null, verdict: { ok: true, expected: 67640000, reasons: [], issues: [] } as QuoteEntry["verdict"] },
      ];
    },
    async payAndPrint(jobId, manufacturer): Promise<PrintPurchase> {
      calls.push(`pay:${jobId}:${manufacturer}`);
      return { jobId, manufacturer, amount: 67640000, paymentRef: "L-42", transactionId: "L-42", status: "printing", printStatusLink: "http://api/jobs/7", manifestHash: null, resumed: false };
    },
    ...over,
  };
  return kit;
}
