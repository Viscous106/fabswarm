import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  buildPcb2gcodeArgs, buildPcb2gcodeIni, checkToolpathAgainstLimits, execFileRunner, limitsForOperation, pickFab, runPcb2gcode, ToolpathConfig, ToolpathError,
  type CommandRunner,
} from "../src/toolpath.ts";
import type { Limits } from "../src/safety.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const FAB = [
  { name: "board-B_Cu.gbr", bytes: enc("G04 back*") },
  { name: "board-Edge_Cuts.gbr", bytes: enc("G04 edge*") },
  { name: "board.drl", bytes: enc("M48") },
];
const cfg = (over: Record<string, unknown> = {}) => ToolpathConfig.parse(over);
const LIMITS: Limits = { x: [0, 100], y: [0, 75], zFloor: -0.2, zMax: 10, maxFeed: 300, maxSpindle: 10000 };

describe("ToolpathConfig", () => {
  test("every field has a safe default, and they are the documented ones", () => {
    expect(cfg()).toEqual({
      bitDiameter: 0.2, isolationWidth: 0.4, zwork: -0.05, zsafe: 2, zdrill: -1.8, zcut: -1.7, zbridges: -0.6,
      millFeed: 100, millSpeed: 10000, drillFeed: 30, drillSpeed: 10000, cutFeed: 60, cutSpeed: 10000,
      cutterDiameter: 1, cutInfeed: 0.5, bridges: 1, bridgesNum: 4, spinupTime: 2,
    });
  });
  test.each([
    ["zero bit", { bitDiameter: 0 }],
    ["negative bit", { bitDiameter: -0.1 }],
    ["a 20 mm bit", { bitDiameter: 20 }],
    ["isolation narrower than the bit", { bitDiameter: 0.3, isolationWidth: 0.2 }],
    ["NaN feed", { millFeed: NaN }],
    ["infinite feed", { millFeed: Infinity }],
    ["zero feed", { drillFeed: 0 }],
    ["a string number", { millFeed: "100" }],
    ["zsafe not above zwork", { zsafe: -0.05, zwork: -0.05 }],
    ["zsafe below zero", { zsafe: -1 }],
    ["zwork at or above the surface", { zwork: 0 }],
    ["zwork positive", { zwork: 0.1 }],
    ["zdrill not below zwork", { zdrill: -0.05 }],
    ["zcut not below zwork", { zcut: -0.05 }],
    ["zbridges below zcut", { zbridges: -3 }],
    ["zbridges above zwork", { zbridges: -0.01 }],
    ["negative bridge width", { bridges: -1 }],
    ["fractional bridge count", { bridgesNum: 2.5 }],
    ["negative spin-up", { spinupTime: -1 }],
    ["an unknown key (typo)", { millfeed: 100 }],
    ["an absurd feed", { millFeed: 1e6 }],
    ["a negative speed", { millSpeed: -1 }],
  ])("refuses %s", (_n, over) => {
    expect(() => cfg(over)).toThrow();
  });
  test("a zero bridge width is allowed (no bridges)", () => {
    expect(cfg({ bridges: 0, bridgesNum: 0 }).bridges).toBe(0);
  });
});

describe("checkToolpathAgainstLimits", () => {
  const ok = () => checkToolpathAgainstLimits(cfg(), { ...LIMITS, zFloorThrough: -1.9 }, ["back", "drill", "outline"]);
  test("the defaults fit the default limits", () => expect(ok()).toEqual([]));
  const bad = (tp: Record<string, unknown>, lim: Record<string, unknown> = {}, ops = ["back", "drill", "outline"]) =>
    checkToolpathAgainstLimits(cfg(tp), { ...LIMITS, zFloorThrough: -1.9, ...lim }, ops as never).join(" | ");
  test("each mismatch is reported, naming the setting", () => {
    expect(bad({ zwork: -0.5 })).toMatch(/zwork.*zFloor/);
    expect(bad({ zdrill: -2.5 })).toMatch(/zdrill.*zFloorThrough/);
    expect(bad({ zcut: -2.5 })).toMatch(/zcut.*zFloorThrough/);
    expect(bad({ zsafe: 12 })).toMatch(/zsafe.*zMax/);
    expect(bad({ millFeed: 400 })).toMatch(/millFeed.*maxFeed/);
    expect(bad({ drillFeed: 400 })).toMatch(/drillFeed.*maxFeed/);
    expect(bad({ cutFeed: 400 })).toMatch(/cutFeed.*maxFeed/);
    expect(bad({ millSpeed: 12000 })).toMatch(/millSpeed.*maxSpindle/);
    expect(bad({ cutSpeed: 12000 })).toMatch(/cutSpeed.*maxSpindle/);
    expect(bad({ drillSpeed: 12000 })).toMatch(/drillSpeed.*maxSpindle/);
  });
  test("only the operations that will run are checked", () => {
    expect(bad({ zdrill: -2.5, drillFeed: 400 }, {}, ["back"])).toBe("");
    expect(bad({ zdrill: -2.5 }, {}, ["back", "drill"])).toMatch(/zdrill/);
  });
  test("the through-cut floor must not be shallower than the isolation floor", () => {
    // zdrill -0.08 is not below the through-floor, so only the ordering of the two floors is wrong
    expect(bad({ zdrill: -0.08 }, { zFloorThrough: -0.1 }, ["back", "drill"])).toBe("limits.zFloorThrough (-0.1) must not be above limits.zFloor (-0.2)");
  });
});

describe("limitsForOperation", () => {
  const l = { ...LIMITS, zFloorThrough: -1.9 };
  test("isolation uses the shallow floor, drill and outline the through-the-board floor, everything else is shared", () => {
    expect(limitsForOperation("back", l)).toEqual(LIMITS);
    expect(limitsForOperation("drill", l)).toEqual({ ...LIMITS, zFloor: -1.9 });
    expect(limitsForOperation("outline", l)).toEqual({ ...LIMITS, zFloor: -1.9 });
    expect("zFloorThrough" in limitsForOperation("drill", l)).toBe(false);
  });
});

describe("pickFab", () => {
  test("picks back copper, outline and the drill file from the export's names", () => {
    const f = pickFab(FAB, ["back", "drill", "outline"]);
    expect(f.back.name).toBe("board-B_Cu.gbr");
    expect(f.outline?.name).toBe("board-Edge_Cuts.gbr");
    expect(f.drill?.name).toBe("board.drl");
  });
  test("only what the operations need is required", () => {
    const f = pickFab([FAB[0]!], ["back"]);
    expect(f.outline).toBeUndefined();
    expect(f.drill).toBeUndefined();
  });
  test.each([
    ["no back copper", FAB.slice(1), ["back"], "MISSING_FILE"],
    ["two back copper files", [...FAB, { name: "other-B_Cu.gbr", bytes: enc("x") }], ["back"], "AMBIGUOUS_FILE"],
    ["front copper present (a single-sided mill cannot make it)", [...FAB, { name: "board-F_Cu.gbr", bytes: enc("x") }], ["back"], "FRONT_COPPER"],
    ["outline requested but missing", [FAB[0]!, FAB[2]!], ["back", "outline"], "MISSING_FILE"],
    ["drill requested but missing", FAB.slice(0, 2), ["back", "drill"], "MISSING_FILE"],
    ["two drill files", [...FAB, { name: "board-NPTH.drl", bytes: enc("x") }], ["back", "drill"], "AMBIGUOUS_FILE"],
    ["a path in a file name", [{ name: "../board-B_Cu.gbr", bytes: enc("x") }], ["back"], "BAD_FILE_NAME"],
    ["a space in a file name", [{ name: "my board-B_Cu.gbr", bytes: enc("x") }], ["back"], "BAD_FILE_NAME"],
    ["a leading dot", [{ name: ".board-B_Cu.gbr", bytes: enc("x") }], ["back"], "BAD_FILE_NAME"],
    ["an option-looking name", [{ name: "--help-B_Cu.gbr", bytes: enc("x") }], ["back"], "BAD_FILE_NAME"],
    ["an empty file", [{ name: "board-B_Cu.gbr", bytes: new Uint8Array() }], ["back"], "EMPTY_FILE"],
    ["no operations", FAB, [], "NO_OPERATIONS"],
  ] as const)("refuses %s", (_n, files, ops, code) => {
    try {
      pickFab([...files], [...ops]);
    } catch (e) {
      expect(e).toBeInstanceOf(ToolpathError);
      expect((e as ToolpathError).code).toBe(code);
      return;
    }
    throw new Error("accepted");
  });
  test("an unrelated extra file (a job file, a map) is ignored", () => {
    expect(pickFab([...FAB, { name: "board-job.gbrjob", bytes: enc("{}") }, { name: "board-drl_map.pdf", bytes: enc("x") }], ["back"]).back.name).toBe("board-B_Cu.gbr");
  });
});

describe("pcb2gcode command line", () => {
  const names = { back: "board-B_Cu.gbr", drill: "board.drl", outline: "board-Edge_Cuts.gbr" };
  test("isolation routing of the back copper with the default parameters", () => {
    expect(buildPcb2gcodeArgs(cfg(), names, ["back"])).toEqual([
      "--metric", "--metricoutput", "--zero-start", "--nog64", "--nom6",
      "--output-dir=out", "--zsafe=2", "--zchange=2", "--spinup-time=2",
      "--back=in/board-B_Cu.gbr", "--back-output=back.ngc",
      "--zwork=-0.05", "--mill-diameters=0.2", "--isolation-width=0.4", "--mill-feed=100", "--mill-speed=10000",
    ]);
  });
  test("all three operations", () => {
    const a = buildPcb2gcodeArgs(cfg(), names, ["back", "drill", "outline"]);
    expect(a).toContain("--drill=in/board.drl");
    expect(a).toContain("--drill-output=drill.ngc");
    expect(a).toContain("--zdrill=-1.8");
    expect(a).toContain("--drill-feed=30");
    expect(a).toContain("--drill-speed=10000");
    expect(a).toContain("--outline=in/board-Edge_Cuts.gbr");
    expect(a).toContain("--outline-output=outline.ngc");
    expect(a).toContain("--zcut=-1.7");
    expect(a).toContain("--cut-feed=60");
    expect(a).toContain("--cut-speed=10000");
    expect(a).toContain("--cutter-diameter=1");
    expect(a).toContain("--cut-infeed=0.5");
    expect(a).toContain("--bridges=1");
    expect(a).toContain("--bridgesnum=4");
    expect(a).toContain("--zbridges=-0.6");
  });
  test("an operation that is not requested contributes nothing", () => {
    const a = buildPcb2gcodeArgs(cfg(), names, ["back"]).join(" ");
    expect(a).not.toMatch(/drill|outline|zcut|bridges/);
  });
  test("tool parameters follow the configuration", () => {
    const a = buildPcb2gcodeArgs(cfg({ bitDiameter: 0.1, isolationWidth: 0.5, zwork: -0.08, zsafe: 3, millFeed: 80, millSpeed: 8000 }), names, ["back"]);
    for (const x of ["--mill-diameters=0.1", "--isolation-width=0.5", "--zwork=-0.08", "--zsafe=3", "--zchange=3", "--mill-feed=80", "--mill-speed=8000"]) expect(a).toContain(x);
  });
  test("the same configuration always gives the same arguments, with no scientific notation", () => {
    const c = cfg({ millFeed: 100.5 });
    expect(buildPcb2gcodeArgs(c, names, ["back"])).toEqual(buildPcb2gcodeArgs(c, names, ["back"]));
    expect(buildPcb2gcodeArgs(c, names, ["back"]).join(" ")).not.toMatch(/e[+-]?\d/);
  });
  test("refuses a file name that is not a plain name", () => {
    expect(() => buildPcb2gcodeArgs(cfg(), { ...names, back: "../x.gbr" }, ["back"])).toThrow(ToolpathError);
    expect(() => buildPcb2gcodeArgs(cfg(), { ...names, back: "--out=/etc" }, ["back"])).toThrow(ToolpathError);
  });
  test("the ini form carries the same settings", () => {
    const args = buildPcb2gcodeArgs(cfg(), names, ["back", "drill"]);
    const ini = buildPcb2gcodeIni(cfg(), names, ["back", "drill"]).trim().split("\n");
    expect(ini).toEqual(args.map((a) => (a.includes("=") ? a.slice(2) : `${a.slice(2)}=1`)));
  });
});

describe("runPcb2gcode (injected runner)", () => {
  async function withDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), "fabswarm-tp-test-"));
    try {
      return await fn(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  const fakeRunner = (over: { code?: number | null; stderr?: string; timedOut?: boolean; write?: Record<string, string>; calls?: { cmd: string; args: string[]; cwd: string; inputs: Record<string, string> }[] } = {}): CommandRunner =>
    async (cmd: string, args: string[], opts: { cwd: string; timeoutMs: number }) => {
      const inputs: Record<string, string> = {};
      for (const f of await readdir(join(opts.cwd, "in"))) inputs[f] = await readFile(join(opts.cwd, "in", f), "utf8");
      over.calls?.push({ cmd, args, cwd: opts.cwd, inputs });
      await mkdir(join(opts.cwd, "out"), { recursive: true });
      for (const [n, t] of Object.entries(over.write ?? { "back.ngc": "G21\nG0 Z2\n", "drill.ngc": "G21\n", "outline.ngc": "G21\n" })) await writeFile(join(opts.cwd, "out", n), t);
      return { code: over.code === undefined ? 0 : over.code, stdout: "", stderr: over.stderr ?? "", timedOut: over.timedOut ?? false };
    };

  test("writes the Gerbers, runs pcb2gcode in a private directory, returns each operation's G-code, and cleans up", async () => {
    await withDir(async (base) => {
      const calls: { cmd: string; args: string[]; cwd: string; inputs: Record<string, string> }[] = [];
      const r = await runPcb2gcode(fakeRunner({ calls }), FAB, cfg(), ["back", "drill"], { workDir: base, timeoutMs: 5000 });
      expect(r).toEqual({ back: "G21\nG0 Z2\n", drill: "G21\n" });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.cmd).toBe("pcb2gcode");
      expect(calls[0]!.args).toEqual(buildPcb2gcodeArgs(cfg(), { back: "board-B_Cu.gbr", drill: "board.drl" }, ["back", "drill"]));
      expect(calls[0]!.inputs).toEqual({ "board-B_Cu.gbr": "G04 back*", "board.drl": "M48" });
      expect(calls[0]!.cwd.startsWith(base)).toBe(true);
      expect(existsSync(calls[0]!.cwd)).toBe(false); // gone
      expect(await readdir(base)).toEqual([]);
    });
  });
  test("a non-zero exit is a loud failure with the tail of stderr, and still cleans up", async () => {
    await withDir(async (base) => {
      const err = await runPcb2gcode(fakeRunner({ code: 1, stderr: "x".repeat(2000) + "unknown option --nom6" }), FAB, cfg(), ["back"], { workDir: base, timeoutMs: 5000 }).catch((e) => e);
      expect(err).toBeInstanceOf(ToolpathError);
      expect(err.code).toBe("PCB2GCODE_FAILED");
      expect(err.message).toMatch(/unknown option --nom6/);
      expect(err.message.length).toBeLessThan(700);
      expect(await readdir(base)).toEqual([]);
    });
  });
  test("a timeout and a command that could not start are failures too", async () => {
    await withDir(async (base) => {
      expect((await runPcb2gcode(fakeRunner({ timedOut: true, code: null }), FAB, cfg(), ["back"], { workDir: base, timeoutMs: 5 }).catch((e) => e)).message).toMatch(/timed out/);
      expect((await runPcb2gcode(fakeRunner({ code: null, stderr: "spawn pcb2gcode ENOENT" }), FAB, cfg(), ["back"], { workDir: base, timeoutMs: 5 }).catch((e) => e)).code).toBe("PCB2GCODE_FAILED");
    });
  });
  test("a missing or empty output file is refused", async () => {
    await withDir(async (base) => {
      for (const write of [{}, { "back.ngc": "" }, { "back.ngc": "   \n" }] as Record<string, string>[]) {
        const err = await runPcb2gcode(fakeRunner({ write }), FAB, cfg(), ["back"], { workDir: base, timeoutMs: 5000 }).catch((e) => e);
        expect(err.code).toBe("NO_OUTPUT");
      }
    });
  });
  test("a bad configuration or bad file set never reaches the runner", async () => {
    await withDir(async (base) => {
      let ran = 0;
      const runner: CommandRunner = async () => (ran++, { code: 0, stdout: "", stderr: "", timedOut: false });
      await expect(runPcb2gcode(runner, [], cfg(), ["back"], { workDir: base, timeoutMs: 5 })).rejects.toBeInstanceOf(ToolpathError);
      await expect(runPcb2gcode(runner, FAB, { ...cfg(), zsafe: -5 }, ["back"], { workDir: base, timeoutMs: 5 })).rejects.toThrow();
      expect(ran).toBe(0);
    });
  });
  test("uses a custom command name", async () => {
    await withDir(async (base) => {
      const calls: { cmd: string; args: string[]; cwd: string; inputs: Record<string, string> }[] = [];
      await runPcb2gcode(fakeRunner({ calls }), FAB, cfg(), ["back"], { workDir: base, timeoutMs: 5000, command: "/opt/bin/pcb2gcode" });
      expect(calls[0]!.cmd).toBe("/opt/bin/pcb2gcode");
    });
  });
});

describe("execFileRunner (the real runner, exercised with node itself)", () => {
  const run = (script: string, timeoutMs = 5000) => execFileRunner(process.execPath, ["-e", script], { cwd: tmpdir(), timeoutMs });
  test("captures stdout, stderr and the exit code", async () => {
    expect(await run("console.log('hi'); console.error('oops'); process.exit(3)")).toEqual({ code: 3, stdout: "hi\n", stderr: "oops\n", timedOut: false });
  });
  test("kills a command that overruns", async () => {
    const r = await run("setTimeout(() => {}, 60000)", 150);
    expect(r.timedOut).toBe(true);
  });
  test("a command that does not exist gives code null and the reason", async () => {
    const r = await execFileRunner("/nonexistent/pcb2gcode", [], { cwd: tmpdir(), timeoutMs: 1000 });
    expect(r.code).toBeNull();
    expect(r.stderr).toMatch(/ENOENT/);
  });
});
