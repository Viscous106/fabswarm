import { describe, expect, test } from "vitest";
import { hashBytes, type FilesPort, type Hex } from "@fabswarm/core";
import { ArmError, type ArmPort, type ArmState } from "../src/arm.ts";
import { parseMachineConfig } from "../src/config.ts";
import { GrblError, type GrblOptions } from "../src/grbl.ts";
import { GrblMachine, MachineError, type PrintProgress } from "../src/machine.ts";
import { PhotoError } from "../src/photo.ts";
import { ToolpathError, type CommandRunner, type Operation } from "../src/toolpath.ts";
import { FakeGrbl, type FakeOptions } from "../src/testing.ts";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7, 0xff, 0xd9]);
const enc = (s: string) => new TextEncoder().encode(s);
const FAB = [
  { name: "board-B_Cu.gbr", bytes: enc("G04 back*") },
  { name: "board-Edge_Cuts.gbr", bytes: enc("G04 edge*") },
  { name: "board.drl", bytes: enc("M48") },
];
const GOOD_BACK = ["G21", "G90", "S10000", "G0 Z2", "M3", "G4 P2", "G0 X10 Y10", "G1 Z-0.05 F100", "G1 X40 Y10", "G1 X40 Y30", "G0 Z2", "M5", "M2"].join("\n");
const GOOD_DRILL = ["G21", "G90", "S10000", "G0 Z2", "M3", "G0 X12 Y12", "G1 Z-1.8 F30", "G0 Z2", "G0 X20 Y12", "G1 Z-1.8 F30", "G0 Z2", "M5", "M2"].join("\n");
const FAST_GRBL: GrblOptions = { statusIntervalMs: 0, finishPollMs: 1, gatePollMs: 1, holdSettleMs: 50, resetTimeoutMs: 200, silenceTimeoutMs: 500 };

function rig(opts: { config?: Record<string, unknown>; gcode?: Partial<Record<Operation, string>>; fake?: FakeOptions; fakeLater?: FakeOptions; armed?: (n: number) => boolean; captureFails?: number; captureGate?: Promise<void>; runnerResult?: { code: number | null; stderr?: string }; files?: typeof FAB } = {}) {
  const events: string[] = [];
  const cfg = parseMachineConfig({
    serial: { device: "/dev/ttyFAKE0" },
    arm: { waitTimeoutMs: 200, checkEveryLines: 5, maxPauseMs: 200 },
    photo: { retries: 2, retryDelayMs: 0 },
    ...opts.config,
  });
  const grbls: FakeGrbl[] = [];
  class Logged extends FakeGrbl {
    override write(d: string): Promise<void> {
      if (d.endsWith("\n")) events.push(`tx:${d.trim()}`);
      else if (d === "!" || d === "~" || d === "\x18") events.push(`rt:${d === "\x18" ? "reset" : d}`);
      return super.write(d);
    }
  }
  const stored = new Map<Hex, Uint8Array>();
  const files: FilesPort = {
    put: async (b) => (stored.set(hashBytes(b), b), hashBytes(b)),
    get: async (h) => stored.get(h)!,
  };
  let checks = 0;
  const arm: ArmPort = {
    async check(): Promise<ArmState> {
      checks++;
      events.push("arm.check");
      const armed = (opts.armed ?? (() => true))(checks);
      return { armed, reason: armed ? "armed" : "missing", ageMs: armed ? 1 : null };
    },
    async waitUntilArmed(o) {
      events.push(`arm.wait${o?.requireDisarmFirst ? ":disarm-first" : ""}`);
      if (opts.armed && !opts.armed(0)) throw new ArmError("not armed");
    },
  };
  const gcode = opts.gcode ?? { back: GOOD_BACK };
  const runnerCalls: string[][] = [];
  const runner: CommandRunner = async (_cmd, args, o) => {
    events.push("pcb2gcode");
    runnerCalls.push(args);
    await mkdir(join(o.cwd, "out"), { recursive: true });
    for (const [op, text] of Object.entries(gcode)) await writeFile(join(o.cwd, "out", `${op}.ngc`), text!);
    return { code: opts.runnerResult?.code === undefined ? 0 : opts.runnerResult.code, stdout: "", stderr: opts.runnerResult?.stderr ?? "", timedOut: false };
  };
  let captures = 0;
  const progress: PrintProgress[] = [];
  const machine = new GrblMachine(cfg, {
    files, runner, arm, grbl: FAST_GRBL, sleep: async () => {},
    openTransport: async () => {
      events.push("open");
      const g = new Logged(grbls.length === 0 ? opts.fake : (opts.fakeLater ?? opts.fake));
      grbls.push(g);
      return g;
    },
    capture: async () => {
      events.push("capture");
      if (captures === 0 && opts.captureGate) await opts.captureGate;
      if (captures++ < (opts.captureFails ?? 0)) throw new Error("camera busy");
      return JPEG;
    },
    onProgress: (p) => progress.push({ ...p }),
  });
  return { machine, events, grbls, stored, runnerCalls, progress, cfg, captures: () => captures };
}

describe("a print, end to end on fakes", () => {
  test("toolpath -> clamp -> wait for ARM -> stream -> photo -> its hash", async () => {
    const r = rig();
    const hash = await r.machine.print(FAB);
    expect(hash).toBe(hashBytes(JPEG));
    expect(r.stored.get(hash)).toEqual(JPEG);
    const g = r.grbls[0]!;
    // what was streamed is the clamped, canonical program (plus the streamer's own final M5)
    expect(g.lines.slice(0, 6)).toEqual(["G21", "G90", "G94", "G17", "G54", "M5"]);
    expect(g.lines).toContain("G1 Z-0.05");
    expect(g.lines.at(-1)).toBe("M5");
    expect(g.spindleOn).toBe(false);
    expect(g.closed).toBe(true);
    // order of events: nothing moves before the toolpath is checked and the machine is armed; the photo comes last
    const e = r.events;
    expect(e.indexOf("pcb2gcode")).toBeLessThan(e.indexOf("open"));
    expect(e.indexOf("open")).toBeLessThan(e.indexOf("arm.wait"));
    expect(e.indexOf("arm.wait")).toBeLessThan(e.findIndex((x) => x.startsWith("tx:")));
    expect(e.indexOf("arm.check")).toBeLessThan(e.findIndex((x) => x.startsWith("tx:"))); // and the gate is asked before the first line
    expect(e.indexOf("capture")).toBeGreaterThan(e.lastIndexOf("tx:M5"));
    expect(r.runnerCalls[0]).toContain("--back=in/board-B_Cu.gbr");
  });
  test("the arm switch is re-checked every N lines", async () => {
    const r = rig({ config: { arm: { checkEveryLines: 4, waitTimeoutMs: 200, maxPauseMs: 200 } } });
    await r.machine.print(FAB);
    const lines = r.grbls[0]!.lines.length - 1; // the program lines (one extra M5 is the streamer's)
    const checks = r.events.filter((x) => x === "arm.check").length;
    expect(checks).toBeGreaterThanOrEqual(Math.ceil(lines / 4));
  });
  test("progress is reported through the phases", async () => {
    const r = rig();
    await r.machine.print(FAB);
    const phases = r.progress.map((p) => p.phase);
    expect(phases[0]).toBe("planning");
    for (const p of ["connecting", "waiting-arm", "printing", "photo", "done"] as const) expect(phases).toContain(p);
    expect(phases.at(-1)).toBe("done");
    const last = r.progress.filter((p) => p.phase === "printing").at(-1)!;
    expect(last.acked).toBe(last.total);
    expect(last.op).toBe("back");
  });
  test("the photo is retried, then reported if it never works (after the print happened)", async () => {
    const ok = rig({ captureFails: 2 });
    expect(await ok.machine.print(FAB)).toBe(hashBytes(JPEG));
    expect(ok.captures()).toBe(3);
    const bad = rig({ captureFails: 5 });
    await expect(bad.machine.print(FAB)).rejects.toBeInstanceOf(PhotoError);
    expect(bad.captures()).toBe(3); // 1 + retries(2)
    expect(bad.grbls[0]!.lines.length).toBeGreaterThan(5); // it did print
  });
  test("two prints never overlap: the second waits for the first, photo included", async () => {
    let release!: () => void;
    const r = rig({ captureGate: new Promise<void>((res) => (release = res)) });
    const both = Promise.all([r.machine.print(FAB), r.machine.print(FAB)]);
    await new Promise((res) => setTimeout(res, 50));
    expect(r.events.filter((x) => x === "open")).toHaveLength(1); // the second print has not touched the machine while the first waits for its photo
    release();
    const [a, b] = await both;
    expect(a).toBe(b);
    const e = r.events;
    const opens = e.map((x, i) => (x === "open" ? i : -1)).filter((i) => i >= 0);
    const captures = e.map((x, i) => (x === "capture" ? i : -1)).filter((i) => i >= 0);
    expect(opens).toHaveLength(2);
    expect(captures[0]!).toBeLessThan(opens[1]!);
  });
  test("a failed print does not block the next one", async () => {
    const r = rig({ fake: { errorOnLine: { n: 3, code: 20 } }, fakeLater: {} });
    const first = r.machine.print(FAB);
    const second = r.machine.print(FAB);
    await expect(first).rejects.toBeInstanceOf(GrblError);
    await expect(second).resolves.toBe(hashBytes(JPEG)); 
  }, 10_000);
});

describe("nothing moves unless the toolpath is safe", () => {
  const refused = async (r: ReturnType<typeof rig>, code?: string) => {
    const err = await r.machine.print(FAB).catch((e) => e);
    expect(err).toBeInstanceOf(MachineError);
    if (code) expect(err.code).toBe(code);
    expect(r.events).not.toContain("open"); // the serial port was never even opened
    expect(r.events).not.toContain("arm.wait");
    expect(r.events).not.toContain("capture");
    expect(r.grbls).toHaveLength(0);
    return err as MachineError;
  };
  test("a move outside the bed", async () => {
    const e = await refused(rig({ gcode: { back: GOOD_BACK.replace("G1 X40 Y10", "G1 X140 Y10") } }), "UNSAFE_TOOLPATH");
    expect(e.message).toMatch(/back: line 9: .*OUT_OF_BOUNDS|back: line 9: X140/);
  });
  test("a plunge below the isolation floor (the through-floor applies only to drill and outline)", async () => {
    await refused(rig({ gcode: { back: GOOD_BACK.replace("Z-0.05", "Z-1.8") } }), "UNSAFE_TOOLPATH");
  });
  test.each(["G92 X0", "G28", "$H", "M6 T1", "G10 L2 P1 X5", "G55"])("%s in the toolpath", async (bad) => {
    await refused(rig({ gcode: { back: GOOD_BACK.replace("G4 P2", bad) } }), "UNSAFE_TOOLPATH");
  });
  test("a toolpath with no feed, or a feed it would have to be capped to is only capped", async () => {
    await refused(rig({ gcode: { back: GOOD_BACK.replace(" F100", "") } }), "UNSAFE_TOOLPATH");
    const r = rig({ gcode: { back: GOOD_BACK.replace("F100", "F900") } });
    await r.machine.print(FAB);
    expect(r.grbls[0]!.lines).toContain("F300");
    expect(r.grbls[0]!.lines).not.toContain("F900");
  });
  test("an estimate longer than maxJobMinutes", async () => {
    await refused(rig({ config: { maxJobMinutes: 0.01, arm: { waitTimeoutMs: 200 } } }), "TOO_LONG");
  });
  test("a failing pcb2gcode", async () => {
    const r = rig({ runnerResult: { code: 1, stderr: "unknown option" } });
    const err = await r.machine.print(FAB).catch((e) => e);
    expect(err).toBeInstanceOf(ToolpathError);
    expect(err.code).toBe("PCB2GCODE_FAILED");
    expect(r.events).not.toContain("open");
  });
  test("front copper, or a missing file", async () => {
    const f = rig();
    expect((await f.machine.print([...FAB, { name: "board-F_Cu.gbr", bytes: enc("x") }]).catch((e) => e)).code).toBe("FRONT_COPPER");
    expect((await f.machine.print(FAB.slice(1)).catch((e) => e)).code).toBe("MISSING_FILE");
    expect(f.events).not.toContain("open");
  });
  test("every operation is checked before the first one moves", async () => {
    const r = rig({ config: { operations: ["back", "drill"] }, gcode: { back: GOOD_BACK, drill: GOOD_DRILL.replace("X20", "X200") } });
    const err = await r.machine.print(FAB).catch((e) => e);
    expect(err).toBeInstanceOf(MachineError);
    expect(err.message).toMatch(/^drill: /);
    expect(r.grbls).toHaveLength(0);
  });
  test("plan() is a dry run: preview and clamp report, no serial port, no arm", async () => {
    const r = rig();
    const plan = await r.machine.plan(FAB);
    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0]!.preview.bbox).toMatchObject({ min: [10, 10, -0.05], max: [40, 30, 2] });
    expect(plan.operations[0]!.preview.maxFeed).toBe(100);
    expect(plan.estimatedSeconds).toBeGreaterThan(2);
    expect(r.events).toEqual(["pcb2gcode"]);
  });
});

describe("the arm switch", () => {
  test("never armed: nothing is streamed, the port is closed, no photo", async () => {
    const r = rig({ armed: () => false });
    const err = await r.machine.print(FAB).catch((e) => e);
    expect(err).toBeInstanceOf(ArmError);
    expect(r.grbls[0]!.lines.filter((l) => l !== "M5")).toEqual([]); // no program line; only the cancel's own M5
    expect(r.grbls[0]!.closed).toBe(true);
    expect(r.events).not.toContain("capture");
    // a failure that is not GRBL's own still ends with the cancel sequence: feed hold, a second reset (connect did the first), M5
    expect(r.events).toContain("rt:!");
    expect(r.events.filter((x) => x === "rt:reset")).toHaveLength(2);
  });
  test("disarmed mid-job: feed hold, no more lines, resume on re-arm, job completes", async () => {
    // armed for the wait and the first 2 gate checks, then disarmed for 3 checks, then armed again
    const r = rig({ armed: (n) => n <= 2 || n >= 6 });
    const hash = await r.machine.print(FAB);
    expect(hash).toBe(hashBytes(JPEG));
    const e = r.events;
    expect(e).toContain("rt:!");
    expect(e.indexOf("rt:!")).toBeLessThan(e.indexOf("rt:~"));
    // nothing was transmitted between the hold and the resume
    const between = e.slice(e.indexOf("rt:!"), e.indexOf("rt:~")).filter((x) => x.startsWith("tx:"));
    expect(between).toEqual([]);
    expect(r.grbls[0]!.spindleOn).toBe(false);
  });
  test("disarmed and staying disarmed: the job is cancelled with the spindle off, and no photo is taken", async () => {
    const r = rig({ armed: (n) => n <= 2 });
    const err = await r.machine.print(FAB).catch((e) => e);
    expect(err).toBeInstanceOf(GrblError);
    expect(err.code).toBe("TIMEOUT");
    expect(r.grbls[0]!.spindleOn).toBe(false);
    expect(r.events).not.toContain("capture");
  });
  test("a second operation needs a fresh arm", async () => {
    const r = rig({ config: { operations: ["back", "drill"] }, gcode: { back: GOOD_BACK, drill: GOOD_DRILL } });
    await r.machine.print(FAB);
    expect(r.events.filter((x) => x.startsWith("arm.wait"))).toEqual(["arm.wait", "arm.wait:disarm-first"]);
    const g = r.grbls[0]!.lines;
    expect(g.indexOf("G1 Z-1.8")).toBeGreaterThan(g.indexOf("G1 Z-0.05")); // back first, then drill
  });
});

describe("controller faults", () => {
  test("an error from GRBL: stop, spindle off, the GRBL text surfaces, no photo, port closed", async () => {
    const r = rig({ fake: { errorOnLine: { n: 8, code: 22 } } });
    const err = await r.machine.print(FAB).catch((e) => e);
    expect(err).toBeInstanceOf(GrblError);
    expect(err.message).toMatch(/error:22 \(Feed rate has not yet been set or is undefined\)/);
    expect(r.grbls[0]!.spindleOn).toBe(false);
    expect(r.grbls[0]!.closed).toBe(true);
    expect(r.events).not.toContain("capture");
  });
  test("an alarm", async () => {
    const r = rig({ fake: { alarmOnLine: { n: 8, code: 1 } } });
    const err = await r.machine.print(FAB).catch((e) => e);
    expect(err.code).toBe("ALARM");
    expect(r.events).not.toContain("capture");
  });
  test("a machine that is in Alarm at the start is not started", async () => {
    const r = rig({ fake: { initialState: "Alarm" } });
    const err = await r.machine.print(FAB).catch((e) => e);
    expect(err.code).toBe("NOT_IDLE");
    expect(r.grbls[0]!.lines).toEqual([]);
  });
});
