import { afterEach, describe, expect, test, vi } from "vitest";
import { GrblController, GrblError, parseStatus, type GrblOptions } from "../src/grbl.ts";
import { FakeGrbl, flush, type FakeOptions } from "../src/testing.ts";

const FAST: GrblOptions = { statusIntervalMs: 0, finishPollMs: 1, gatePollMs: 1, holdSettleMs: 50, resetTimeoutMs: 200, silenceTimeoutMs: 500 };
async function setup(fo: FakeOptions = {}, go: GrblOptions = {}) {
  const fake = new FakeGrbl(fo);
  const ctl = new GrblController(fake, { ...FAST, ...go });
  await ctl.connect();
  return { fake, ctl };
}
const PROGRAM = ["M3 S1000", "G0 X1 Y1", "G1 X5 Y5", "G1 X9 Y9", "G0 Z5", "M5"];
const caught = async (p: Promise<unknown>): Promise<GrblError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(GrblError);
    return e as GrblError;
  }
  throw new Error("expected the stream to fail");
};
const order = (written: string[], ...needles: string[]) => {
  let at = -1;
  for (const n of needles) {
    const i = written.indexOf(n, at + 1);
    expect(i, `${JSON.stringify(n)} after index ${at} in ${JSON.stringify(written)}`).toBeGreaterThan(at);
    at = i;
  }
};
afterEach(() => vi.useRealTimers());

describe("parseStatus", () => {
  test("understands GRBL 1.1 status reports", () => {
    expect(parseStatus("<Idle|MPos:0.000,0.000,0.000|FS:0,0>")).toMatchObject({ state: "Idle", sub: undefined, mpos: [0, 0, 0] });
    expect(parseStatus("<Hold:0|WPos:1.5,-2,3|Bf:15,127>")).toMatchObject({ state: "Hold", sub: 0, wpos: [1.5, -2, 3] });
    expect(parseStatus("<Alarm>")).toMatchObject({ state: "Alarm" });
    expect(parseStatus("<Door:1|MPos:0,0,0>")).toMatchObject({ state: "Door", sub: 1 });
    expect(parseStatus("<Run|MPos:1,2,3|FS:500,10000|Ov:100,100,100>")).toMatchObject({ state: "Run" });
  });
  test("rejects everything else", () => {
    for (const s of ["ok", "<>", "<Idle", "Idle>", "<1dle>", "error:3", "", "<Idle|MPos:a,b>x"]) expect(parseStatus(s)).toBeNull();
  });
});

describe("connect", () => {
  test("soft-resets, reads the banner and returns the version", async () => {
    const fake = new FakeGrbl();
    const ctl = new GrblController(fake, FAST);
    expect(await ctl.connect()).toEqual({ version: "1.1h" });
    expect(fake.written).toEqual(["\x18"]);
  });
  test("does not home unless configured, and homes with $H when it is", async () => {
    const a = await setup();
    expect(a.fake.written.join("")).not.toContain("$H");
    const fake = new FakeGrbl();
    const ctl = new GrblController(fake, { ...FAST, home: true });
    // the fake treats $H as a gcode line: acknowledge it
    const p = ctl.connect();
    await flush();
    await flush();
    expect(fake.written).toContain("$H\n");
    await p;
  });
  test("refuses a controller that is not GRBL 1.x", async () => {
    const marlin = new GrblController(new FakeGrbl({ banner: "Marlin 2.1.2" }), { ...FAST, connectTimeoutMs: 50 });
    expect((await caught(marlin.connect())).code).toBe("TIMEOUT"); // never says "Grbl": reads as the wrong device
    const old = new GrblController(new FakeGrbl({ banner: "Grbl 0.9j ['$' for help]" }), FAST);
    expect((await caught(old.connect())).code).toBe("UNSUPPORTED_FIRMWARE");
  });
  test("times out with a useful message when nothing answers", async () => {
    vi.useFakeTimers();
    const fake = new FakeGrbl({ noBannerOnReset: true });
    const ctl = new GrblController(fake, { ...FAST, connectTimeoutMs: 1000 });
    const p = caught(ctl.connect());
    await vi.advanceTimersByTimeAsync(1100);
    const e = await p;
    expect(e.code).toBe("TIMEOUT");
    expect(e.message).toMatch(/banner/);
  });
  test("streaming before connecting is refused", async () => {
    const ctl = new GrblController(new FakeGrbl(), FAST);
    expect((await caught(ctl.stream(["G0 X1"]))).code).toBe("NOT_READY");
  });
});

describe("simple ok/ack flow", () => {
  test("sends one line at a time and waits for each ok", async () => {
    const { fake, ctl } = await setup({ manualAck: true });
    const progress: number[] = [];
    const p = ctl.stream(PROGRAM, { onProgress: (x) => progress.push(x.acked) });
    await flush();
    expect(fake.lines).toEqual(["M3 S1000"]);
    fake.ack();
    await flush();
    expect(fake.lines).toEqual(["M3 S1000", "G0 X1 Y1"]);
    for (let i = 0; i < 5; i++) {
      fake.ack();
      await flush();
    }
    const r = await p;
    expect(r).toMatchObject({ total: 6, acked: 6 });
    expect(progress).toEqual([1, 2, 3, 4, 5, 6]);
    expect(fake.lines).toEqual([...PROGRAM, "M5"]); // the streamer adds its own final M5 once the machine is idle
  });
  test("a clean run ends with the spindle off, after the machine reports Idle", async () => {
    const { fake, ctl } = await setup({ runPolls: 3 });
    await ctl.stream(["M3 S1000", "G1 X5 F100"]);
    expect(fake.spindleOn).toBe(false);
    expect(fake.lines.at(-1)).toBe("M5"); // the explicit final M5
    expect(fake.written.filter((w) => w === "?").length).toBeGreaterThanOrEqual(4); // 1 before + >=3 Run polls + final Idle
  });
  test("tolerates CRLF, one-character chunks, garbage and [MSG:] lines", async () => {
    const { fake, ctl } = await setup({ chunk: 1, garbage: true });
    const r = await ctl.stream(PROGRAM);
    expect(r.acked).toBe(6);
    expect(fake.lines.slice(0, 6)).toEqual(PROGRAM);
    expect(ctl.garbage).toBeGreaterThan(0);
    expect(ctl.messages).toContain("[MSG:chatter]");
  });
  test("a progress callback that throws does not stop the job", async () => {
    const { ctl } = await setup();
    const r = await ctl.stream(PROGRAM, { onProgress: () => { throw new Error("boom"); } });
    expect(r.acked).toBe(6);
  });
  test("refuses to start unless GRBL is Idle, and says why; nothing but ? is sent", async () => {
    const { fake, ctl } = await setup({ initialState: "Alarm" });
    const e = await caught(ctl.stream(PROGRAM));
    expect(e.code).toBe("NOT_IDLE");
    expect(e.message).toMatch(/Alarm.*never unlocks/);
    expect(fake.lines).toEqual([]);
    expect(fake.written).toEqual(["\x18", "?"]);
  });
  test("refuses lines that are not plain G-code before sending anything", async () => {
    const { fake, ctl } = await setup();
    for (const bad of ["$H", "$X", "G0 X1 !", "G0 X1 ?", "G0 X1 ~", "G0 X1\x18", "G0 X1 (c)", "G0 X1;c", "G0 X1\nG0 X2", "", "G0 X" + "1".repeat(80)]) {
      const e = await caught(ctl.stream(["G0 X0", bad]));
      expect(e.code).toBe("BAD_LINE");
      expect(e.programLine).toBe(1);
    }
    expect(fake.lines).toEqual([]);
    expect(fake.written).toEqual(["\x18"]); // not even a status query: validation comes first
  });
  test("an empty program is refused, and so is a second program while one streams", async () => {
    const { ctl } = await setup({ manualAck: true });
    expect((await caught(ctl.stream([]))).code).toBe("BAD_LINE");
    const p = ctl.stream(PROGRAM);
    await flush();
    expect((await caught(ctl.stream(["G0 X1"]))).code).toBe("BUSY");
    p.catch(() => {});
    await ctl.cancel();
  });
});

describe("counting flow (127-byte RX buffer)", () => {
  test("keeps several lines in flight but never more than 127 unacknowledged bytes", async () => {
    const { fake, ctl } = await setup({ manualAck: true }, { flow: "counting" });
    const prog = ["M3 S1000", ...Array.from({ length: 60 }, (_, i) => `G1 X${i % 90} Y${(i * 7) % 70} F200`)];
    const p = ctl.stream(prog);
    await flush();
    expect(fake.unacked).toBeGreaterThan(3);
    expect(fake.rxUsed).toBeLessThanOrEqual(127);
    // acknowledge one line at a time, as the controller would: it can then send more, never overrunning
    while (fake.lines.length < prog.length || fake.unacked > 0) {
      fake.ack();
      await flush();
    }
    await p;
    expect(fake.maxRx).toBeLessThanOrEqual(127);
    expect(fake.lines.slice(0, prog.length)).toEqual(prog);
  });
  test("an error mid-way stops sending although lines are already in flight", async () => {
    const { fake, ctl } = await setup({ errorOnLine: { n: 4, code: 20 } }, { flow: "counting" });
    const e = await caught(ctl.stream(Array.from({ length: 50 }, (_, i) => `G1 X${i} F100`)));
    expect(e.grblCode).toBe(20);
    expect(fake.lines.length).toBeLessThan(50);
    expect(fake.spindleOn).toBe(false);
  });
});

describe("faults: stop, feed hold, reset, M5, and say what GRBL said", () => {
  test("an error:N mid-program", async () => {
    const { fake, ctl } = await setup({ errorOnLine: { n: 3, code: 20 } });
    const e = await caught(ctl.stream(["M3 S1000", "G0 X1", "G0 X2", "G0 X3", "G0 X4"]));
    expect(e.code).toBe("ERROR");
    expect(e.grblCode).toBe(20);
    expect(e.programLine).toBe(2);
    expect(e.message).toMatch(/error:20 \(Unsupported or invalid g-code command\) on program line 3: "G0 X2"/);
    expect(fake.lines).toEqual(["M3 S1000", "G0 X1", "G0 X2", "M5"]); // nothing after the error; M5 from the abort
    order(fake.written, "!", "\x18", "M5\n");
    expect(fake.spindleOn).toBe(false);
    expect(e.abort).toMatchObject({ feedHold: true, reset: true, resetConfirmed: true, spindleOff: "confirmed" });
  });
  test("an ALARM:N", async () => {
    const { fake, ctl } = await setup({ alarmOnLine: { n: 2, code: 1 } });
    const e = await caught(ctl.stream(["M3 S1000", "G0 X1", "G0 X2"]));
    expect(e.code).toBe("ALARM");
    expect(e.grblCode).toBe(1);
    expect(e.message).toMatch(/ALARM:1 \(Hard limit triggered\)/);
    order(fake.written, "!", "\x18");
    expect(fake.spindleOn).toBe(false);
  });
  test("a status report of Alarm or Door", async () => {
    for (const [state, code] of [["Alarm", "ALARM"], ["Door", "DOOR"]] as const) {
      const { fake, ctl } = await setup({ manualAck: true });
      const p = caught(ctl.stream(PROGRAM));
      await flush();
      fake.state = state;
      await ctl.requestStatus(100); // any status report carries it
      const e = await p;
      expect(e.code).toBe(code);
      order(fake.written, "!", "\x18");
    }
  });
  test("an error:9 on M5 after the reset (alarm lock) is reported as reset-only", async () => {
    const { fake, ctl } = await setup({ errorOnLine: { n: 2, code: 20 }, m5Error: 9 });
    const e = await caught(ctl.stream(["M3 S1000", "G0 X1", "G0 X2"]));
    expect(e.abort?.spindleOff).toBe("reset-only");
    expect(fake.spindleOn).toBe(false); // the reset stopped it
  });
  test("the GRBL banner in the middle of a job means it reset by itself", async () => {
    const { fake, ctl } = await setup({ manualAck: true });
    const p = caught(ctl.stream(PROGRAM));
    await flush();
    fake.spontaneousBanner();
    const e = await p;
    expect(e.code).toBe("RESET");
    expect(e.message).toMatch(/reset by itself/);
  });
  test("a serial write failure while sending a line is a fault with the abort sequence, not a hang", async () => {
    const { fake, ctl } = await setup({ failLineWrites: true });
    const e = await caught(ctl.stream(PROGRAM));
    expect(e.code).toBe("IO");
    expect(e.message).toMatch(/serial write failed.*device unplugged/);
    order(fake.written, "!", "\x18"); // the realtime bytes still got through
    expect(fake.lines).toEqual(["M5"]);
  });
  test("a serial write failure before anything is sent (the status query) is an IO error too", async () => {
    const { fake, ctl } = await setup();
    (fake as unknown as { o: FakeOptions }).o.failWrites = true;
    expect((await caught(ctl.stream(PROGRAM))).code).toBe("IO");
  });
  test("after any abort the controller must be reconnected before streaming again", async () => {
    const { ctl } = await setup({ errorOnLine: { n: 1, code: 22 } });
    await caught(ctl.stream(["G1 X1"]));
    expect((await caught(ctl.stream(["G0 X1"]))).code).toBe("NOT_READY");
    await ctl.connect();
    // (the fake only errors once) a program now runs
    expect((await ctl.stream(["G0 X1"])).acked).toBe(1);
  });
});

describe("timeouts", () => {
  test("a controller that goes silent is detected, and the abort sequence is still attempted", async () => {
    vi.useFakeTimers();
    const { fake, ctl } = await setup({ silentAfter: 2 }, { statusIntervalMs: 100, silenceTimeoutMs: 1000, resetTimeoutMs: 500, holdSettleMs: 300 });
    const p = caught(ctl.stream(["M3 S1000", "G0 X1", "G0 X2", "G0 X3"]));
    await vi.advanceTimersByTimeAsync(5000);
    const e = await p;
    expect(e.code).toBe("TIMEOUT");
    expect(e.message).toMatch(/no data from GRBL/);
    order(fake.written, "!", "\x18", "M5\n");
    expect(e.abort).toMatchObject({ feedHold: true, reset: true, resetConfirmed: false, spindleOff: "unknown" });
  });
  test("a line that is never acknowledged times out (ack timeout)", async () => {
    vi.useFakeTimers();
    const { ctl } = await setup({ manualAck: true }, { statusIntervalMs: 100, ackTimeoutMs: 2000, silenceTimeoutMs: 100_000, resetTimeoutMs: 200, holdSettleMs: 100 });
    const p = caught(ctl.stream(PROGRAM));
    await vi.advanceTimersByTimeAsync(3000);
    expect((await p).message).toMatch(/did not acknowledge a line within 2000 ms/);
  });
  test("polling the status while streaming keeps a busy-but-alive controller from timing out", async () => {
    vi.useFakeTimers();
    const { fake, ctl } = await setup({ manualAck: true }, { statusIntervalMs: 100, silenceTimeoutMs: 1000, ackTimeoutMs: 1_000_000 });
    const p = ctl.stream(PROGRAM);
    await vi.advanceTimersByTimeAsync(10_000); // 10 s with no ok, but the status answers
    expect(fake.written.filter((w) => w === "?").length).toBeGreaterThan(50);
    for (let i = 0; i < 6; i++) {
      fake.ack();
      await vi.advanceTimersByTimeAsync(10);
    }
    await expect(p).resolves.toMatchObject({ acked: 6 });
  });
});

describe("cancel", () => {
  test("feed hold, reset, M5, in that order, with the spindle really off", async () => {
    const { fake, ctl } = await setup({ manualAck: true });
    const p = caught(ctl.stream(PROGRAM));
    await flush();
    fake.ack(); // M3 acknowledged: the spindle is on
    await flush();
    expect(fake.spindleOn).toBe(true);
    const rep = await ctl.cancel();
    expect(rep).toMatchObject({ feedHold: true, reset: true, resetConfirmed: true, spindleOff: "confirmed" });
    order(fake.written, "!", "\x18", "M5\n");
    expect(fake.spindleOn).toBe(false);
    const e = await p;
    expect(e.code).toBe("CANCELLED");
    expect(fake.lines.filter((l) => l !== "M5")).toEqual(["M3 S1000", "G0 X1 Y1"]);
  });
  test("is safe when idle and when called twice", async () => {
    const { fake, ctl } = await setup();
    const [a, b] = await Promise.all([ctl.cancel(), ctl.cancel()]);
    expect(a).toBe(b);
    expect(fake.written.filter((w) => w === "\x18")).toHaveLength(2); // one from connect, one from the (single) abort
  });
});

describe("gate (the arm switch)", () => {
  test("is asked before the first line and then every N lines", async () => {
    const { ctl } = await setup();
    const asked: number[] = [];
    await ctl.stream(Array.from({ length: 9 }, (_, i) => `G1 X${i} F100`), { gate: (i) => (asked.push(i), true), gateEvery: 4 });
    expect(asked).toEqual([0, 4, 8]);
  });
  test("a closed gate before the first line sends nothing, and does not feed-hold", async () => {
    const { fake, ctl } = await setup();
    let open = false;
    const p = ctl.stream(PROGRAM, { gate: () => open });
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.lines).toEqual([]);
    expect(fake.written).not.toContain("!");
    open = true;
    await p;
    expect(fake.lines.slice(0, 6)).toEqual(PROGRAM);
  });
  test("closing mid-job feed-holds, sends nothing more, and resumes with ~ when it reopens", async () => {
    const { fake, ctl } = await setup();
    let open = true;
    const p = ctl.stream(Array.from({ length: 8 }, (_, i) => (i === 0 ? "M3 S1000" : `G1 X${i} F100`)), {
      gateEvery: 2,
      gate: (i) => (i === 4 ? open : true),
    });
    // let it run to line 4, which closes the gate
    open = false;
    await new Promise((r) => setTimeout(r, 30));
    expect(fake.written).toContain("!");
    expect(fake.lines.length).toBe(4);
    expect(fake.written).not.toContain("~");
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.lines.length).toBe(4); // still paused
    open = true;
    await p;
    order(fake.written, "!", "~");
    expect(fake.lines.slice(0, 8)).toHaveLength(8);
  });
  test("a pause that lasts too long cancels the job with the spindle off", async () => {
    const { fake, ctl } = await setup({}, { maxPauseMs: 30 });
    const e = await caught(ctl.stream(["M3 S1000", "G1 X1 F100", "G1 X2 F100", "G1 X3 F100"], { gate: (i) => i < 2 }));
    expect(e.code).toBe("TIMEOUT");
    expect(e.message).toMatch(/not armed/);
    order(fake.written, "!", "\x18", "M5\n");
    expect(fake.spindleOn).toBe(false);
  });
});

describe("transport", () => {
  test("close() detaches the listener and closes the port", async () => {
    const { fake, ctl } = await setup();
    await ctl.close();
    expect(fake.closed).toBe(true);
    await ctl.close(); // idempotent
  });
});
