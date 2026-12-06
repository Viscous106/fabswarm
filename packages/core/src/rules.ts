// Job rules = the strictest of every listed manufacturer's rules plus the draft's own size limits (HLD §6.2),
// so any of those manufacturers can make the winning board. These are the only rules the verifier uses.
// A spec the draft declares (limits.layers, minTrack, minClearance, minDrill) replaces the merged value: the client asks
// for that board, and a manufacturer that cannot make it refuses with the reason (checkOrder's CAPABILITY).
import type { Draft, Rules } from "./schemas.ts";

export function mergeRules(mfr: Rules[], limits: Draft["limits"]): Rules {
  if (mfr.length === 0) throw new Error("mergeRules: no manufacturers");
  const max = (k: "minTrack" | "minClearance" | "minDrill" | "edgeClearance") => Math.max(...mfr.map((r) => r[k]));
  return {
    v: 1,
    layers: limits.layers ?? (Math.min(...mfr.map((r) => r.layers)) as Rules["layers"]),
    minTrack: limits.minTrack ?? max("minTrack"),
    minClearance: limits.minClearance ?? max("minClearance"),
    minDrill: limits.minDrill ?? max("minDrill"),
    edgeClearance: max("edgeClearance"),
    maxWidth: Math.min(limits.maxWidth, ...mfr.map((r) => r.maxWidth)),
    maxHeight: Math.min(limits.maxHeight, ...mfr.map((r) => r.maxHeight)),
  };
}

// A board made to the job's rules can be made by a manufacturer with `mfr` capabilities only if the job is at least
// as strict as the machine in every minimum and no bigger than its bed (used by the quote check and by the seller).
export function canMake(job: Rules, mfr: Rules): boolean {
  return (
    job.minTrack >= mfr.minTrack &&
    job.minClearance >= mfr.minClearance &&
    job.minDrill >= mfr.minDrill &&
    job.edgeClearance >= mfr.edgeClearance &&
    job.maxWidth <= mfr.maxWidth &&
    job.maxHeight <= mfr.maxHeight &&
    job.layers <= mfr.layers
  );
}
