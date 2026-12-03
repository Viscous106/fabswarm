// Job rules = the strictest of every listed manufacturer's rules plus the draft's own size limits (HLD §6.2),
// so any of those manufacturers can make the winning board. These are the only rules the verifier uses.
import type { Draft, Rules } from "./schemas.ts";

export function mergeRules(mfr: Rules[], limits: Draft["limits"]): Rules {
  if (mfr.length === 0) throw new Error("mergeRules: no manufacturers");
  const max = (k: "minTrack" | "minClearance" | "minDrill" | "edgeClearance") => Math.max(...mfr.map((r) => r[k]));
  return {
    v: 1,
    layers: Math.min(...mfr.map((r) => r.layers)) as Rules["layers"],
    minTrack: max("minTrack"),
    minClearance: max("minClearance"),
    minDrill: max("minDrill"),
    edgeClearance: max("edgeClearance"),
    maxWidth: Math.min(limits.maxWidth, ...mfr.map((r) => r.maxWidth)),
    maxHeight: Math.min(limits.maxHeight, ...mfr.map((r) => r.maxHeight)),
  };
}
