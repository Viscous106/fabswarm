import { describe, expect, test } from "vitest";
import { assertMarlinLine, linearizeArc, MarlinController, MarlinError, type MarlinOptions, Relay, type RelayOptions, toMarlin, withChecksum } from "../src/marlin.ts";
import { clampGcode, type Limits } from "../src/safety.ts";
import { FakeMarlin, type FakeMarlinOptions, FakeRelay, type FakeRelayOptions } from "../src/testing.ts";

const LIMITS: Limits = { x: [0, 100], y: [0, 75], zFloor: -0.2, zMax: 10, maxFeed: 300, maxSpindle: 10000 };
const D = { rapidFeed: 600, arcSegmentMm: 0.2 };
const FAST: MarlinOptions = { startTimeoutMs: 30, connectTimeoutMs: 500, ackTimeoutMs: 500, gatePollMs: 1, maxPauseMs: 200 };
const RELAY: RelayOptions = { bootMs: 0 };

// What pcb2gcode emits for one isolation pass, through the real safety clamp, as the machine would stream it.
const PROGRAM = clampGcode(
  ["G94", "G21", "G90", "G0 Z5", "G0 X10 Y10", "S10000 M3", "G4 P2", "G1 F100 Z-0.05", "G1 X20 Y10", "G2 X30 Y10 I5 J0", "G1 X30 Y20", "G0 Z5", "M5", "M2"].join("\n"),
  LIMITS,
).lines;

async function setup(fo: FakeMarlinOptions = {}, ro: FakeRelayOptions = {}, mo: MarlinOptions = {}, relayOpts: RelayOptions = {}) {
  const fake = new FakeMarlin(fo);
  const relayPort = new FakeRelay(ro);
  const relay = new Relay(relayPort, { ...RELAY, ...relayOpts });
  const ctl = new MarlinController(fake, relay, { ...FAST, ...mo });
  return { fake, relayPort, ctl };
}
const failure = async (p: Promise<unknown>): Promise<MarlinError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(MarlinError);
    return e as MarlinError;
  }
  throw new Error("expected a MarlinError");
};
// The machine must never be heated or homed, and nothing must ever drive an extruder, whatever happens.
const NEVER = /^(M10[4-9]|M1[49]0|M190|M303|G28|G29|T\d)|\sE[-\d.]/;
const neverUnsafe = (fake: FakeMarlin) => expect(fake.commands.filter((c) => NEVER.test(c))).toEqual([]);

describe("the Marlin dialect (from the clamp's output)", () => {
  test("feeds ride on every move, G0 gets the rapid feed, dwell becomes milliseconds, the spindle becomes relay steps", () => {
    const steps = toMarlin(PROGRAM, D);
    const gcode = steps.filter((s) => s.kind === "gcode").map((s) => (s as { line: string }).line);
    expect(gcode[0]).toBe("G90");
    expect(gcode).toContain("G0 Z5 F600");
    expect(gcode).toContain("G4 P2000");
    expect(gcode).toContain("G1 Z-0.05 F100");
    expect(gcode.every((l) => !/^(G21|G94|G17|G54|F|S|M3|M5|M2|M30)\b/.test(l))).toBe(true);
    expect(gcode.filter((l) => /^G[01] /.test(l)).every((l) => / F\d/.test(l))).toBe(true);
    const spindle = steps.filter((s) => s.kind === "spindle").map((s) => (s as { on: boolean }).on);
    expect(spindle).toEqual([false, true, false, false]); // the clamp's preamble M5, M3, M5, the end of the program
    // the spindle comes on before the first cut, and the dwell (spin-up) follows it
    const iOn = steps.findIndex((s) => s.kind === "spindle" && s.on);
    expect(steps.findIndex((s) => s.kind === "gcode" && s.line === "G4 P2000")).toBeGreaterThan(iOn);
    expect(steps.findIndex((s) => s.kind === "gcode" && s.line.startsWith("G1"))).toBeGreaterThan(iOn);
  });

  test("an arc becomes short straight segments that stay on the circle and end exactly on its end point", () => {
    const gcode = toMarlin(PROGRAM, D).filter((s) => s.kind === "gcode").map((s) => (s as { line: string }).line);
    const arc = gcode.slice(gcode.indexOf("G1 X20 Y10 F100") + 1, gcode.indexOf("G1 X30 Y20 F100"));
    expect(arc.length).toBeGreaterThanOrEqual(Math.ceil((Math.PI * 5) / 0.2));
    expect(arc.at(-1)).toBe("G1 X30 Y10 F100");
    for (const l of arc) {
      const [x, y] = [Number(/X([-\d.]+)/.exec(l)![1]), Number(/Y([-\d.]+)/.exec(l)![1])];
      expect(Math.hypot(x - 25, y - 10)).toBeCloseTo(5, 3);
      expect(y).toBeGreaterThanOrEqual(10 - 1e-9); // G2 from (20,10) to (30,10) about (25,10) goes over the top, clockwise
    }
  });

  test("linearizeArc: direction, full circles, helical Z and segment length", () => {
    const from = { x: 1, y: 0, z: 0 };
    const ccw = linearizeArc(from, { x: 0, y: 1, z: 0 }, -1, 0, false, 0.1);
    expect(ccw.every((p) => p.x >= -1e-9 && p.y >= -1e-9)).toBe(true); // a quarter turn counter-clockwise stays in the first quadrant
    const cw = linearizeArc(from, { x: 0, y: 1, z: 0 }, -1, 0, true, 0.1);
    expect(cw.length).toBeGreaterThan(ccw.length * 2); // three quarters the other way
    const full = linearizeArc(from, { x: 1, y: 0, z: -1 }, -1, 0, false, 0.5);
    expect(full.length).toBe(Math.ceil((2 * Math.PI) / 0.5));
    expect(full.at(-1)).toEqual({ x: 1, y: 0, z: -1 });
    const mid = Math.floor(full.length / 2);
    expect(full[mid]!.z).toBeCloseTo(-(mid + 1) / full.length, 6); // the (mid+1)-th point of n
    let prev = from;
    for (const p of full) {
      expect(Math.hypot(p.x - prev.x, p.y - prev.y)).toBeLessThanOrEqual(0.5 + 1e-9);
      prev = p;
    }
  });

  test("anything outside the clamp's subset is refused, with its line", () => {
    for (const bad of ["M7", "G28", "T1", "M104 S200", "G38.2 Z-5"]) {
      const e = (() => {
        try {
          toMarlin(["G21", "G90", bad], D);
        } catch (x) {
          return x as MarlinError;
        }
        return null;
      })();
      expect(e?.code, bad).toBe("BAD_LINE");
      expect(e?.programLine).toBe(2);
    }
    expect(() => toMarlin(["G1 X5"], D)).toThrow(/before any feed/);
    expect(() => toMarlin(["F100", "G2 X5 Y5 I1 J0"], D)).toThrow(/unknown position/);
  });

  test("the allow-list: no heater, fan, extruder, homing, tool, SD or comment ever reaches Marlin", () => {
    for (const ok of ["G0 X1 F600", "G1 Z-0.1 F100", "G4 P2000", "G90", "G92 X0 Y0 Z0", "G92 Z0", "M17", "M84 S0", "M110 N0", "M115", "M400", "M410"]) expect(() => assertMarlinLine(ok)).not.toThrow();
    for (const bad of ["M104 S200", "M109 S200", "M140 S60", "M190 S60", "M106 S255", "M107", "G28", "G28 Z", "G29", "G1 X5 E1", "T0", "M30", "M84", "M18", "G10", "G1 X5 ; hi", "M303 E0", "G1 X1\nM104"]) {
      expect(() => assertMarlinLine(bad), bad).toThrow(MarlinError);
    }
  });

  test("checksums follow Marlin's XOR rule (the fake rejects anything else)", () => {
    expect(withChecksum(1, "M110 N0")).toMatch(/^N1 M110 N0\*\d+$/);
    expect(withChecksum(0, "M115")).toBe(`N0 M115*${[..."N0 M115"].reduce((a, c) => a ^ c.charCodeAt(0), 0)}`);
  });
});

describe("MarlinController", () => {
  test("connect: relay off first, line numbers reset, Marlin identified", async () => {
    const { fake, relayPort, ctl } = await setup();
    const r = await ctl.connect();
    expect(r.firmware).toMatch(/^Marlin 2\.1/);
    expect(relayPort.writes).toEqual(["OFF"]);
    expect(fake.commands.slice(0, 2)).toEqual(["M110 N0", "M115"]);
    expect(fake.written[0]).toMatch(/^N0 M110 N0\*\d+\n$/);
    await ctl.close();
    expect(fake.closed && relayPort.closed).toBe(true);
  });

  test("a board that does not reset on open is still found; a firmware that is not Marlin is refused", async () => {
    const quiet = await setup({ noStart: true });
    await expect(quiet.ctl.connect()).resolves.toMatchObject({ firmware: expect.stringMatching(/Marlin/) });
    const other = await setup({ firmware: "RepRapFirmware 3.4" });
    expect((await failure(other.ctl.connect())).code).toBe("UNSUPPORTED_FIRMWARE");
  });

  test("a job: zero where the operator touched off, cut with the spindle on, wait for the moves before switching it, end with it off", async () => {
    const { fake, relayPort, ctl } = await setup();
    await ctl.connect();
    const progress: number[] = [];
    await ctl.stream(PROGRAM, { onProgress: (p) => progress.push(p.acked) });
    const cmds = fake.commands.slice(2);
    expect(cmds.slice(0, 4)).toEqual(["G90", "M84 S0", "M17", "G92 X0 Y0 Z0"]);
    expect(relayPort.writes).toEqual(["OFF", "OFF", "ON", "OFF", "OFF"]); // connect, preamble M5, M3, M5, end
    expect(relayPort.on).toBe(false);
    // every relay switch is preceded by an M400 (all queued moves finished)
    expect(cmds.filter((c) => c === "M400").length).toBeGreaterThanOrEqual(4);
    expect(cmds.at(-1)).toBe("M400");
    expect(progress.at(-1)).toBe(progress.length);
    neverUnsafe(fake);
    // a second operation (a new bit, re-touched): Z only
    await ctl.stream(PROGRAM);
    expect(fake.commands.filter((c) => c.startsWith("G92"))).toEqual(["G92 X0 Y0 Z0", "G92 Z0"]);
    await ctl.close();
  });

  test("a corrupted line is resent once and the job carries on, without running anything twice", async () => {
    const { fake, ctl } = await setup({ corruptOnce: 7 });
    await ctl.connect();
    await ctl.stream(PROGRAM);
    const sentN7 = fake.written.filter((w) => w.startsWith("N7 "));
    expect(sentN7).toHaveLength(2);
    const plain = await setup();
    await plain.ctl.connect();
    await plain.ctl.stream(PROGRAM);
    expect(fake.commands).toEqual(plain.fake.commands);
  });

  test.each([
    ["Unknown command", { unknown: /^G1 X20/ }, "UNKNOWN_COMMAND"],
    ["an Error: line", { errorOn: /^G1 X20/ }, "ERROR"],
    ["a kill", { killOn: /^G1 X20/ }, "KILLED"],
    ["the printer's own screen cancelling", { actionOn: { match: /^G1 X20/, action: "cancel" } }, "CANCELLED"],
    ["a reset mid-command", { restartOn: /^G1 X20/ }, "KILLED"],
    ["silence", { silentOn: /^G1 X20/ }, "TIMEOUT"],
  ] as [string, FakeMarlinOptions, string][])("%s aborts: nothing more is sent, the relay goes off, M410 quickstop", async (_l, fo, code) => {
    const { fake, relayPort, ctl } = await setup(fo, {}, { ackTimeoutMs: 100 });
    await ctl.connect();
    const e = await failure(ctl.stream(PROGRAM));
    expect(e.code).toBe(code);
    expect(e.abort).toMatchObject({ relayOff: "sent", quickstop: true });
    expect(relayPort.on).toBe(false);
    expect(relayPort.writes.at(-1)).toBe("OFF");
    expect(fake.quickstopped).toBe(true);
    const failedAt = fake.written.findIndex((w) => / G1 X20 /.test(w));
    expect(fake.written.slice(failedAt + 1).every((w) => w === "M410\n")).toBe(true);
    neverUnsafe(fake);
    await ctl.close();
  });

  test("busy keepalives keep a long command alive; real silence still times out", async () => {
    const { fake, ctl } = await setup({ manualAck: /^M400$/ }, {}, { ackTimeoutMs: 120 });
    await ctl.connect();
    const run = ctl.stream(["G21", "G90", "G0 Z5", "M5"]);
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 70));
      fake.emit("echo:busy: processing");
    }
    fake.ack(); // the M400 before the relay switch
    await new Promise((r) => setTimeout(r, 5));
    fake.ack(); // the final M400
    await expect(run).resolves.toBeDefined(); // 280 ms of work against a 120 ms timeout
  });

  test("a disarmed gate stops sending until it returns; a long pause cancels the job", async () => {
    const { fake, ctl } = await setup();
    await ctl.connect();
    let armed = true;
    const run = ctl.stream(PROGRAM, { gate: () => armed, gateEvery: 1 });
    await new Promise((r) => setTimeout(r, 1));
    armed = false;
    await new Promise((r) => setTimeout(r, 40));
    const during = fake.commands.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(fake.commands.length).toBe(during);
    armed = true;
    await run;
    const stuck = await setup();
    await stuck.ctl.connect();
    const e = await failure(stuck.ctl.stream(PROGRAM, { gate: () => false }));
    expect(e.code).toBe("TIMEOUT");
    expect(stuck.fake.commands.slice(2)).toEqual([]);
  });

  test("cancel() mid-job: CANCELLED, relay off, quickstop", async () => {
    const { fake, relayPort, ctl } = await setup({ manualAck: /^G1 X20/ });
    await ctl.connect();
    const run = ctl.stream(PROGRAM);
    await new Promise((r) => setTimeout(r, 20));
    const report = await ctl.cancel();
    const e = await failure(run);
    expect(e.code).toBe("CANCELLED");
    expect(report).toMatchObject({ relayOff: "sent", quickstop: true });
    expect(relayPort.on).toBe(false);
    expect(fake.quickstopped).toBe(true);
  });

  test("a relay that must confirm: confirmed when it answers, an abort when it does not", async () => {
    const ok = await setup({}, { reply: true }, {}, { reply: /^(ON|OFF)$/, replyTimeoutMs: 100 });
    await ok.ctl.connect();
    await ok.ctl.stream(PROGRAM);
    const bad = await setup({}, { reply: true, wrongReply: true }, {}, { reply: /^(ON|OFF)$/, replyTimeoutMs: 100 });
    expect((await failure(bad.ctl.connect())).code).toBe("RELAY");
  });

  test("a write failure aborts with IO", async () => {
    const { ctl } = await setup({ failWrites: true });
    expect((await failure(ctl.connect())).code).toBe("IO");
  });

  test("lines split across chunks and CR LF endings are reassembled", async () => {
    const { fake, ctl } = await setup({ chunk: 3 });
    await ctl.connect();
    await ctl.stream(PROGRAM);
    expect(fake.commands.length).toBeGreaterThan(10);
  });
});
