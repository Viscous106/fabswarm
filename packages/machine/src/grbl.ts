// A GRBL 1.1 streamer over a Transport.
//
// Flow control (choose with `flow`):
//   "simple"   (default): send one line, wait for its `ok` (or `error:N`), send the next. This is the ok/ack protocol from the
//              issue. It is slow on many tiny segments (a round trip per line) but cannot overrun anything.
//   "counting": GRBL's character-counting protocol. Lines are sent while the bytes still unacknowledged (line + newline)
//              fit in GRBL's 128-byte serial RX buffer (127 usable); each `ok`/`error` frees the oldest line's bytes.
//
// Safety behaviour: on ANY `error:N`, `ALARM:N`, unexpected reset, door, timeout, write failure or cancel, streaming stops and
// the abort sequence runs: feed hold (`!`), wait for the hold to settle, soft reset (^X, which stops the spindle in GRBL), then
// `M5` as a belt-and-braces. The GRBL error text is surfaced in the thrown GrblError. It never homes unless `home` is set,
// never unlocks an alarm (`$X`), and refuses to stream a line that is not plain G-code (no `$` settings, no realtime bytes).
//
// Not exercised against a real GRBL: see README. The wire behaviour below follows the GRBL 1.1 interface documentation.
import type { Transport } from "./transport.ts";

export const GRBL_ERRORS: Record<number, string> = {
  1: "Expected command letter", 2: "Bad number format", 3: "Invalid $ statement", 4: "Negative value", 5: "Setting disabled",
  6: "Step pulse too short", 7: "Failed to read EEPROM settings", 8: "Command requires idle state", 9: "G-code locked out during alarm or jog state",
  10: "Soft limits require homing", 11: "Max characters per line exceeded", 12: "Setting exceeds max step rate", 13: "Safety door detected as opened",
  14: "Build info or startup line exceeded EEPROM line length limit", 15: "Jog target exceeds machine travel", 16: "Jog command with no '=' or contains prohibited g-code",
  17: "Laser mode requires PWM output", 20: "Unsupported or invalid g-code command", 21: "More than one g-code command from same modal group",
  22: "Feed rate has not yet been set or is undefined", 23: "G-code command requires an integer value", 24: "Two G-code commands that both require the use of the XYZ axis words",
  25: "G-code word repeated in the block", 26: "G-code command requires XYZ axis words", 27: "N line number value is not within valid range",
  28: "G-code command is missing a required value word", 29: "G59.x work coordinate systems are not supported", 30: "G53 only allowed with G0 and G1",
  31: "Axis words found in block when no command or current modal state uses them", 32: "G2/G3 arcs require at least one in-plane axis word",
  33: "Motion command target is invalid", 34: "Arc radius value is invalid", 35: "G2/G3 arcs require at least one in-plane offset word",
  36: "Unused value words found in block", 37: "G43.1 dynamic tool length offset is not assigned to configured tool length axis", 38: "Tool number greater than max supported value",
};

export const GRBL_ALARMS: Record<number, string> = {
  1: "Hard limit triggered", 2: "G-code motion target exceeds machine travel", 3: "Reset while in motion, position is unknown",
  4: "Probe fail: not in the expected initial state", 5: "Probe fail: no contact", 6: "Homing fail: reset during cycle",
  7: "Homing fail: safety door opened", 8: "Homing fail: pull-off failed", 9: "Homing fail: could not find limit switch",
};

export type GrblErrorCode = "ERROR" | "ALARM" | "DOOR" | "TIMEOUT" | "RESET" | "CANCELLED" | "IO" | "NOT_IDLE" | "NOT_READY" | "BAD_LINE" | "UNSUPPORTED_FIRMWARE" | "BUSY";

export interface AbortReport {
  feedHold: boolean; // `!` was written
  reset: boolean; // ^X was written
  resetConfirmed: boolean; // the GRBL banner came back after it
  spindleOff: "confirmed" | "reset-only" | "unknown"; // confirmed: M5 acknowledged; reset-only: GRBL refused M5 (alarm lock) but the reset itself stops the spindle; unknown: no proof
  notes: string[];
}

export class GrblError extends Error {
  code: GrblErrorCode;
  grblCode: number | undefined;
  programLine: number | undefined; // 0-based index in the streamed program of the line GRBL rejected
  text: string | undefined; // that line
  abort: AbortReport | undefined;
  constructor(code: GrblErrorCode, message: string, extra: { grblCode?: number; programLine?: number; text?: string } = {}) {
    super(message);
    this.name = "GrblError";
    this.code = code;
    this.grblCode = extra.grblCode;
    this.programLine = extra.programLine;
    this.text = extra.text;
  }
}

export interface GrblStatus {
  state: string; // Idle, Run, Hold, Jog, Alarm, Door, Check, Home, Sleep
  sub: number | undefined; // Hold:0 (complete) / Hold:1 (in progress), Door:0..3
  mpos: number[] | undefined;
  wpos: number[] | undefined;
  raw: string;
}

// `<Idle|MPos:0.000,0.000,0.000|FS:0,0>` -> parsed, anything else -> null.
export function parseStatus(line: string): GrblStatus | null {
  const m = /^<([A-Za-z]+)(?::(\d+))?((?:\|[^|>]*)*)>$/.exec(line.trim());
  if (!m) return null;
  const fields = new Map<string, string>();
  for (const f of m[3]!.split("|").filter(Boolean)) {
    const i = f.indexOf(":");
    if (i > 0) fields.set(f.slice(0, i), f.slice(i + 1));
  }
  const nums = (v: string | undefined) => {
    if (v === undefined) return undefined;
    const a = v.split(",").map(Number);
    return a.every(Number.isFinite) ? a : undefined;
  };
  return { state: m[1]!, sub: m[2] === undefined ? undefined : Number(m[2]), mpos: nums(fields.get("MPos")), wpos: nums(fields.get("WPos")), raw: line.trim() };
}

export interface GrblOptions {
  flow?: "simple" | "counting"; // default "simple"
  rxBufferSize?: number; // default 128 (127 usable)
  maxLineLength?: number; // default 80, GRBL's limit
  ackTimeoutMs?: number; // longest an `ok` may take (a full planner makes it wait for motion). Default 600000
  silenceTimeoutMs?: number; // no bytes at all from GRBL for this long = dead link. Default 5000
  statusIntervalMs?: number; // `?` polling while streaming; 0 = off. Default 250
  connectTimeoutMs?: number; // default 5000
  home?: boolean; // run `$H` after connecting. Default false
  homeTimeoutMs?: number; // default 120000
  holdSettleMs?: number; // how long to wait for a feed hold before the reset anyway. Default 3000
  resetTimeoutMs?: number; // how long to wait for the banner after the reset. Default 3000
  finishPollMs?: number; // status poll while waiting for the last move to finish. Default 100
  gatePollMs?: number; // how often a pause re-checks the gate. Default 250
  maxPauseMs?: number; // a pause longer than this cancels the job. Default 600000
}

export interface Progress {
  sent: number;
  acked: number;
  total: number;
}

export interface StreamOptions {
  onProgress?: (p: Progress) => void;
  // Called right before line `index` is sent, when index % gateEvery === 0 (so before the very first line). false = pause:
  // feed hold, wait (re-checking) until it returns true, then resume. Used for the operator's arm switch.
  gate?: (index: number) => boolean | Promise<boolean>;
  gateEvery?: number; // default 1
}

export interface StreamResult {
  total: number;
  acked: number;
  ms: number;
}

interface Inflight {
  len: number;
  index: number | undefined; // program line, for streamed lines
  resolve?: () => void;
  reject?: (e: GrblError) => void;
}

interface Run {
  lines: string[];
  sent: number;
  acked: number;
  fault: GrblError | null;
  paused: boolean;
  ackSince: number;
  onProgress: ((p: Progress) => void) | undefined;
}

const GCODE_LINE = /^[A-Za-z0-9 .+\-]+$/;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class GrblController {
  lastStatus: GrblStatus | null = null;
  messages: string[] = []; // [MSG:...] and other bracketed feedback lines, newest last
  garbage = 0; // lines that were not understood and ignored

  private t: Transport;
  private o: Required<GrblOptions>;
  private buf = "";
  private unsub: () => void;
  private lastRx = Date.now();
  private inflight: Inflight[] = [];
  private run: Run | null = null;
  private ready = false;
  private abortP: Promise<AbortReport> | null = null;
  private wakeFn: (() => void) | null = null;
  private pendingWake = false;
  private statusWaiters: ((s: GrblStatus) => void)[] = [];
  private bannerWaiters: ((line: string) => void)[] = [];
  private closed = false;

  constructor(transport: Transport, options: GrblOptions = {}) {
    this.t = transport;
    this.o = {
      flow: options.flow ?? "simple", rxBufferSize: options.rxBufferSize ?? 128, maxLineLength: options.maxLineLength ?? 80,
      ackTimeoutMs: options.ackTimeoutMs ?? 600_000, silenceTimeoutMs: options.silenceTimeoutMs ?? 5_000, statusIntervalMs: options.statusIntervalMs ?? 250,
      connectTimeoutMs: options.connectTimeoutMs ?? 5_000, home: options.home ?? false, homeTimeoutMs: options.homeTimeoutMs ?? 120_000,
      holdSettleMs: options.holdSettleMs ?? 3_000, resetTimeoutMs: options.resetTimeoutMs ?? 3_000, finishPollMs: options.finishPollMs ?? 100,
      gatePollMs: options.gatePollMs ?? 250, maxPauseMs: options.maxPauseMs ?? 600_000,
    };
    if (this.o.flow !== "simple" && this.o.flow !== "counting") throw new RangeError(`flow must be "simple" or "counting"`);
    for (const [k, v] of Object.entries(this.o)) if (k !== "flow" && k !== "home" && (!Number.isFinite(v) || (v as number) < 0)) throw new RangeError(`${k} must be a number >= 0`);
    if (this.o.rxBufferSize < 16 || this.o.maxLineLength < 10 || this.o.maxLineLength >= this.o.rxBufferSize) throw new RangeError("rxBufferSize/maxLineLength out of range");
    this.unsub = transport.onData((chunk) => this.onChunk(chunk));
  }

  // ---- connection ---------------------------------------------------------------------------------------------
  // Soft-resets the controller, waits for its banner and checks it is GRBL 1.x. Homes only if the `home` option is set.
  async connect(): Promise<{ version: string }> {
    this.abortP = null;
    this.ready = false;
    const banner = this.waitBanner(this.o.connectTimeoutMs);
    banner.catch(() => {});
    await this.write("\x18");
    const line = await banner;
    const m = /^grbl(?:hal)?\s+(\d+\.\d+[A-Za-z0-9.]*)/i.exec(line);
    if (!m || !/^1\./.test(m[1]!)) throw new GrblError("UNSUPPORTED_FIRMWARE", `expected GRBL 1.x, the controller said ${JSON.stringify(line.slice(0, 60))}`);
    if (this.o.home) await this.command("$H", this.o.homeTimeoutMs);
    this.ready = true;
    return { version: m[1]! };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.unsub();
    await this.t.close();
  }

  // ---- streaming ----------------------------------------------------------------------------------------------
  async stream(lines: string[], opts: StreamOptions = {}): Promise<StreamResult> {
    if (this.run) throw new GrblError("BUSY", "a program is already streaming");
    if (!this.ready) throw new GrblError("NOT_READY", "not connected (or aborted): connect() again before streaming");
    const gateEvery = opts.gateEvery ?? 1;
    if (!Number.isInteger(gateEvery) || gateEvery < 1) throw new RangeError("gateEvery must be a positive integer");
    lines.forEach((l, i) => this.checkLine(l, i));
    if (lines.length === 0) throw new GrblError("BAD_LINE", "nothing to stream");
    const st = await this.requestStatus(this.o.silenceTimeoutMs);
    if (st.state !== "Idle") {
      throw new GrblError("NOT_IDLE", `GRBL is ${st.state}${st.sub === undefined ? "" : ":" + st.sub}, not Idle: ${st.state === "Alarm" ? "find out why it alarmed, then clear it yourself ($X or homing); this software never unlocks an alarm" : "wait for it to finish or reset it"}`);
    }

    const t0 = Date.now();
    const run: Run = { lines, sent: 0, acked: 0, fault: null, paused: false, ackSince: Date.now(), onProgress: opts.onProgress };
    this.run = run;
    this.lastRx = Date.now();
    const timers: ReturnType<typeof setInterval>[] = [];
    const watchdogMs = Math.max(5, Math.min(1000, Math.floor(this.o.silenceTimeoutMs / 4)));
    timers.push(setInterval(() => this.watchdog(run), watchdogMs));
    if (this.o.statusIntervalMs > 0) timers.push(setInterval(() => void this.t.write("?").catch((e) => this.fail(run, new GrblError("IO", `serial write failed: ${String(e)}`))), this.o.statusIntervalMs));
    try {
      while (run.acked < lines.length && !run.fault) {
        while (run.sent < lines.length && !run.fault && this.canSend(lines[run.sent]!)) {
          if (opts.gate && run.sent % gateEvery === 0 && !(await this.passGate(run, opts.gate))) break;
          if (run.fault) break;
          await this.sendLine(run);
        }
        if (run.fault || run.acked >= lines.length) break;
        await this.waitWake();
      }
      if (!run.fault) await this.finish(run);
      if (run.fault) {
        const report = await this.abort();
        run.fault.abort = report;
        this.ready = false;
        throw run.fault;
      }
      return { total: lines.length, acked: run.acked, ms: Date.now() - t0 };
    } finally {
      for (const t of timers) clearInterval(t);
      this.run = null;
    }
  }

  // Cancel now: feed hold, soft reset, M5. Safe to call at any time, any number of times; resolves with what was proven.
  async cancel(): Promise<AbortReport> {
    const run = this.run;
    if (run && !run.fault) this.fail(run, new GrblError("CANCELLED", "cancelled by the operator"));
    this.ready = false;
    return this.abort();
  }

  // ---- internals ----------------------------------------------------------------------------------------------
  private checkLine(l: string, i: number): void {
    const bad = (why: string): never => {
      throw new GrblError("BAD_LINE", `program line ${i + 1} refused (${why}): ${JSON.stringify(l.slice(0, 40))}`, { programLine: i, text: l });
    };
    if (l.length === 0) bad("empty");
    if (l.length > this.o.maxLineLength) bad(`longer than ${this.o.maxLineLength} characters`);
    if (!GCODE_LINE.test(l)) bad("only plain G-code characters are streamed: no $ settings, comments or realtime bytes");
  }

  private async write(data: string): Promise<void> {
    if (this.closed) throw new GrblError("IO", "the serial port is closed");
    await this.t.write(data);
  }

  private canSend(line: string): boolean {
    if (this.o.flow === "simple") return this.inflight.length === 0;
    const used = this.inflight.reduce((a, e) => a + e.len, 0);
    return used + line.length + 1 <= this.o.rxBufferSize - 1;
  }

  private async sendLine(run: Run): Promise<void> {
    const text = run.lines[run.sent]!;
    this.inflight.push({ len: text.length + 1, index: run.sent });
    run.sent++;
    if (this.inflight.length === 1) run.ackSince = Date.now();
    try {
      await this.write(text + "\n");
    } catch (e) {
      this.fail(run, new GrblError("IO", `serial write failed: ${String(e)}`));
    }
  }

  private async passGate(run: Run, gate: (index: number) => boolean | Promise<boolean>): Promise<boolean> {
    if (await gate(run.sent)) return true;
    const hold = run.sent > 0;
    run.paused = true;
    try {
      if (hold) await this.write("!").catch(() => {});
      const t0 = Date.now();
      for (;;) {
        await sleep(this.o.gatePollMs);
        if (run.fault) return false;
        if (await gate(run.sent)) break;
        if (Date.now() - t0 > this.o.maxPauseMs) {
          this.fail(run, new GrblError("TIMEOUT", `paused for more than ${this.o.maxPauseMs} ms (not armed): job cancelled`));
          return false;
        }
      }
      if (hold) await this.write("~").catch(() => {});
      return true;
    } finally {
      run.paused = false;
      run.ackSince = Date.now();
    }
  }

  // After the last `ok` GRBL may still be executing up to a full planner of moves: wait for Idle, then make sure the spindle is off.
  private async finish(run: Run): Promise<void> {
    const t0 = Date.now();
    for (;;) {
      if (run.fault) return;
      let s: GrblStatus;
      try {
        s = await this.requestStatus(this.o.silenceTimeoutMs);
      } catch (e) {
        this.fail(run, e instanceof GrblError ? e : new GrblError("IO", String(e)));
        return;
      }
      if (run.fault) return;
      if (s.state === "Idle") break;
      if (Date.now() - t0 > this.o.ackTimeoutMs) {
        this.fail(run, new GrblError("TIMEOUT", `the machine did not become idle within ${this.o.ackTimeoutMs} ms of the last line (state ${s.state})`));
        return;
      }
      await sleep(this.o.finishPollMs);
    }
    try {
      await this.command("M5", this.o.silenceTimeoutMs);
    } catch (e) {
      this.fail(run, e instanceof GrblError ? e : new GrblError("IO", String(e)));
    }
  }

  private fail(run: Run, err: GrblError): void {
    if (!run.fault) run.fault = err;
    this.wake();
  }

  private watchdog(run: Run): void {
    if (run.fault) return;
    const now = Date.now();
    const waiting = this.inflight.length > 0;
    if ((waiting || this.o.statusIntervalMs > 0) && now - this.lastRx > this.o.silenceTimeoutMs) {
      this.fail(run, new GrblError("TIMEOUT", `no data from GRBL for ${this.o.silenceTimeoutMs} ms: cable, power or e-stop?`));
    } else if (waiting && !run.paused && now - run.ackSince > this.o.ackTimeoutMs) {
      this.fail(run, new GrblError("TIMEOUT", `GRBL did not acknowledge a line within ${this.o.ackTimeoutMs} ms`));
    }
  }

  private wake(): void {
    if (this.wakeFn) {
      const f = this.wakeFn;
      this.wakeFn = null;
      f();
    } else this.pendingWake = true;
  }

  private waitWake(): Promise<void> {
    if (this.pendingWake) {
      this.pendingWake = false;
      return Promise.resolve();
    }
    return new Promise((r) => (this.wakeFn = r));
  }

  // ---- control commands ---------------------------------------------------------------------------------------
  // One non-streamed line (`$H`, `M5`), resolved by its ok, rejected by its error.
  private command(line: string, timeoutMs: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.inflight.indexOf(entry);
        if (i >= 0) this.inflight.splice(i, 1);
        reject(new GrblError("TIMEOUT", `no answer to ${JSON.stringify(line)} within ${timeoutMs} ms`));
      }, timeoutMs);
      const entry: Inflight = {
        len: line.length + 1, index: undefined,
        resolve: () => (clearTimeout(timer), resolve()),
        reject: (e) => (clearTimeout(timer), reject(e)),
      };
      this.inflight.push(entry);
      this.write(line + "\n").catch((e) => {
        clearTimeout(timer);
        const i = this.inflight.indexOf(entry);
        if (i >= 0) this.inflight.splice(i, 1);
        reject(new GrblError("IO", `serial write failed: ${String(e)}`));
      });
    });
  }

  // `?` and wait for the next status report.
  requestStatus(timeoutMs: number): Promise<GrblStatus> {
    return new Promise<GrblStatus>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.statusWaiters.indexOf(cb);
        if (i >= 0) this.statusWaiters.splice(i, 1);
        reject(new GrblError("TIMEOUT", `no status report within ${timeoutMs} ms`));
      }, timeoutMs);
      const cb = (s: GrblStatus) => (clearTimeout(timer), resolve(s));
      this.statusWaiters.push(cb);
      this.write("?").catch((e) => {
        clearTimeout(timer);
        reject(new GrblError("IO", `serial write failed: ${String(e)}`));
      });
    });
  }

  private waitBanner(timeoutMs: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.bannerWaiters.indexOf(cb);
        if (i >= 0) this.bannerWaiters.splice(i, 1);
        reject(new GrblError("TIMEOUT", `no GRBL banner within ${timeoutMs} ms: wrong device or baud rate, or the controller is off`));
      }, timeoutMs);
      const cb = (line: string) => (clearTimeout(timer), resolve(line));
      this.bannerWaiters.push(cb);
    });
  }

  // ---- abort ---------------------------------------------------------------------------------------------------
  private abort(): Promise<AbortReport> {
    this.abortP ??= this.doAbort();
    return this.abortP;
  }

  private async doAbort(): Promise<AbortReport> {
    const rep: AbortReport = { feedHold: false, reset: false, resetConfirmed: false, spindleOff: "unknown", notes: [] };
    const note = (what: string, e: unknown) => rep.notes.push(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    // Nothing queued will be acknowledged any more.
    for (const e of this.inflight.splice(0)) e.reject?.(new GrblError("CANCELLED", "aborted"));

    try {
      await this.write("!");
      rep.feedHold = true;
    } catch (e) {
      note("feed hold", e);
    }
    const deadline = Date.now() + this.o.holdSettleMs;
    while (rep.feedHold && Date.now() < deadline) {
      try {
        const s = await this.requestStatus(Math.min(500, this.o.holdSettleMs || 500));
        if ((s.state === "Hold" && s.sub === 0) || s.state === "Idle" || s.state === "Alarm" || s.state === "Door" || s.state === "Sleep") break;
      } catch {
        // no answer: keep trying until the deadline, then reset anyway
      }
      await sleep(Math.min(50, this.o.finishPollMs || 50));
    }

    const banner = this.waitBanner(this.o.resetTimeoutMs);
    banner.catch(() => {});
    try {
      await this.write("\x18");
      rep.reset = true;
    } catch (e) {
      note("soft reset", e);
    }
    let gotBanner = false;
    if (rep.reset) {
      try {
        await banner;
        gotBanner = true;
        rep.resetConfirmed = true;
      } catch (e) {
        note("banner after reset", e);
      }
    }
    // The reset itself stops the spindle in GRBL. M5 is the explicit proof (GRBL refuses it with error:9 while alarm-locked).
    if (gotBanner) {
      try {
        await this.command("M5", 2000);
        rep.spindleOff = "confirmed";
      } catch (e) {
        if (e instanceof GrblError && e.code === "ERROR") {
          rep.spindleOff = "reset-only";
          note("M5 after reset", e);
        } else note("M5 after reset", e);
      }
    } else {
      await this.write("M5\n").catch((e) => note("M5 (unconfirmed)", e));
    }
    return rep;
  }

  // ---- input ---------------------------------------------------------------------------------------------------
  private onChunk(chunk: string): void {
    this.lastRx = Date.now();
    this.buf += chunk;
    const parts = this.buf.split(/\r\n|\n|\r/);
    this.buf = parts.pop() ?? "";
    if (this.buf.length > 4096) this.buf = ""; // a runaway line of garbage
    for (const p of parts) {
      const line = p.trim();
      if (line !== "") this.onLine(line);
    }
  }

  private onLine(line: string): void {
    const run = this.run;
    if (line === "ok") return this.onOk();
    if (line.startsWith("<")) {
      const s = parseStatus(line);
      if (s) return this.onStatus(s);
    }
    let m: RegExpExecArray | null;
    if ((m = /^error:(\d+)$/.exec(line))) {
      const n = Number(m[1]);
      const e = this.inflight.shift();
      const text = e?.index !== undefined && run ? run.lines[e.index] : undefined;
      const err = new GrblError("ERROR", `GRBL error:${n} (${GRBL_ERRORS[n] ?? "unknown error"})${e?.index !== undefined ? ` on program line ${e.index + 1}: ${JSON.stringify(text)}` : ""}`, { grblCode: n, programLine: e?.index, text });
      if (e?.reject) e.reject(err);
      else if (run) this.fail(run, err);
      else this.messages.push(line);
      return;
    }
    if ((m = /^ALARM:(\d+)$/.exec(line))) {
      const n = Number(m[1]);
      const text = `GRBL ALARM:${n} (${GRBL_ALARMS[n] ?? "unknown alarm"})`;
      for (const e of this.inflight.splice(0)) e.reject?.(new GrblError("ALARM", text, { grblCode: n }));
      this.ready = false;
      if (run) {
        if (run.fault?.code === "ALARM" && run.fault.grblCode === undefined) {
          run.fault.message = text;
          run.fault.grblCode = n;
        } else this.fail(run, new GrblError("ALARM", text, { grblCode: n }));
      } else this.messages.push(line);
      return;
    }
    if (/^grbl(hal)?\s+\d/i.test(line)) {
      const waiters = this.bannerWaiters.splice(0);
      if (waiters.length > 0) {
        for (const w of waiters) w(line);
      } else if (run) {
        this.inflight.splice(0);
        this.fail(run, new GrblError("RESET", "GRBL reset by itself during the job (power glitch, reset button, e-stop or brown-out): its position is no longer trustworthy"));
      }
      return;
    }
    if (line.startsWith("[")) {
      this.messages.push(line);
      if (this.messages.length > 200) this.messages.shift();
      return;
    }
    this.garbage++;
  }

  private onOk(): void {
    const e = this.inflight.shift();
    if (!e) return; // an ok nobody asked for
    if (e.resolve) return e.resolve();
    const run = this.run;
    if (!run) return;
    run.acked++;
    run.ackSince = Date.now();
    try {
      run.onProgress?.({ sent: run.sent, acked: run.acked, total: run.lines.length });
    } catch {
      // a broken progress callback must never stop a job
    }
    this.wake();
  }

  private onStatus(s: GrblStatus): void {
    this.lastStatus = s;
    for (const w of this.statusWaiters.splice(0)) w(s);
    const run = this.run;
    if (run && !run.fault) {
      if (s.state === "Alarm") this.fail(run, new GrblError("ALARM", "GRBL is in the Alarm state"));
      else if (s.state === "Door") this.fail(run, new GrblError("DOOR", "GRBL reports the safety door open"));
    }
  }
}
