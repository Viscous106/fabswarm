import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { loadMachineConfig, MachineConfigError, parseMachineConfig } from "../src/config.ts";

const base = { serial: { device: "/dev/ttyUSB0" } };
const parse = (over: Record<string, unknown> = {}, env: { armedFile?: string } = {}) => parseMachineConfig({ ...base, ...over }, env);

describe("defaults", () => {
  test("only the serial device is required; everything else has a documented, conservative default", () => {
    expect(parse()).toEqual({
      firmware: "grbl",
      marlin: {
        startTimeoutMs: 8000, connectTimeoutMs: 5000, ackTimeoutMs: 600000, rapidFeed: 600, arcSegmentMm: 0.2, zeroAtStart: "xyz",
        relay: { baud: 9600, bootMs: 2500, onCommand: "ON", offCommand: "OFF", replyTimeoutMs: 1500 },
      },
      serial: { device: "/dev/ttyUSB0", baud: 115200 },
      grbl: { flow: "simple", ackTimeoutMs: 600000, silenceTimeoutMs: 5000, statusIntervalMs: 250, connectTimeoutMs: 5000, home: false },
      limits: { x: [0, 100], y: [0, 75], zFloor: -0.2, zFloorThrough: -1.9, zMax: 10, maxFeed: 300, maxSpindle: 10000 },
      outOfBounds: "reject",
      spindleRequiredBelowZ: 0,
      rapidRate: 1000,
      toolpath: {
        bitDiameter: 0.2, isolationWidth: 0.4, zwork: -0.05, zsafe: 2, zdrill: -1.8, zcut: -1.7, zbridges: -0.6, millFeed: 100, millSpeed: 10000,
        drillFeed: 30, drillSpeed: 10000, cutFeed: 60, cutSpeed: 10000, cutterDiameter: 1, cutInfeed: 0.5, bridges: 1, bridgesNum: 4, spinupTime: 2,
      },
      operations: ["back"],
      pcb2gcode: { command: "pcb2gcode", timeoutMs: 120000 },
      arm: { file: "./ARMED", maxAgeMs: 30000, checkEveryLines: 20, waitTimeoutMs: 600000, maxPauseMs: 600000 },
      photo: { command: "fswebcam", args: ["-r", "1280x720", "--no-banner", "--jpeg", "90", "{out}"], timeoutMs: 20000, retries: 2, retryDelayMs: 1000 },
      maxJobMinutes: 90,
    });
  });
  test("PCBX_ARMED_FILE (armedFile) overrides the arm file", () => {
    expect(parse({ arm: { file: "./OTHER" } }, { armedFile: "/run/fabswarm/ARMED" }).arm.file).toBe("/run/fabswarm/ARMED");
    expect(parse({ arm: { file: "./OTHER" } }).arm.file).toBe("./OTHER");
  });
  test("a full override round-trips", () => {
    const c = parse({
      limits: { x: [0, 90], y: [0, 60], zFloor: -0.15, zFloorThrough: -1.7, zMax: 8, maxFeed: 200, maxSpindle: 8000 },
      toolpath: { zsafe: 3, millFeed: 150, millSpeed: 8000, drillSpeed: 8000, cutSpeed: 8000, zdrill: -1.6, zcut: -1.6 }, operations: ["back", "drill", "outline"], outOfBounds: "clamp", grbl: { flow: "counting" },
    });
    expect(c.limits.x).toEqual([0, 90]);
    expect(c.toolpath.zsafe).toBe(3);
    expect(c.operations).toEqual(["back", "drill", "outline"]);
    expect(c.outOfBounds).toBe("clamp");
    expect(c.grbl.flow).toBe("counting");
  });
});

describe("refusals", () => {
  test.each([
    ["no serial device", { serial: {} }, /serial\.device/],
    ["a device that is not a /dev path or COM port", { serial: { device: "tcp://evil:23" } }, /serial\.device/],
    ["a device with a shell metacharacter", { serial: { device: "/dev/ttyUSB0;rm" } }, /serial\.device/],
    ["a baud rate that is not a standard one", { serial: { device: "/dev/ttyUSB0", baud: 12345 } }, /serial\.baud/],
    ["x reversed", { limits: { x: [100, 0] } }, /limits\.x/],
    ["x empty", { limits: { x: [5, 5] } }, /limits\.x/],
    ["x not a pair", { limits: { x: [0] } }, /limits\.x/],
    ["x with a string", { limits: { x: [0, "100"] } }, /limits\.x/],
    ["a bed of 5 metres", { limits: { x: [0, 5000] } }, /limits\.x/],
    ["y reversed", { limits: { y: [75, 0] } }, /limits\.y/],
    ["zFloor above zMax", { limits: { zFloor: 11 } }, /limits\.zFloor: must be below zMax/],
    ["zFloorThrough above zFloor", { limits: { zFloorThrough: -0.1 } }, /zFloorThrough/],
    ["zMax of a metre", { limits: { zMax: 1000 } }, /limits\.zMax/],
    ["a zero feed cap", { limits: { maxFeed: 0 } }, /maxFeed/],
    ["a negative feed cap", { limits: { maxFeed: -5 } }, /maxFeed/],
    ["an absurd feed cap", { limits: { maxFeed: 1e9 } }, /maxFeed/],
    ["a negative spindle cap", { limits: { maxSpindle: -1 } }, /maxSpindle/],
    ["null limits", { limits: null }, /limits/],
    ["an unknown limits key (typo)", { limits: { zfloor: -1 } }, /zfloor|Unrecognized/i],
    ["an unknown top-level key", { limit: {} }, /limit|Unrecognized/i],
    ["a bad outOfBounds", { outOfBounds: "yolo" }, /outOfBounds/],
    ["no operations", { operations: [] }, /operations/],
    ["operations without back", { operations: ["drill"] }, /operations/],
    ["duplicate operations", { operations: ["back", "back"] }, /repeat/],
    ["operations in the wrong order", { operations: ["back", "outline", "drill"] }, /order/],
    ["an unknown operation", { operations: ["back", "engrave"] }, /operations/],
    ["a drill depth below the through-floor", { operations: ["back", "drill"], toolpath: { zdrill: -3 } }, /zdrill.*zFloorThrough/],
    ["an isolation depth below the floor", { toolpath: { zwork: -0.5 } }, /zwork.*zFloor/],
    ["a mill feed above the cap", { toolpath: { millFeed: 500 } }, /millFeed.*maxFeed/],
    ["zsafe above zMax", { toolpath: { zsafe: 20 } }, /zsafe.*zMax/],
    ["a spindle speed above the cap", { toolpath: { millSpeed: 20000 } }, /millSpeed.*maxSpindle/],
    ["an arm window of zero", { arm: { maxAgeMs: 0 } }, /arm\.maxAgeMs/],
    ["an arm check interval of zero", { arm: { checkEveryLines: 0 } }, /checkEveryLines/],
    ["a photo command without {out}", { photo: { args: ["-r", "1"] } }, /photo\.args|\{out\}/],
    ["an empty photo command", { photo: { command: "" } }, /photo\.command/],
    ["a flow that does not exist", { grbl: { flow: "turbo" } }, /grbl\.flow/],
    ["a zero job-length limit", { maxJobMinutes: 0 } , /maxJobMinutes/],
  ])("refuses %s", (_n, over, message) => {
    let err: unknown;
    try {
      parse(over as Record<string, unknown>);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MachineConfigError);
    expect((err as Error).message).toMatch(message);
  });
  test("every problem is listed, not just the first", () => {
    try {
      parse({ limits: { x: [1, 0], maxFeed: -1 }, arm: { maxAgeMs: 0 } });
    } catch (e) {
      expect((e as Error).message).toMatch(/limits\.x/);
      expect((e as Error).message).toMatch(/maxFeed/);
      expect((e as Error).message).toMatch(/arm\.maxAgeMs/);
      return;
    }
    throw new Error("accepted");
  });
  test("a config that is not an object", () => {
    for (const bad of [null, 5, "x", []]) expect(() => parseMachineConfig(bad, {})).toThrow(MachineConfigError);
  });
});

describe("loadMachineConfig", () => {
  async function withFile<T>(content: string | null, fn: (path: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), "fabswarm-cfg-"));
    try {
      const p = join(dir, "machine.json");
      if (content !== null) await writeFile(p, content);
      return await fn(p);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  test("reads and validates a JSON file", async () => {
    await withFile(JSON.stringify(base), async (p) => expect((await loadMachineConfig(p, {})).serial.device).toBe("/dev/ttyUSB0"));
  });
  test("a missing file, invalid JSON and a bad config are each a MachineConfigError that names the file", async () => {
    await withFile(null, async (p) => expect(await loadMachineConfig(p, {}).catch((e) => e)).toMatchObject({ name: "MachineConfigError", message: expect.stringContaining(p) }));
    await withFile("{ not json", async (p) => expect((await loadMachineConfig(p, {}).catch((e) => e)).message).toMatch(/not valid JSON/));
    await withFile(JSON.stringify({ ...base, limits: { maxFeed: -1 } }), async (p) => expect((await loadMachineConfig(p, {}).catch((e) => e)).message).toMatch(/maxFeed/));
  });
  test("applies the armed-file override", async () => {
    await withFile(JSON.stringify(base), async (p) => expect((await loadMachineConfig(p, { armedFile: "/x/ARMED" })).arm.file).toBe("/x/ARMED"));
  });
});
