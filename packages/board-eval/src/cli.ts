#!/usr/bin/env node
// Rank designers' boards by size, then tightness and routing.
//
//   node packages/board-eval/src/cli.ts board-a.kicad_pcb board-b.kicad_pcb   evaluate files
//   node packages/board-eval/src/cli.ts --job 1 [--api http://localhost:8787]  evaluate every layout revealed on a job
//   add --json for machine-readable output
//
// Env: PCBX_API_URL (default http://localhost:8787), PCBX_ROOT_NAME (default fabswarm.eth).
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { evaluateFile, rank, type Entry, type Evaluation } from "./evaluate.ts";
import { evaluateJob } from "./job.ts";

const mm = (v: number | null) => (v === null ? "-" : (v / 100).toFixed(2));
const pct = (permille: number) => `${(permille / 10).toFixed(1)}%`;

function table(rows: Entry[], winner?: string | null): string {
  const head = ["#", "designer", "verdict", "area mm2", "WxH mm", "tightness", "placement box", "mean gap mm", "tracks mm", "vias", "holes", "min track", "min drill"];
  const body = rows.map((r, i) => {
    const e: Evaluation | null = r.evaluation;
    const verdict = r.evaluation === null ? `unreadable: ${r.error ?? "?"}` : r.pass === null ? "not scored" : r.pass ? "passed" : "failed";
    const who = r.id + (winner && (r as Entry & { address?: string }).address === winner ? " (winner)" : "");
    if (!e) return [String(i + 1), who, verdict, "", "", "", "", "", "", "", "", "", ""];
    return [
      String(i + 1), who, verdict, String(e.areaMm2), `${mm(e.width)}x${mm(e.height)}`, pct(e.utilization), pct(e.placementFill), mm(e.meanGap),
      mm(e.trackLength), String(e.vias), String(e.holes), mm(e.minTrack), mm(e.minDrill),
    ];
  });
  const all = [head, ...body];
  const w = head.map((_, c) => Math.max(...all.map((r) => r[c]!.length)));
  return all.map((r) => r.map((cell, c) => cell.padEnd(w[c]!)).join("  ").trimEnd()).join("\n");
}

const LEGEND = [
  "Ranked: passed boards first, then smallest area, then shortest tracks, then fewest vias, then earliest reveal.",
  "tightness = courtyard area / board area (higher is tighter); placement box = the box around all parts / board area",
  "(below 100% means unused margin; above means parts overhang the edge); mean gap = average distance to the nearest part.",
].join("\n");

async function main(argv: string[]): Promise<number> {
  const json = argv.includes("--json");
  const jobAt = argv.indexOf("--job");
  const apiAt = argv.indexOf("--api");
  const api = apiAt >= 0 ? argv[apiAt + 1] : (process.env.PCBX_API_URL ?? "http://localhost:8787");

  if (jobAt >= 0) {
    const jobId = Number(argv[jobAt + 1]);
    if (!Number.isSafeInteger(jobId) || jobId < 1) {
      console.error("--job needs a job number, e.g. --job 1");
      return 2;
    }
    const r = await evaluateJob(api!, jobId, { root: process.env.PCBX_ROOT_NAME ?? "fabswarm.eth" });
    if (json) console.log(JSON.stringify(r, null, 2));
    else console.log(`Job ${r.jobId}: ${r.ranked.length} revealed layout(s)\n\n${table(r.ranked, r.winner)}\n\n${LEGEND}`);
    return 0;
  }

  const files = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--api");
  if (files.length === 0) {
    console.error("usage: board-eval <file.kicad_pcb>... | --job <id> [--api <url>]  [--json]");
    return 2;
  }
  const entries: Entry[] = files.map((path, order) => {
    try {
      return { id: basename(path), order, pass: null, evaluation: evaluateFile(readFileSync(path, "utf8")) };
    } catch (e) {
      return { id: basename(path), order, pass: null, evaluation: null, error: (e as Error).message };
    }
  });
  const ranked = rank(entries);
  if (json) console.log(JSON.stringify(ranked, null, 2));
  else console.log(`${table(ranked)}\n\n${LEGEND}`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(e.message);
    process.exit(1);
  },
);
