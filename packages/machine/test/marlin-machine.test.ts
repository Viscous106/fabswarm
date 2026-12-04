import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { hashBytes, type FilesPort, type Hex } from "@fabswarm/core";
import type { ArmPort } from "../src/arm.ts";
import { MachineConfigError, parseMachineConfig } from "../src/config.ts";
import { GrblMachine, motionOf, type PrintProgress } from "../src/machine.ts";
import { MarlinError } from "../src/marlin.ts";
import type { CommandRunner, Operation } from "../src/toolpath.ts";
import { FakeMarlin, type FakeMarlinOptions, FakeRelay } from "../src/testing.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const FAB = [
  { name: "board-B_Cu.gbr", bytes: enc("G04 back*") },
  { name: "board-Edge_Cuts.gbr", bytes: enc("G04 edge*") },
  { name: "board.drl", bytes: enc("M48") },
];
// What pcb2gcode writes (approach and retract at 5 mm, as this machine requires).
const BACK = ["G21", "G90", "S10000", "G0 Z5", "M3", "G4 P2", "G0 X10 Y10", "G1 Z-0.05 F100", "G1 X40 Y10", "G2 X50 Y10 I5 J0", "G0 Z5", "M5", "M2"].join("\n");
const DRILL = ["G21", "G90", "S10000", "G0 Z5", "M3", "G0 X12 Y12", "G1 Z-1.8 F30", "G0 Z5", "M5", "M2"].join("\n");
const MARLIN_CFG = { firmware: "marlin", serial: { device: "COM5" }, marlin: { relay: { device: "COM6" } }, toolpath: { zsafe: 5 } };

function rig(o: { fake?: FakeMarlinOptions; gcode?: Partial<Record<Operation, string>>; operations?: Operation[]; armFails?: boolean; withProgress?: boolean } = {}) {
  const events: string[] = [];
  const cfg = parseMachineConfig({ ...MARLIN_CFG, operations: o.operations ?? ["back"], arm: { waitTimeoutMs: 200, checkEveryLines: 5, maxPauseMs: 200 }, photo: { retries: 0, retryDelayMs: 0 } });
  const printers: FakeMarlin[] = [];
  const relays: FakeRelay[] = [];
  const stored = new Map<Hex, Uint8Array>();
  const files: FilesPort = { put: async (b) => (stored.set(hashBytes(b), b), hashBytes(b)), get: async (h) => stored.get(h)! };
  const arm: ArmPort = {
    check: async () => ({ armed: true, reason: "armed", ageMs: 1 }),
    waitUntilArmed: async (w) => {
      events.push(`arm.wait${w?.requireDisarmFirst ? ":disarm-first" : ""}`);
      if (o.armFails) throw new Error("the operator did not arm in time");
    },
  };
  const runner: CommandRunner = async (_c, _a, r) => {
    await mkdir(join(r.cwd, "out"), { recursive: true });
    for (const [op, text] of Object.entries(o.gcode ?? { back: BACK, drill: DRILL })) await writeFile(join(r.cwd, "out", `${op}.ngc`), text!);
    return { code: 0, stdout: "", stderr: "", timedOut: false };
  };
  const built: PrintProgress[] = [];
  const machine = new GrblMachine(cfg, {
    files, runner, arm, sleep: async () => {}, ...(o.withProgress ? { onProgress: (p: PrintProgress) => built.push(p) } : {}),
    marlin: { startTimeoutMs: 20, connectTimeoutMs: 300, ackTimeoutMs: 300, gatePollMs: 1 },
    relay: { bootMs: 0 },
    openTransport: async () => {
      events.push("open printer");
      const p = new FakeMarlin(o.fake);
      printers.push(p);
      return p;
    },
    openRelayTransport: async () => {
      events.push("open relay");
      const r = new FakeRelay();
      relays.push(r);
      return r;
    },
    capture: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 0xff, 0xd9]),
  });
  return { machine, events, printers, relays, built };
}

describe("the machine with firmware marlin (Ender 3 + relay spindle), on fakes", () => {
  test("a two-bit job: zero at the touch-off, Z only after the bit change, spindle through the relay, photo at the end", async () => {
    const r = rig({ operations: ["back", "drill"] });
    const hash = await r.machine.print(FAB);
    expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(r.events).toEqual(["open relay", "open printer", "arm.wait", "arm.wait:disarm-first"]);
    const p = r.printers[0]!;
    expect(p.commands.filter((c) => c.startsWith("G92"))).toEqual(["G92 X0 Y0 Z0", "G92 Z0"]);
    expect(p.commands.some((c) => /^G2|^G3/.test(c))).toBe(false); // the arc was cut into segments
    expect(p.commands.filter((c) => /^G0 /.test(c)).every((c) => c.endsWith(" F600"))).toBe(true);
    expect(r.relays[0]!.writes).toEqual(["OFF", "OFF", "ON", "OFF", "OFF", "OFF", "ON", "OFF", "OFF"]);
    expect(r.relays[0]!.on).toBe(false);
    expect(p.closed && r.relays[0]!.closed).toBe(true);
    expect(p.commands.filter((c) => /^(M10[4-9]|M1[49]0|M190|G28)|\sE/.test(c))).toEqual([]);
    expect(r.machine.status.phase).toBe("done");
  });

  test("Marlin refusing a line fails the print with the spindle off and a quickstop, and the ports closed", async () => {
    const r = rig({ fake: { unknown: /^G1 X40/ } });
    const e = await r.machine.print(FAB).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(MarlinError);
    expect((e as MarlinError).code).toBe("UNKNOWN_COMMAND");
    expect(r.relays[0]!.on).toBe(false);
    expect(r.printers[0]!.quickstopped).toBe(true);
    expect(r.printers[0]!.closed && r.relays[0]!.closed).toBe(true);
    expect(r.machine.status.phase).toBe("idle");
  });

  test("an unsafe toolpath is refused before either port is opened", async () => {
    const r = rig({ gcode: { back: BACK.replace("G1 Z-0.05 F100", "G1 Z-5 F100") } });
    await expect(r.machine.print(FAB)).rejects.toThrow(/UNSAFE_TOOLPATH|below|floor/i);
    expect(r.events).toEqual([]);
  });

  test("firmware marlin cannot be built without the relay port", () => {
    const cfg = parseMachineConfig(MARLIN_CFG);
    expect(() => new GrblMachine(cfg, { files: {} as FilesPort, openTransport: async () => new FakeMarlin() })).toThrow(/relay/);
  });
});

describe("config rules for firmware marlin", () => {
  const parse = (over: Record<string, unknown>) => parseMachineConfig({ ...MARLIN_CFG, ...over });
  test("a valid Ender config", () => {
    const c = parse({});
    expect(c.firmware).toBe("marlin");
    expect(c.marlin.relay).toMatchObject({ device: "COM6", baud: 9600, onCommand: "ON", offCommand: "OFF" });
  });
  test.each([
    ["no relay port", { marlin: { relay: {} } }, /marlin\.relay\.device/],
    ["the relay on the printer's port", { marlin: { relay: { device: "COM5" } } }, /printer's own port/],
    ["travel lower than 5 mm", { toolpath: { zsafe: 2 } }, /at least 5 mm/],
    ["homing", { grbl: { home: true } }, /never done on the Ender/],
    ["a reply pattern that is not a regex", { marlin: { relay: { device: "COM6", reply: "(" } } }, /valid regular expression/],
    ["a relay command with a newline", { marlin: { relay: { device: "COM6", onCommand: "ON\nM104" } } }, /onCommand/],
  ])("refuses %s", (_l, over, msg) => {
    expect(() => parse(over)).toThrow(MachineConfigError);
    expect(() => parse(over)).toThrow(msg);
  });
  test("GRBL configs are unaffected (zsafe 2 is still fine there)", () => {
    expect(parseMachineConfig({ serial: { device: "/dev/ttyUSB0" } }).firmware).toBe("grbl");
  });
});

describe("print(fab, ctx): stop signal, photo-only, and whether the machine could have moved", () => {
  test("failures before any G-code is sent are motion none: an unsafe toolpath, an operator who never arms, a stop before the start", async () => {
    const unsafe = rig({ gcode: { back: BACK.replace("G1 Z-0.05 F100", "G1 Z-5 F100") } });
    expect(motionOf(await unsafe.machine.print(FAB).catch((e: unknown) => e))).toBe("none");
    const unarmed = rig({ armFails: true });
    const e = await unarmed.machine.print(FAB).catch((x: unknown) => x);
    expect(motionOf(e)).toBe("none");
    expect(unarmed.printers[0]!.commands.filter((c) => /^G[0-4]/.test(c))).toEqual([]); // connected, but nothing moved
    const early = rig();
    const ctl = new AbortController();
    ctl.abort();
    const ab = await early.machine.print(FAB, { signal: ctl.signal }).catch((x: unknown) => x);
    expect((ab as { code?: string }).code).toBe("ABORTED");
    expect(motionOf(ab)).toBe("none");
    expect(early.events).toEqual([]); // not even a port was opened
  });

  test("a failure once streaming began is motion possible", async () => {
    const r = rig({ fake: { unknown: /^G1 X40/ } });
    expect(motionOf(await r.machine.print(FAB).catch((e: unknown) => e))).toBe("possible");
    expect(motionOf(new Error("anything else"))).toBe("possible"); // unknown errors are never assumed safe
  });

  test("aborting the signal mid-print cancels on the controller: relay off and quickstop", async () => {
    const r = rig({ fake: { manualAck: /^G1 X40/ } });
    const ctl = new AbortController();
    const run = r.machine.print(FAB, { jobId: 7, signal: ctl.signal });
    await new Promise((res) => setTimeout(res, 30));
    ctl.abort();
    const e = await run.catch((x: unknown) => x);
    expect(motionOf(e)).toBe("possible");
    expect(r.relays[0]!.on).toBe(false);
    expect(r.printers[0]!.quickstopped).toBe(true);
  });

  test("stop() does the same for the running print", async () => {
    const r = rig({ fake: { manualAck: /^G1 X40/ } });
    const run = r.machine.print(FAB);
    await new Promise((res) => setTimeout(res, 30));
    await r.machine.stop();
    await expect(run).rejects.toBeDefined();
    expect(r.printers[0]!.quickstopped).toBe(true);
    await r.machine.stop(); // nothing running: harmless
  });

  test("takePhoto: the photo only, no port opened", async () => {
    const r = rig();
    expect(await r.machine.takePhoto({ jobId: 3 })).toMatch(/^0x[0-9a-f]{64}$/);
    expect(r.events).toEqual([]);
  });

  test("progress goes to ctx.onProgress when the machine has no callback of its own, and is never reported twice", async () => {
    const r = rig();
    const viaCtx: string[] = [];
    await r.machine.print(FAB, { onProgress: (p) => viaCtx.push(p.phase) });
    expect(viaCtx).toContain("photo");
    const both = rig({ withProgress: true });
    const viaCtx2: string[] = [];
    await both.machine.print(FAB, { onProgress: (p) => viaCtx2.push(p.phase) });
    expect(viaCtx2).toEqual([]); // the built-in callback (the manufacturer's bridge) already reports it
    expect(both.built.map((p) => p.phase)).toContain("photo");
  });
});
