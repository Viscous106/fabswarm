// Toolpaths: Gerber + Excellon from the pipeline's `export` -> G-code, by running pcb2gcode.
//
// The command line is built by pure functions (tested); running the program goes through an injected CommandRunner (tested with
// a fake; `execFileRunner` is the real one). pcb2gcode is NOT installed in the development environment: the option NAMES below
// are written from its manual and have never been run against a real binary. Check them with `pcb2gcode --help` on the machine
// PC; an unknown option makes pcb2gcode exit non-zero, which is reported loudly (PCB2GCODE_FAILED), never ignored.
//
// Every machine-specific number is configuration (ToolpathConfig). The defaults are conservative placeholders for assumption A1
// (a 3018-class mill, 0.2 mm V-bit, 1.6 mm board), NOT measurements.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Limits } from "./safety.ts";

export type Operation = "back" | "drill" | "outline";

export class ToolpathError extends Error {
  code: "BAD_FILE_NAME" | "MISSING_FILE" | "AMBIGUOUS_FILE" | "FRONT_COPPER" | "EMPTY_FILE" | "NO_OPERATIONS" | "PCB2GCODE_FAILED" | "NO_OUTPUT";
  constructor(code: ToolpathError["code"], message: string) {
    super(message);
    this.name = "ToolpathError";
    this.code = code;
  }
}

const pos = (max: number) => z.number().positive().max(max);
const neg = (depth: number) => z.number().lt(0).gte(-depth); // a depth below the surface, at most `depth` mm

export const ToolpathConfig = z
  .strictObject({
    bitDiameter: pos(3).default(0.2), // mm, effective cutting width of the isolation bit (a V-bit's width at zwork)
    isolationWidth: pos(5).default(0.4), // mm, total width of copper to clear around each track (more than one pass if wider than the bit)
    zwork: neg(5).default(-0.05), // mm, isolation depth below the copper surface (Z0 = top of the copper)
    zsafe: pos(50).default(2), // mm, travel height above the surface
    zdrill: neg(10).default(-1.8), // mm, drill depth: through the board plus a little into the spoilboard
    zcut: neg(10).default(-1.7), // mm, outline cut depth
    zbridges: neg(10).default(-0.6), // mm, depth at which tabs are left on the outline
    millFeed: pos(5000).default(100), // mm/min
    millSpeed: pos(100000).default(10000), // spindle S value (units set by GRBL $30)
    drillFeed: pos(5000).default(30), // mm/min (the plunge)
    drillSpeed: pos(100000).default(10000),
    cutFeed: pos(5000).default(60), // mm/min
    cutSpeed: pos(100000).default(10000),
    cutterDiameter: pos(6).default(1), // mm, outline bit
    cutInfeed: pos(5).default(0.5), // mm per pass on the outline
    bridges: z.number().min(0).max(10).default(1), // mm, tab width (0 = none)
    bridgesNum: z.number().int().min(0).max(20).default(4),
    spinupTime: z.number().min(0).max(30).default(2), // s, dwell after the spindle starts
  })
  .superRefine((c, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (c.isolationWidth < c.bitDiameter) bad("isolationWidth", "must be at least bitDiameter");
    if (!(c.zsafe > c.zwork)) bad("zsafe", "must be above zwork");
    if (!(c.zdrill < c.zwork)) bad("zdrill", "must be below zwork");
    if (!(c.zcut < c.zwork)) bad("zcut", "must be below zwork");
    if (!(c.zbridges > c.zcut && c.zbridges < c.zwork)) bad("zbridges", "must be between zcut and zwork");
  });
export type ToolpathConfig = z.infer<typeof ToolpathConfig>;

// The limits the safety clamp will apply: the bed and speeds for everything, a shallow Z floor for isolation routing and a deeper
// one (through the board) for drilling and the outline.
export interface MachineLimits extends Limits {
  zFloorThrough: number;
}

export function limitsForOperation(op: Operation, l: MachineLimits): Limits {
  const { zFloorThrough, ...base } = l;
  return op === "back" ? base : { ...base, zFloor: zFloorThrough };
}

// Does the toolpath configuration fit inside the safety limits? Returns every mismatch (empty = fine), so the operator sees them all.
export function checkToolpathAgainstLimits(tp: ToolpathConfig, l: MachineLimits, ops: readonly Operation[]): string[] {
  const out: string[] = [];
  if (!(l.zFloorThrough <= l.zFloor) && ops.some((o) => o !== "back")) out.push(`limits.zFloorThrough (${l.zFloorThrough}) must not be above limits.zFloor (${l.zFloor})`);
  if (tp.zsafe > l.zMax) out.push(`toolpath.zsafe (${tp.zsafe}) is above limits.zMax (${l.zMax})`);
  const feed = (name: string, v: number) => v > l.maxFeed && out.push(`toolpath.${name} (${v}) is above limits.maxFeed (${l.maxFeed})`);
  const speed = (name: string, v: number) => l.maxSpindle !== undefined && v > l.maxSpindle && out.push(`toolpath.${name} (${v}) is above limits.maxSpindle (${l.maxSpindle})`);
  if (ops.includes("back")) {
    if (tp.zwork < l.zFloor) out.push(`toolpath.zwork (${tp.zwork}) is below limits.zFloor (${l.zFloor})`);
    feed("millFeed", tp.millFeed);
    speed("millSpeed", tp.millSpeed);
  }
  if (ops.includes("drill")) {
    if (tp.zdrill < l.zFloorThrough) out.push(`toolpath.zdrill (${tp.zdrill}) is below limits.zFloorThrough (${l.zFloorThrough})`);
    feed("drillFeed", tp.drillFeed);
    speed("drillSpeed", tp.drillSpeed);
  }
  if (ops.includes("outline")) {
    if (tp.zcut < l.zFloorThrough) out.push(`toolpath.zcut (${tp.zcut}) is below limits.zFloorThrough (${l.zFloorThrough})`);
    feed("cutFeed", tp.cutFeed);
    speed("cutSpeed", tp.cutSpeed);
  }
  return out;
}

// ---- choosing the files ------------------------------------------------------------------------------------------
export interface FabFile {
  name: string;
  bytes: Uint8Array;
}
export interface PickedFab {
  back: FabFile;
  outline?: FabFile;
  drill?: FabFile;
}
export const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

// The export writes `<base>-B_Cu.gbr`, `<base>-Edge_Cuts.gbr` and one `<base>.drl` (plus `-F_Cu.gbr` if the board uses front copper).
export function pickFab(files: readonly FabFile[], ops: readonly Operation[]): PickedFab {
  if (!ops.includes("back")) throw new ToolpathError("NO_OPERATIONS", `the "back" (isolation) operation is required; got [${ops.join(", ")}]`);
  for (const f of files) if (!SAFE_NAME.test(f.name)) throw new ToolpathError("BAD_FILE_NAME", `unsafe fab file name ${JSON.stringify(f.name.slice(0, 60))}`);
  if (files.some((f) => f.name.endsWith("F_Cu.gbr"))) throw new ToolpathError("FRONT_COPPER", "the board has front copper; this single-sided machine mills the back copper only");
  const one = (what: string, suffix: string): FabFile => {
    const m = files.filter((f) => f.name.endsWith(suffix));
    if (m.length === 0) throw new ToolpathError("MISSING_FILE", `no ${what} file (*${suffix}) among: ${files.map((f) => f.name).join(", ") || "(none)"}`);
    if (m.length > 1) throw new ToolpathError("AMBIGUOUS_FILE", `more than one ${what} file: ${m.map((f) => f.name).join(", ")}`);
    if (m[0]!.bytes.length === 0) throw new ToolpathError("EMPTY_FILE", `${m[0]!.name} is empty`);
    return m[0]!;
  };
  const picked: PickedFab = { back: one("back copper", "B_Cu.gbr") };
  if (ops.includes("outline")) picked.outline = one("board outline", "Edge_Cuts.gbr");
  if (ops.includes("drill")) picked.drill = one("drill", ".drl");
  return picked;
}

// ---- command line --------------------------------------------------------------------------------------------------
export const OUTPUT_FILE: Record<Operation, string> = { back: "back.ngc", drill: "drill.ngc", outline: "outline.ngc" };

const num = (n: number): string => {
  const s = n.toFixed(4).replace(/\.?0+$/, "");
  return s === "-0" || s === "" ? "0" : s;
};

// Arguments for pcb2gcode, run with the working directory holding `in/` (the Gerbers) and `out/` (where G-code is written).
// Metric in and out, zero at the lower-left of the board after mirroring, no G64 / M6 (GRBL does not take them).
export function buildPcb2gcodeArgs(tp: ToolpathConfig, names: { back: string; drill?: string; outline?: string }, ops: readonly Operation[]): string[] {
  for (const n of [names.back, names.drill, names.outline]) if (n !== undefined && !SAFE_NAME.test(n)) throw new ToolpathError("BAD_FILE_NAME", `unsafe file name ${JSON.stringify(n.slice(0, 60))}`);
  const a = ["--metric", "--metricoutput", "--zero-start", "--nog64", "--nom6", "--output-dir=out", `--zsafe=${num(tp.zsafe)}`, `--zchange=${num(tp.zsafe)}`, `--spinup-time=${num(tp.spinupTime)}`];
  if (ops.includes("back")) {
    a.push(`--back=in/${names.back}`, `--back-output=${OUTPUT_FILE.back}`, `--zwork=${num(tp.zwork)}`, `--mill-diameters=${num(tp.bitDiameter)}`, `--isolation-width=${num(tp.isolationWidth)}`, `--mill-feed=${num(tp.millFeed)}`, `--mill-speed=${num(tp.millSpeed)}`);
  }
  if (ops.includes("drill")) {
    if (!names.drill) throw new ToolpathError("MISSING_FILE", "drill operation without a drill file");
    a.push(`--drill=in/${names.drill}`, `--drill-output=${OUTPUT_FILE.drill}`, `--zdrill=${num(tp.zdrill)}`, `--drill-feed=${num(tp.drillFeed)}`, `--drill-speed=${num(tp.drillSpeed)}`);
  }
  if (ops.includes("outline")) {
    if (!names.outline) throw new ToolpathError("MISSING_FILE", "outline operation without an outline file");
    a.push(
      `--outline=in/${names.outline}`, `--outline-output=${OUTPUT_FILE.outline}`, `--zcut=${num(tp.zcut)}`, `--cut-feed=${num(tp.cutFeed)}`, `--cut-speed=${num(tp.cutSpeed)}`,
      `--cutter-diameter=${num(tp.cutterDiameter)}`, `--cut-infeed=${num(tp.cutInfeed)}`, `--bridges=${num(tp.bridges)}`, `--bridgesnum=${tp.bridgesNum}`, `--zbridges=${num(tp.zbridges)}`,
    );
  }
  return a;
}

// The same settings as a pcb2gcode `millproject` file (key=value, one per line).
export function buildPcb2gcodeIni(tp: ToolpathConfig, names: { back: string; drill?: string; outline?: string }, ops: readonly Operation[]): string {
  return buildPcb2gcodeArgs(tp, names, ops).map((a) => (a.includes("=") ? a.slice(2) : `${a.slice(2)}=1`)).join("\n") + "\n";
}

// ---- running it ------------------------------------------------------------------------------------------------------
export interface RunnerResult {
  code: number | null; // null: killed or could not start
  stdout: string;
  stderr: string;
  timedOut: boolean;
}
export type CommandRunner = (command: string, args: string[], opts: { cwd: string; timeoutMs: number }) => Promise<RunnerResult>;

// The real runner. (Exercised in tests with `node` as the command; never run against pcb2gcode itself in development.)
export const execFileRunner: CommandRunner = (command, args, opts) =>
  new Promise((resolve) => {
    execFile(command, args, { cwd: opts.cwd, timeout: opts.timeoutMs, maxBuffer: 20 * 1024 * 1024, encoding: "utf8" }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr, timedOut: false });
      const e = err as NodeJS.ErrnoException & { killed?: boolean };
      if (e.killed) return resolve({ code: null, stdout, stderr, timedOut: true });
      if (typeof e.code === "number") return resolve({ code: e.code, stdout, stderr, timedOut: false });
      resolve({ code: null, stdout, stderr: `${stderr}${stderr && !stderr.endsWith("\n") ? "\n" : ""}${e.message}`, timedOut: false });
    });
  });

export interface RunOptions {
  timeoutMs: number;
  workDir?: string; // parent of the private temporary directory (default: the OS temp dir)
  command?: string; // default "pcb2gcode"
}

// Returns each requested operation's G-code text. The Gerbers live in a private temporary directory that is always removed.
export async function runPcb2gcode(runner: CommandRunner, files: readonly FabFile[], config: unknown, ops: readonly Operation[], opts: RunOptions): Promise<Partial<Record<Operation, string>>> {
  const tp = ToolpathConfig.parse(config);
  const picked = pickFab(files, ops);
  const command = opts.command ?? "pcb2gcode";
  const base = opts.workDir ?? tmpdir();
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, "fabswarm-toolpath-"));
  try {
    await Promise.all([mkdir(join(dir, "in")), mkdir(join(dir, "out"))]);
    for (const f of [picked.back, picked.drill, picked.outline]) if (f) await writeFile(join(dir, "in", f.name), f.bytes);
    const args = buildPcb2gcodeArgs(tp, { back: picked.back.name, drill: picked.drill?.name, outline: picked.outline?.name }, ops);
    const r = await runner(command, args, { cwd: dir, timeoutMs: opts.timeoutMs });
    if (r.timedOut) throw new ToolpathError("PCB2GCODE_FAILED", `${command} timed out after ${opts.timeoutMs} ms`);
    if (r.code !== 0) throw new ToolpathError("PCB2GCODE_FAILED", `${command} exited ${r.code}: ${(r.stderr || r.stdout).slice(-400).trim()}`);
    const out: Partial<Record<Operation, string>> = {};
    for (const op of ops) {
      let text = "";
      try {
        text = await readFile(join(dir, "out", OUTPUT_FILE[op]), "utf8");
      } catch {
        // reported below
      }
      if (text.trim() === "") throw new ToolpathError("NO_OUTPUT", `${command} produced no ${OUTPUT_FILE[op]}`);
      out[op] = text;
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
