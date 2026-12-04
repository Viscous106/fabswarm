// The Marlin path (issue #25): Shreyansh's Ender 3 (Marlin 2.1.x, CH340 USB serial at 115200) with a 775 spindle on the print
// head, switched by a separate Arduino relay on its own serial port ("ON" / "OFF" at 9600 baud).
//
// Input is the safety clamp's output (safety.ts: absolute, metric, one command per line, already bounded). This file turns it
// into what Marlin runs, streams it, and drives the relay:
//
//   clamp output                Marlin dialect
//   F100 (a bare feed line)  -> carried as F on every G0/G1 (Marlin has no bare F command)
//   G0 / G1                  -> G0 ... F<rapidFeed> / G1 ... F<feed>, every move with an explicit feed
//   G2 / G3                  -> straight G1 segments (Marlin builds without ARC_SUPPORT would skip arcs silently)
//   G4 P<seconds>            -> G4 P<milliseconds> (Marlin's P is milliseconds)
//   M3 S... / M5             -> M400 (wait until every queued move has finished), then relay ON / OFF
//   S... (a bare speed)      -> dropped: the relay is on/off
//   M2 / M30                 -> M400 then relay OFF (Marlin's M30 deletes an SD file!)
//   G21 G94 G17 G54          -> dropped (millimetres, absolute and the XY plane are Marlin's defaults)
//
// Every line sent is checked against an allow-list (G0 G1 G4 G90 G92 M17 M18/M84 S0 M110 M114 M115 M400 M410): no heater, fan,
// extruder or homing command can be produced, whatever the input. The machine is never homed and nothing is ever heated.
//
// Protocol: one line in flight, `N<n> <cmd>*<checksum>` with Marlin's resend handling, `busy:` keepalives, `echo:` messages.
// ANY `Error:` (other than a checksum/line-number error followed by a resend), `Unknown command`, kill/halt, host action
// "cancel", timeout, write failure or cancel aborts: stop sending, relay OFF (its own port, so the spindle stops even if Marlin
// is wedged), then `M410` (quickstop: immediate with EMERGENCY_PARSER, otherwise after the queued moves). Marlin has no feed
// hold, so a pause (the arm switch lapsing) only stops sending: the moves already queued in the planner still run.
//
// Not exercised against a real Ender 3: tested on FakeMarlin/FakeRelay (testing.ts). See README "Marlin (Ender 3)".
import type { Transport } from "./transport.ts";

export type MarlinErrorCode = "ERROR" | "UNKNOWN_COMMAND" | "KILLED" | "TIMEOUT" | "CANCELLED" | "IO" | "NOT_READY" | "UNSUPPORTED_FIRMWARE" | "BAD_LINE" | "RELAY";

export interface MarlinAbortReport {
  relayOff: "confirmed" | "sent" | "unknown"; // confirmed: the relay answered; sent: written, no reply expected; unknown: the write failed
  quickstop: boolean; // M410 was written
  notes: string[];
}

export class MarlinError extends Error {
  code: MarlinErrorCode;
  programLine: number | undefined; // 0-based index in the streamed (clamped) program of the line that failed
  text: string | undefined;
  abort: MarlinAbortReport | undefined;
  constructor(code: MarlinErrorCode, message: string, extra: { programLine?: number; text?: string } = {}) {
    super(message);
    this.name = "MarlinError";
    this.code = code;
    this.programLine = extra.programLine;
    this.text = extra.text;
  }
}

// ---- the dialect -----------------------------------------------------------------------------------------------------

export type Step = { kind: "gcode"; line: string; src: number } | { kind: "spindle"; on: boolean; src: number };

export interface DialectOptions {
  rapidFeed: number; // mm/min for G0 (Marlin runs G0 at the last feed unless told)
  arcSegmentMm: number; // longest straight segment an arc is cut into
}

const ALLOWED = /^(G0|G1|G4|G90|G92|M17|M84 S0|M110 N0|M114|M115|M400|M410)(?= |$)/;
const FORBIDDEN_WORDS = /(^|\s)(E|T|H)[-+.\d]/; // extruder, tool, heater index: never

// The last line of defence: a line the dialect produced must be on the allow-list. Throws BAD_LINE otherwise.
export function assertMarlinLine(line: string): void {
  if (!ALLOWED.test(line) || FORBIDDEN_WORDS.test(line) || /[;(*\n\r]/.test(line) || line.length > 96) {
    throw new MarlinError("BAD_LINE", `refusing to send ${JSON.stringify(line)} to Marlin: not on the allow-list`);
  }
}

const num = (s: string): number => Number(s);
const fmt = (n: number): string => {
  const r = Math.round(n * 10000) / 10000;
  return (Object.is(r, -0) ? 0 : r).toString();
};

function words(line: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const w of line.trim().split(/\s+/).slice(1)) m.set(w[0]!, num(w.slice(1)));
  return m;
}

// G2/G3 from (x0, y0) to (x1, y1) about (x0 + i, y0 + j), as straight segments no longer than maxSeg. Z moves linearly
// (helical). A full circle when the end equals the start. Returns the end points of each segment.
export function linearizeArc(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }, i: number, j: number, clockwise: boolean, maxSeg: number): { x: number; y: number; z: number }[] {
  const cx = from.x + i;
  const cy = from.y + j;
  const r = Math.hypot(from.x - cx, from.y - cy);
  const a0 = Math.atan2(from.y - cy, from.x - cx);
  const a1 = Math.atan2(to.y - cy, to.x - cx);
  let sweep = clockwise ? a0 - a1 : a1 - a0; // positive, in the direction of travel
  if (sweep <= 1e-9) sweep += 2 * Math.PI;
  const n = Math.max(1, Math.ceil((sweep * r) / maxSeg));
  const out: { x: number; y: number; z: number }[] = [];
  for (let k = 1; k <= n; k++) {
    if (k === n) {
      out.push({ ...to }); // land exactly on the programmed end point
      break;
    }
    const a = a0 + (clockwise ? -1 : 1) * (sweep * k) / n;
    out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), z: from.z + ((to.z - from.z) * k) / n });
  }
  return out;
}

// Clamp output (one command per line, absolute millimetres) -> Marlin steps. Throws BAD_LINE on anything it does not expect:
// the clamp only emits a known subset, so something else here means the two have drifted apart.
export function toMarlin(lines: readonly string[], o: DialectOptions): Step[] {
  const steps: Step[] = [];
  let feed: number | null = null;
  const pos: { x: number | null; y: number | null; z: number | null } = { x: null, y: null, z: null };
  const g = (line: string, src: number) => {
    assertMarlinLine(line);
    steps.push({ kind: "gcode", line, src });
  };
  lines.forEach((raw, src) => {
    const line = raw.trim();
    const head = line.split(/\s+/)[0] ?? "";
    const w = words(line);
    if (line === "") return;
    if (["G21", "G94", "G17", "G54"].includes(line)) return; // Marlin's defaults
    if (line === "G90") return g("G90", src);
    if (/^F[\d.]+$/.test(line)) {
      feed = num(line.slice(1));
      return;
    }
    if (/^S[\d.]+$/.test(line)) return; // speed is not adjustable on a relay
    if (head === "M3") return steps.push({ kind: "spindle", on: true, src });
    if (line === "M5" || line === "M2" || line === "M30") return steps.push({ kind: "spindle", on: false, src });
    if (head === "G4") {
      const p = w.get("P");
      if (p === undefined || !(p >= 0)) throw new MarlinError("BAD_LINE", `dwell without seconds: ${line}`, { programLine: src, text: raw });
      return g(`G4 P${Math.round(p * 1000)}`, src);
    }
    if (head === "G0" || head === "G1") {
      const x = w.get("X");
      const y = w.get("Y");
      const z = w.get("Z");
      if (x === undefined && y === undefined && z === undefined) throw new MarlinError("BAD_LINE", `move without an axis: ${line}`, { programLine: src, text: raw });
      const f = head === "G0" ? o.rapidFeed : feed;
      if (f === null) throw new MarlinError("BAD_LINE", `cutting move before any feed: ${line}`, { programLine: src, text: raw });
      if (x !== undefined) pos.x = x;
      if (y !== undefined) pos.y = y;
      if (z !== undefined) pos.z = z;
      const axes = [x === undefined ? "" : ` X${fmt(x)}`, y === undefined ? "" : ` Y${fmt(y)}`, z === undefined ? "" : ` Z${fmt(z)}`].join("");
      return g(`${head}${axes} F${fmt(f)}`, src);
    }
    if (head === "G2" || head === "G3") {
      if (feed === null) throw new MarlinError("BAD_LINE", `arc before any feed: ${line}`, { programLine: src, text: raw });
      if (pos.x === null || pos.y === null || pos.z === null) throw new MarlinError("BAD_LINE", `arc from an unknown position: ${line}`, { programLine: src, text: raw });
      const to = { x: w.get("X") ?? pos.x, y: w.get("Y") ?? pos.y, z: w.get("Z") ?? pos.z };
      const i = w.get("I") ?? 0;
      const j = w.get("J") ?? 0;
      for (const p of linearizeArc({ x: pos.x, y: pos.y, z: pos.z }, to, i, j, head === "G2", o.arcSegmentMm)) {
        g(`G1 X${fmt(p.x)} Y${fmt(p.y)}${p.z !== pos.z ? ` Z${fmt(p.z)}` : ""} F${fmt(feed)}`, src);
      }
      pos.x = to.x;
      pos.y = to.y;
      pos.z = to.z;
      return;
    }
    throw new MarlinError("BAD_LINE", `the Marlin dialect does not know ${JSON.stringify(line)}`, { programLine: src, text: raw });
  });
  return steps;
}

// Marlin's line checksum: XOR of every byte of "N<n> <cmd>".
export function withChecksum(n: number, cmd: string): string {
  const body = `N${n} ${cmd}`;
  let cs = 0;
  for (let i = 0; i < body.length; i++) cs ^= body.charCodeAt(i) & 0xff;
  return `${body}*${cs}`;
}

// ---- the spindle relay (Arduino on its own serial port) -----------------------------------------------------------------

export interface RelayOptions {
  bootMs?: number; // the Arduino resets when its port opens; wait this long before the first command. Default 2500
  onCommand?: string; // default "ON"
  offCommand?: string; // default "OFF"
  reply?: RegExp; // when set, every command must be answered by a matching line within replyTimeoutMs ("confirmed")
  replyTimeoutMs?: number; // default 1500
  sleep?: (ms: number) => Promise<void>;
}

export class Relay {
  private t: Transport;
  private o: Required<Omit<RelayOptions, "reply">> & { reply: RegExp | undefined };
  private buf = "";
  private lines: string[] = [];
  private waiters: ((l: string) => void)[] = [];
  private off: () => void;
  state: "on" | "off" | "unknown" = "unknown";

  constructor(t: Transport, o: RelayOptions = {}) {
    this.t = t;
    this.o = {
      bootMs: o.bootMs ?? 2500, onCommand: o.onCommand ?? "ON", offCommand: o.offCommand ?? "OFF", reply: o.reply, replyTimeoutMs: o.replyTimeoutMs ?? 1500,
      sleep: o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    };
    this.off = t.onData((chunk) => {
      this.buf += chunk;
      let k: number;
      while ((k = this.buf.search(/\r?\n/)) >= 0) {
        const l = this.buf.slice(0, k).trim();
        this.buf = this.buf.slice(k + (this.buf[k] === "\r" ? 2 : 1));
        if (!l) continue;
        const w = this.waiters.shift();
        if (w) w(l);
        else this.lines.push(l);
      }
    });
  }

  // Waits for the Arduino's reset, then switches the spindle off: whatever state it was in, a job starts with it off.
  async start(): Promise<"confirmed" | "sent"> {
    await this.o.sleep(this.o.bootMs);
    this.lines = [];
    return this.set(false);
  }

  async set(on: boolean): Promise<"confirmed" | "sent"> {
    const cmd = on ? this.o.onCommand : this.o.offCommand;
    this.lines = [];
    await this.t.write(`${cmd}\n`);
    this.state = on ? "on" : "off";
    if (!this.o.reply) return "sent";
    const line = await new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== got);
        resolve(null);
      }, this.o.replyTimeoutMs);
      const got = (l: string) => {
        clearTimeout(timer);
        resolve(l);
      };
      const early = this.lines.shift();
      if (early !== undefined) got(early);
      else this.waiters.push(got);
    });
    if (line === null || !this.o.reply.test(line)) {
      this.state = "unknown";
      throw new MarlinError("RELAY", `the spindle relay did not confirm ${cmd} (${line === null ? "no answer" : `answered ${JSON.stringify(line)}`})`);
    }
    return "confirmed";
  }

  async close(): Promise<void> {
    this.off();
    await this.t.close();
  }
}

// ---- the streamer ----------------------------------------------------------------------------------------------------

export interface MarlinOptions {
  startTimeoutMs?: number; // wait this long for Marlin's "start" after the port opens (the CH340 resets the board). Default 8000
  connectTimeoutMs?: number; // M110/M115 answered within this. Default 5000
  ackTimeoutMs?: number; // longest an `ok` may take (a full planner holds it until a move finishes; M400 holds it until all do). Default 600000
  maxResends?: number; // per line. Default 5
  gatePollMs?: number; // default 250
  maxPauseMs?: number; // a pause longer than this cancels the job. Default 600000
  dialect?: Partial<DialectOptions>;
  zeroAtStart?: "xyz" | "z"; // what the first operation's G92 zeroes; later operations always zero Z only (after a re-touch). Default "xyz"
}

export interface MarlinProgress {
  sent: number;
  acked: number;
  total: number;
}

export interface MarlinStreamOptions {
  onProgress?: (p: MarlinProgress) => void;
  gate?: (index: number) => boolean | Promise<boolean>; // false = pause (stop sending) until it returns true
  gateEvery?: number;
}

interface Pending {
  n: number;
  cmd: string;
  resolve: (lines: string[]) => void;
  reject: (e: MarlinError) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
  reply: string[];
  resends: number;
}

export class MarlinController {
  private t: Transport;
  private relay: Relay;
  private o: Required<Omit<MarlinOptions, "dialect">> & { dialect: DialectOptions };
  private buf = "";
  private off: () => void;
  private n = 0; // last line number sent
  private pending: Pending | null = null;
  private resendTo: number | null = null;
  private fault: MarlinError | null = null;
  private startSeen = false;
  private startWaiter: (() => void) | null = null;
  private closed = false;
  private ops = 0;
  private aborting: Promise<MarlinAbortReport> | null = null;
  messages: string[] = []; // echo: and other informational lines, for the log

  constructor(t: Transport, relay: Relay, o: MarlinOptions = {}) {
    this.t = t;
    this.relay = relay;
    this.o = {
      startTimeoutMs: o.startTimeoutMs ?? 8000, connectTimeoutMs: o.connectTimeoutMs ?? 5000, ackTimeoutMs: o.ackTimeoutMs ?? 600_000,
      maxResends: o.maxResends ?? 5, gatePollMs: o.gatePollMs ?? 250, maxPauseMs: o.maxPauseMs ?? 600_000, zeroAtStart: o.zeroAtStart ?? "xyz",
      dialect: { rapidFeed: o.dialect?.rapidFeed ?? 600, arcSegmentMm: o.dialect?.arcSegmentMm ?? 0.2 },
    };
    this.off = t.onData((c) => this.onData(c));
  }

  // Waits for the board to come up, resets the line numbers, checks it is Marlin, and switches the spindle relay off.
  async connect(): Promise<{ firmware: string }> {
    await this.relay.start().catch((e: unknown) => {
      throw e instanceof MarlinError ? e : new MarlinError("RELAY", `the spindle relay: ${(e as Error).message}`);
    });
    if (!this.startSeen) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.o.startTimeoutMs); // a board that did not reset says nothing: carry on and ask
        this.startWaiter = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.startWaiter = null;
    }
    this.n = 0;
    await this.command("M110 N0", this.o.connectTimeoutMs, /* numbered as line 0 */ 0);
    const reply = await this.command("M115", this.o.connectTimeoutMs);
    const fw = reply.find((l) => /FIRMWARE_NAME:/.test(l));
    if (!fw || !/FIRMWARE_NAME:Marlin/i.test(fw)) throw new MarlinError("UNSUPPORTED_FIRMWARE", `M115 did not report Marlin (${fw ?? "no FIRMWARE_NAME line"})`);
    return { firmware: /FIRMWARE_NAME:([^ ]+(?: [^ :]+)*?)(?= [A-Z_]+:|$)/.exec(fw)?.[1] ?? fw };
  }

  // One operation of a job: the clamped program for one bit. The operator has touched the bit to the work surface and armed:
  // the first operation zeroes X, Y and Z there (G92), later ones Z only (the bit was changed and re-touched).
  async stream(lines: readonly string[], opts: MarlinStreamOptions = {}): Promise<{ total: number; acked: number }> {
    const steps = toMarlin(lines, this.o.dialect);
    const zero = this.ops === 0 && this.o.zeroAtStart === "xyz" ? "G92 X0 Y0 Z0" : "G92 Z0";
    this.ops++;
    const pre: Step[] = [
      { kind: "gcode", line: "G90", src: -1 },
      { kind: "gcode", line: "M84 S0", src: -1 }, // never let the steppers time out mid-job (that would lose position)
      { kind: "gcode", line: "M17", src: -1 },
      { kind: "gcode", line: zero, src: -1 },
    ];
    const all = [...pre, ...steps];
    for (const s of all) if (s.kind === "gcode") assertMarlinLine(s.line);
    const total = all.length;
    let acked = 0;
    const every = Math.max(1, opts.gateEvery ?? 1);
    try {
      for (let k = 0; k < all.length; k++) {
        if (this.fault) throw this.fault;
        if (opts.gate && k % every === 0) await this.passGate(opts.gate, k);
        const s = all[k]!;
        if (s.kind === "gcode") {
          await this.command(s.line, this.o.ackTimeoutMs, undefined, s.src);
        } else {
          await this.command("M400", this.o.ackTimeoutMs, undefined, s.src); // every queued move has finished
          try {
            await this.relay.set(s.on);
          } catch (e) {
            throw e instanceof MarlinError ? e : new MarlinError("RELAY", `the spindle relay: ${(e as Error).message}`);
          }
        }
        acked++;
        opts.onProgress?.({ sent: k + 1, acked, total });
      }
      await this.command("M400", this.o.ackTimeoutMs);
      if (this.relay.state !== "off") await this.relay.set(false);
      return { total, acked };
    } catch (e) {
      const err = e instanceof MarlinError ? e : new MarlinError("IO", (e as Error).message);
      err.abort ??= await this.abort();
      throw err;
    }
  }

  async cancel(): Promise<MarlinAbortReport> {
    if (!this.fault) this.fault = new MarlinError("CANCELLED", "cancelled by the operator");
    this.pending?.reject(this.fault);
    return this.abort();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.off();
    try {
      if (this.relay.state !== "off") await this.relay.set(false).catch(() => {});
    } finally {
      await Promise.allSettled([this.relay.close(), this.t.close()]);
    }
  }

  // Relay OFF first (its own port: works even when Marlin is wedged), then M410 quickstop, written raw so the emergency parser
  // (when compiled in) acts on it at once.
  private abort(): Promise<MarlinAbortReport> {
    this.aborting ??= (async () => {
      const notes: string[] = [];
      let relayOff: MarlinAbortReport["relayOff"] = "unknown";
      try {
        relayOff = await this.relay.set(false);
      } catch (e) {
        notes.push(`relay OFF failed: ${(e as Error).message}`);
      }
      let quickstop = false;
      try {
        await this.t.write("M410\n");
        quickstop = true;
      } catch (e) {
        notes.push(`M410 could not be written: ${(e as Error).message}`);
      }
      notes.push("Marlin has no feed hold: without EMERGENCY_PARSER, M410 runs only after the moves already queued");
      return { relayOff, quickstop, notes };
    })();
    return this.aborting;
  }

  private async passGate(gate: (index: number) => boolean | Promise<boolean>, k: number): Promise<void> {
    if (await gate(k)) return;
    const since = Date.now();
    for (;;) {
      if (this.fault) throw this.fault;
      if (Date.now() - since > this.o.maxPauseMs) throw (this.fault = new MarlinError("TIMEOUT", `paused for more than ${this.o.maxPauseMs} ms (not armed): job cancelled`));
      await new Promise((r) => setTimeout(r, this.o.gatePollMs));
      if (await gate(k)) return;
    }
  }

  // Sends one numbered, checksummed line and resolves with the lines Marlin printed before its `ok`.
  private command(cmd: string, timeoutMs: number, forceN?: number, src?: number): Promise<string[]> {
    if (this.fault) return Promise.reject(this.fault);
    if (this.closed) return Promise.reject(new MarlinError("IO", "the serial port is closed"));
    const n = forceN ?? ++this.n;
    if (forceN !== undefined) this.n = forceN;
    return new Promise<string[]>((resolve, reject) => {
      const p: Pending = { n, cmd, resolve, reject, timer: undefined, reply: [], resends: 0 };
      const arm = () => {
        if (p.timer) clearTimeout(p.timer);
        p.timer = setTimeout(() => this.failWith(new MarlinError("TIMEOUT", `no ok for ${JSON.stringify(cmd)} within ${timeoutMs} ms`, src === undefined ? {} : { programLine: src, text: cmd })), timeoutMs);
      };
      (p as Pending & { arm: () => void }).arm = arm;
      this.pending = p;
      arm();
      this.t.write(`${withChecksum(n, cmd)}\n`).catch((e: Error) => this.failWith(new MarlinError("IO", `write failed: ${e.message}`)));
    }).finally(() => {
      if (this.pending?.timer) clearTimeout(this.pending.timer);
      this.pending = null;
    });
  }

  private failWith(e: MarlinError): void {
    if (!this.fault) this.fault = e;
    this.pending?.reject(this.fault);
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    let k: number;
    while ((k = this.buf.search(/\r?\n/)) >= 0) {
      const line = this.buf.slice(0, k).trim();
      this.buf = this.buf.slice(k + (this.buf[k] === "\r" ? 2 : 1));
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string): void {
    const p = this.pending as (Pending & { arm?: () => void }) | null;
    if (/^start\b/.test(line)) {
      if (p) return this.failWith(new MarlinError("KILLED", "Marlin restarted in the middle of a command (reset or power loss): position is lost"));
      this.startSeen = true;
      this.startWaiter?.();
      return;
    }
    if (/^ok\b/.test(line)) {
      if (!p) return;
      if (this.resendTo !== null) {
        const to = this.resendTo;
        this.resendTo = null;
        if (to !== p.n) return this.failWith(new MarlinError("IO", `Marlin asked to resend line ${to}, but line ${p.n} is the one in flight`));
        if (++p.resends > this.o.maxResends) return this.failWith(new MarlinError("IO", `line ${p.n} was resent ${this.o.maxResends} times: the serial link is unreliable`));
        p.arm?.();
        this.t.write(`${withChecksum(p.n, p.cmd)}\n`).catch((e: Error) => this.failWith(new MarlinError("IO", `write failed: ${e.message}`)));
        return;
      }
      return p.resolve(p.reply);
    }
    const rs = /^(?:Resend|rs):?\s*(\d+)/i.exec(line);
    if (rs) {
      this.resendTo = Number(rs[1]);
      return;
    }
    if (/^(echo:)?busy:/.test(line)) {
      p?.arm?.(); // Marlin is alive and working on it
      return;
    }
    if (/^\/\/action:(cancel|abort|kill)/i.test(line)) return this.failWith(new MarlinError("CANCELLED", `the printer asked to cancel (${line}), e.g. from its own screen`));
    if (/^\/\/action:pause/i.test(line)) return this.failWith(new MarlinError("CANCELLED", `the printer paused from its own screen (${line}): the job is cancelled, not resumed`));
    if (/Unknown command/i.test(line)) return this.failWith(new MarlinError("UNKNOWN_COMMAND", `Marlin did not run ${JSON.stringify(p?.cmd ?? "?")}: ${line}`, p ? { text: p.cmd } : {}));
    if (/^Error:/i.test(line)) {
      if (/checksum mismatch|Line Number is not|No Checksum|No Line Number|Format error/i.test(line)) return; // a Resend follows
      if (/halted|kill|Printer stopped/i.test(line)) return this.failWith(new MarlinError("KILLED", `Marlin halted: ${line}`));
      return this.failWith(new MarlinError("ERROR", `Marlin: ${line}`, p ? { text: p.cmd } : {}));
    }
    if (/^!!/.test(line)) return this.failWith(new MarlinError("KILLED", `Marlin: ${line}`));
    if (p) p.reply.push(line);
    else this.messages.push(line);
  }
}
