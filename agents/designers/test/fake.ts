// A scripted stand-in for the pipeline image: each command can be overridden per call, and every call is recorded.
// It maps the container path /work onto the real work directory, so the code under test reads and writes real files.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalBytes, type Hex, type Report } from "@fabswarm/core";
import type { RunOptions, RunResult } from "@fabswarm/pipeline-client";

export const enc = (s: string) => new TextEncoder().encode(s);
export const ok = (stdout = ""): RunResult => ({ code: 0, stdout: enc(stdout), stderr: "", timedOut: false });
export const fail = (code: number, stderr = ""): RunResult => ({ code, stdout: enc(""), stderr, timedOut: false });

export interface Call { cmd: string; args: string[]; opts: RunOptions; n: number } // n: how many calls of this command so far, from 1
export type Override = (call: Call, host: (containerPath: string) => string) => RunResult | void;

const argOf = (args: string[], flag: string) => args[args.indexOf(flag) + 1]!;

export function fakePipeline(overrides: Partial<Record<string, Override>> = {}, o: { pass?: (n: number) => boolean; features?: Report["features"] } = {}) {
  const calls: Call[] = [];
  const counts: Record<string, number> = {};
  const run = async (args: string[], opts: RunOptions): Promise<RunResult> => {
    const cmd = args[0]!;
    const n = (counts[cmd] = (counts[cmd] ?? 0) + 1);
    const call: Call = { cmd, args, opts, n };
    calls.push(call);
    const root = opts.mounts.find((m) => m.container === "/work")!.host;
    const host = (p: string) => join(root, p.replace(/^\/work\/?/, ""));
    const custom = overrides[cmd]?.(call, host);
    if (custom) return custom;
    switch (cmd) {
      case "place":
        writeFileSync(host(argOf(args, "-o")), canonicalBytes({ v: 1, board: { width: 3000, height: 2000 }, parts: [] }));
        return ok();
      case "build": {
        const out = host(argOf(args, "-o"));
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, "board.kicad_pcb"), `(kicad_pcb try ${n})`);
        return ok(JSON.stringify({ board: `${argOf(args, "-o")}/board.kicad_pcb` }));
      }
      case "route":
        return ok('{"routed":true,"unconnected":0,"timedOut":false}');
      case "verify": {
        const pass = o.pass?.(n) ?? true;
        const report: Report = {
          v: 1, jobId: Number(argOf(args, "--job")), designer: argOf(args, "--designer") as Hex, layoutHash: argOf(args, "--layout-hash") as Hex,
          draftHash: argOf(args, "--draft-hash") as Hex, rulesHash: argOf(args, "--rules-hash") as Hex, image: argOf(args, "--image"),
          checks: { parts: true, geometry: true, nets: true, drcErrors: pass ? 0 : 3, unconnected: 0, outline: true, layers: true },
          features: o.features ?? { areaMm2: 600, width: 3000, height: 2000, holes: 14, layers: 1 }, pass,
        };
        return { code: 0, stdout: canonicalBytes(report), stderr: "", timedOut: false };
      }
      default:
        return ok();
    }
  };
  return { run, calls, of: (cmd: string) => calls.filter((c) => c.cmd === cmd) };
}

export { argOf };
