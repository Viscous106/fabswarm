// Test support for the Marlin path (exported from @fabswarm/machine/testing): a scripted fake Marlin 2.1 on the far end of a
// Transport, and a fake spindle relay. It models the line-number/checksum protocol with resends, ok/echo/busy lines,
// "Unknown command", Error:, kill, host actions, the boot "start" banner, M400 (waits for queued moves) and M410.
import type { Transport } from "./transport.ts";

export interface FakeMarlinOptions {
  noStart?: boolean; // the board does not reset on open (no "start" banner)
  firmware?: string; // FIRMWARE_NAME value; default "Marlin 2.1.2.1 (Github)"
  corruptOnce?: number; // the line with this N fails its checksum once (Marlin answers Error + Resend + ok)
  unknown?: RegExp; // commands matching this get "echo:Unknown command"
  errorOn?: RegExp; // commands matching this get "Error:<something>"
  killOn?: RegExp; // commands matching this get "Error:Printer halted. kill() called!"
  actionOn?: { match: RegExp; action: string }; // print "//action:<action>" when a matching command arrives
  busyOn?: RegExp; // commands matching this print "busy: processing" before their ok
  manualAck?: RegExp; // commands matching this are not acknowledged until ack() is called
  silentOn?: RegExp; // commands matching this are never answered
  restartOn?: RegExp; // the board resets ("start") instead of answering
  failWrites?: boolean;
  chunk?: number; // deliver output in chunks of this many characters
}

export class FakeMarlin implements Transport {
  written: string[] = [];
  commands: string[] = []; // accepted commands (without N and checksum), in order
  raw: string[] = []; // lines received without a line number (e.g. the emergency M410)
  quickstopped = false;
  closed = false;
  private listeners = new Set<(c: string) => void>();
  private buf = "";
  private last = 0;
  private corrupted = new Set<number>();
  private held: string[] = [];
  private started = false;
  private o: FakeMarlinOptions;

  constructor(o: FakeMarlinOptions = {}) {
    this.o = o;
  }

  onData(listener: (chunk: string) => void): () => void {
    this.listeners.add(listener);
    if (!this.started && !this.o.noStart) {
      this.started = true;
      setTimeout(() => this.say("start", "echo:Marlin 2.1.2.1", "echo: Last Updated: 2023-01-01", "echo:Free Memory: 1234"), 0);
    }
    return () => this.listeners.delete(listener);
  }

  write(data: string): Promise<void> {
    if (this.o.failWrites) return Promise.reject(new Error("EIO: device unplugged"));
    this.written.push(data);
    this.buf += data;
    let k: number;
    while ((k = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, k);
      this.buf = this.buf.slice(k + 1);
      this.receive(line);
    }
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }

  // Prints a line as Marlin would (e.g. a keepalive) without any command.
  emit(...lines: string[]): void {
    this.say(...lines);
  }

  ack(): void {
    const l = this.held.shift();
    if (l !== undefined) this.say("ok");
  }

  private say(...lines: string[]): void {
    const text = lines.map((l) => `${l}\n`).join("");
    const size = this.o.chunk ?? text.length;
    for (let i = 0; i < text.length; i += size) {
      const part = text.slice(i, i + size);
      for (const l of this.listeners) l(part);
    }
  }

  private receive(line: string): void {
    const m = /^N(\d+) (.*)\*(\d+)$/.exec(line);
    if (!m) {
      this.raw.push(line);
      if (line.trim() === "M410") this.quickstopped = true;
      return;
    }
    const n = Number(m[1]);
    const cmd = m[2]!;
    let cs = 0;
    const body = `N${n} ${cmd}`;
    for (let i = 0; i < body.length; i++) cs ^= body.charCodeAt(i);
    const isReset = /^M110\b/.test(cmd);
    if (this.o.corruptOnce === n && !this.corrupted.has(n)) {
      this.corrupted.add(n);
      return this.say(`Error:checksum mismatch, Last Line: ${this.last}`, `Resend: ${this.last + 1}`, "ok");
    }
    if (cs !== Number(m[3])) return this.say(`Error:checksum mismatch, Last Line: ${this.last}`, `Resend: ${this.last + 1}`, "ok");
    if (!isReset && n !== this.last + 1) return this.say(`Error:Line Number is not Last Line Number+1, Last Line: ${this.last}`, `Resend: ${this.last + 1}`, "ok");
    this.last = isReset ? Number(/N(\d+)/.exec(cmd.slice(4))?.[1] ?? 0) : n;
    if (this.o.restartOn?.test(cmd)) return this.say("start");
    if (this.o.silentOn?.test(cmd)) return;
    if (this.o.unknown?.test(cmd)) return this.say(`echo:Unknown command: "${cmd}"`, "ok");
    if (this.o.killOn?.test(cmd)) return this.say("Error:Printer halted. kill() called!");
    if (this.o.errorOn?.test(cmd)) return this.say("Error:Something went wrong");
    this.commands.push(cmd);
    if (this.o.actionOn?.match.test(cmd)) this.say(`//action:${this.o.actionOn.action}`);
    if (this.o.busyOn?.test(cmd)) this.say("echo:busy: processing");
    if (/^M115\b/.test(cmd)) return this.say(`FIRMWARE_NAME:${this.o.firmware ?? "Marlin 2.1.2.1 (Github)"} SOURCE_CODE_URL:github.com/MarlinFirmware/Marlin PROTOCOL_VERSION:1.0 MACHINE_TYPE:Ender-3 EXTRUDER_COUNT:1 UUID:x`, "Cap:ARCS:0", "ok");
    if (this.o.manualAck?.test(cmd)) {
      this.held.push(cmd);
      return;
    }
    this.say("ok");
  }
}

export interface FakeRelayOptions {
  reply?: boolean; // answer "ON"/"OFF" to each command
  failWrites?: boolean;
  wrongReply?: boolean;
}

export class FakeRelay implements Transport {
  writes: string[] = [];
  on = false;
  closed = false;
  private listeners = new Set<(c: string) => void>();
  private o: FakeRelayOptions;
  constructor(o: FakeRelayOptions = {}) {
    this.o = o;
  }
  onData(listener: (chunk: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  write(data: string): Promise<void> {
    if (this.o.failWrites) return Promise.reject(new Error("EIO: relay unplugged"));
    this.writes.push(data.trim());
    const cmd = data.trim();
    if (cmd === "ON") this.on = true;
    if (cmd === "OFF") this.on = false;
    if (this.o.reply) setTimeout(() => this.listeners.forEach((l) => l(`${this.o.wrongReply ? "HUH" : cmd}\r\n`)), 0);
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
}
