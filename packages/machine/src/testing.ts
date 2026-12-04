// Test support (exported as @fabswarm/machine/testing): a scripted fake GRBL 1.1 on the other end of a Transport. It models just enough of the wire protocol to test the streamer:
// ok / error:N / ALARM:N, status reports, feed hold, resume, soft reset with banner, the 127-byte RX buffer accounting, the
// spindle, and a set of misbehaviours (garbage, CRLF, split chunks, silence, error or alarm at a given line).
import type { Transport } from "./transport.ts";

export interface FakeOptions {
  chunk?: number; // deliver output in chunks of this many characters
  eol?: string; // default "\r\n"
  manualAck?: boolean; // gcode lines are not acknowledged until ack() is called
  errorOnLine?: { n: number; code: number }; // the n-th received gcode line (1-based) is answered error:code
  alarmOnLine?: { n: number; code: number };
  silentAfter?: number; // after n received gcode lines, say nothing at all (not even to ?)
  noBannerOnReset?: boolean;
  banner?: string;
  initialState?: string; // "Idle" | "Alarm" | ...
  runPolls?: number; // report Run this many times (to ?) after the last line, then Idle
  garbage?: boolean; // junk and [MSG:] lines around every ok
  m5Error?: number; // M5 is answered error:N (like error:9 under alarm lock)
  failWrites?: boolean; // every write fails
  failLineWrites?: boolean; // writes of gcode lines (ending in a newline) fail; realtime bytes still work
}

export class FakeGrbl implements Transport {
  written: string[] = []; // every raw write, in order
  lines: string[] = []; // every gcode line received, in order
  state: string;
  spindleOn = false;
  hold = false;
  maxRx = 0;
  resets = 0;
  closed = false;
  rxUsed = 0;
  private listeners = new Set<(c: string) => void>();
  private lineBuf = "";
  private pending: { line: string; len: number }[] = [];
  private programLines = 0;
  private runLeft = 0;
  private silent = false;
  private o: FakeOptions;

  constructor(o: FakeOptions = {}) {
    this.o = o;
    this.state = o.initialState ?? "Idle";
  }

  write(data: string): Promise<void> {
    if (this.o.failWrites || (this.o.failLineWrites && data.endsWith("\n") && data !== "M5\n")) return Promise.reject(new Error("EIO: device unplugged"));
    this.written.push(data);
    if (this.silent) return Promise.resolve(); // a dead link: nothing is heard, not even a reset
    for (const ch of data) {
      if (ch === "?") this.status();
      else if (ch === "!") this.hold = true;
      else if (ch === "~") this.hold = false;
      else if (ch === "\x18") this.reset();
      else if (ch === "\n") {
        const l = this.lineBuf;
        this.lineBuf = "";
        this.receive(l);
      } else this.lineBuf += ch;
    }
    return Promise.resolve();
  }

  onData(l: (c: string) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }

  // ---- test controls -----------------------------------------------------------------------------------------
  ack(n = 1): void {
    for (let i = 0; i < n; i++) {
      const p = this.pending.shift();
      if (!p) return;
      this.rxUsed -= p.len;
      this.apply(p.line);
      this.say((this.o.garbage ? "?!?junk\r\n[MSG:chatter]\r\n" : "") + "ok");
    }
  }
  get unacked(): number {
    return this.pending.length;
  }
  say(text: string): void {
    const t = text + (this.o.eol ?? "\r\n");
    const size = this.o.chunk ?? t.length;
    for (let i = 0; i < t.length; i += size) {
      const piece = t.slice(i, i + size);
      queueMicrotask(() => {
        for (const l of this.listeners) l(piece);
      });
    }
  }
  spontaneousBanner(): void {
    this.say(this.o.banner ?? "Grbl 1.1h ['$' for help]");
  }

  // ---- the controller ----------------------------------------------------------------------------------------
  private status(): void {
    if (this.silent) return;
    let s = this.state;
    if (this.hold && s !== "Alarm") s = "Hold:0";
    else if (s === "Idle" && this.runLeft > 0) {
      this.runLeft--;
      s = "Run";
    }
    this.say(`<${s}|MPos:0.000,0.000,0.000|FS:0,0>`);
  }

  private reset(): void {
    this.resets++;
    this.spindleOn = false;
    this.hold = false;
    this.pending = [];
    this.rxUsed = 0;
    this.state = this.o.initialState ?? "Idle"; // with homing enabled a real GRBL boots into Alarm
    if (!this.o.noBannerOnReset) this.spontaneousBanner();
  }

  private receive(line: string): void {
    if (this.silent) return;
    this.rxUsed += line.length + 1;
    this.maxRx = Math.max(this.maxRx, this.rxUsed);
    if (this.rxUsed > 127) throw new Error(`fake GRBL RX buffer overrun: ${this.rxUsed} > 127 bytes`);
    this.lines.push(line);
    const isProgram = line !== "M5"; // so errorOnLine / alarmOnLine / silentAfter count program lines, not the abort's M5
    if (isProgram) this.programLines++;
    const n = this.programLines;
    if (this.o.silentAfter !== undefined && n > this.o.silentAfter) {
      this.silent = true;
      return;
    }
    if (this.o.errorOnLine?.n === n && isProgram) {
      this.rxUsed -= line.length + 1;
      this.say(`error:${this.o.errorOnLine.code}`);
      return;
    }
    if (this.o.alarmOnLine?.n === n && isProgram) {
      this.rxUsed -= line.length + 1;
      this.state = "Alarm";
      this.say(`ALARM:${this.o.alarmOnLine.code}`);
      return;
    }
    if (line === "M5" && this.o.m5Error !== undefined) {
      this.rxUsed -= 3;
      this.say(`error:${this.o.m5Error}`);
      return;
    }
    if (this.state === "Alarm") {
      this.rxUsed -= line.length + 1;
      this.say("error:9");
      return;
    }
    this.pending.push({ line, len: line.length + 1 });
    if (!this.o.manualAck || line === "M5") this.ack(); // M5 is the safety command: the fake always answers it
    this.runLeft = this.o.runPolls ?? 0;
  }

  private apply(line: string): void {
    if (/^M3\b/.test(line)) this.spindleOn = true;
    if (/^M5\b/.test(line)) this.spindleOn = false;
  }
}

export const flush = () => new Promise<void>((r) => setImmediate(r));
export * from "./testing-marlin.ts";
