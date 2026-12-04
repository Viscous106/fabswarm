// GrblMachine: the manufacturer's `Machine` (agents/manufacturer/src/app.ts) backed by a mill: GRBL (grbl.ts) or, with
// `firmware: "marlin"`, the Ender 3 with its spindle relay (marlin.ts). Everything before the controller (toolpath, clamp,
// preview, arm switch, photo) is the same for both.
//
//   print(fab) = pick the fab files -> pcb2gcode -> clamp + preview EVERY operation (any violation refuses the whole job BEFORE the
//                serial port is even opened) -> connect -> wait for the operator's ARM -> stream (arm re-checked every N lines)
//                -> webcam photo, stored by hash -> return the photo hash.
//
// A print that fails part-way leaves the spindle off (see grbl.ts) and rejects; the manufacturer logs it and the job stays "Printing".
// Prints are serialized: one machine, one board at a time. `print` structurally matches `Machine` from the manufacturer package
// (a test in agents/manufacturer checks the assignment at compile time).
import type { FilesPort, Hex } from "@fabswarm/core";
import { ArmSwitch, type ArmPort } from "./arm.ts";
import type { MachineConfig } from "./config.ts";
import { GrblController, GrblError, type GrblOptions } from "./grbl.ts";
import { MarlinController, MarlinError, Relay, type MarlinOptions, type RelayOptions } from "./marlin.ts";
import { commandCapture, takePhoto, type Capture } from "./photo.ts";
import { clampGcode, GcodeError, type ClampEvent, type Preview } from "./safety.ts";
import { execFileRunner, limitsForOperation, runPcb2gcode, type CommandRunner, type FabFile, type Operation } from "./toolpath.ts";
import type { Transport } from "./transport.ts";

// Whether the machine may have moved before a print failed. "none" is reported only when no line of G-code was ever sent (the
// toolpath was refused, a port did not open, the controller did not connect, the operator never armed, the print was stopped
// first): the board is untouched. Anything after streaming began is "possible". The manufacturer journals a "none" failure so
// an operator can release the job (journal release --bed-checked); a "possible" one always needs the bed checked by hand.
export type Motion = "none" | "possible";
export function motionOf(e: unknown): Motion {
  return typeof e === "object" && e !== null && (e as { motion?: unknown }).motion === "none" ? "none" : "possible";
}
const withMotion = <E>(e: E, motion: Motion): E => {
  if (typeof e === "object" && e !== null) {
    try {
      Object.defineProperty(e, "motion", { value: motion, enumerable: true, configurable: true });
    } catch {
      // a frozen error: motionOf() then reports "possible", the safe answer
    }
  }
  return e;
};

// What the manufacturer passes with each print (agents/manufacturer/src/app.ts PrintContext).
export interface MachinePrintContext {
  jobId?: number;
  signal?: AbortSignal; // aborting it stops the print: the controller's cancel (GRBL: hold + reset; Marlin: relay OFF + M410)
  onProgress?: (p: PrintProgress) => void;
}

export class MachineError extends Error {
  code: "UNSAFE_TOOLPATH" | "TOO_LONG" | "ABORTED";
  operation: Operation | undefined;
  constructor(code: MachineError["code"], message: string, operation?: Operation, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "MachineError";
    this.code = code;
    this.operation = operation;
  }
}

export interface PrintProgress {
  phase: "idle" | "planning" | "connecting" | "waiting-arm" | "printing" | "paused" | "photo" | "done";
  op: Operation | undefined;
  opIndex: number;
  opCount: number;
  acked: number;
  total: number;
}

export interface PlannedOperation {
  op: Operation;
  lines: string[];
  preview: Preview;
  clamps: ClampEvent[];
  warnings: string[];
}
export interface Plan {
  operations: PlannedOperation[];
  estimatedSeconds: number;
}

export interface GrblMachineDeps {
  files: FilesPort;
  openTransport: () => Promise<Transport>;
  openRelayTransport?: () => Promise<Transport>; // the spindle relay's port: required with firmware "marlin"
  marlin?: MarlinOptions; // test seam: overrides the timing options derived from the config
  relay?: Partial<RelayOptions>; // test seam
  runner?: CommandRunner; // default: the real execFile runner
  capture?: Capture; // default: the configured photo command through `runner`
  arm?: ArmPort; // default: an ArmSwitch on cfg.arm.file
  grbl?: GrblOptions; // test seam: overrides the timing options derived from the config
  workDir?: string;
  log?: (message: string) => void;
  onProgress?: (p: PrintProgress) => void;
  sleep?: (ms: number) => Promise<void>;
}

export class GrblMachine {
  private cfg: MachineConfig;
  private d: GrblMachineDeps;
  private arm: ArmPort;
  private runner: CommandRunner;
  private capture: Capture;
  private chain: Promise<unknown> = Promise.resolve();
  private progress: PrintProgress = { phase: "idle", op: undefined, opIndex: 0, opCount: 0, acked: 0, total: 0 };
  private active: { cancel(): Promise<unknown> } | null = null;
  private ctxProgress: ((p: PrintProgress) => void) | undefined;

  constructor(cfg: MachineConfig, deps: GrblMachineDeps) {
    if (cfg.firmware === "marlin" && !deps.openRelayTransport) throw new Error("firmware marlin needs openRelayTransport (the spindle relay's serial port)");
    this.cfg = cfg;
    this.d = deps;
    this.runner = deps.runner ?? execFileRunner;
    this.arm = deps.arm ?? new ArmSwitch({ path: cfg.arm.file, maxAgeMs: cfg.arm.maxAgeMs });
    this.capture = deps.capture ?? commandCapture(this.runner, cfg.photo, deps.workDir === undefined ? {} : { workDir: deps.workDir });
  }

  get status(): PrintProgress {
    return { ...this.progress };
  }

  // Dry run: toolpath + safety clamp + preview for every operation. Opens nothing, moves nothing.
  async plan(fab: readonly FabFile[]): Promise<Plan> {
    const c = this.cfg;
    const gcode = await runPcb2gcode(this.runner, fab, c.toolpath, c.operations, {
      timeoutMs: c.pcb2gcode.timeoutMs, command: c.pcb2gcode.command, ...(this.d.workDir === undefined ? {} : { workDir: this.d.workDir }),
    });
    const operations: PlannedOperation[] = [];
    for (const op of c.operations) {
      try {
        const r = clampGcode(gcode[op]!, limitsForOperation(op, c.limits), {
          outOfBounds: c.outOfBounds, rapidRate: c.rapidRate, spindleRequiredBelowZ: c.spindleRequiredBelowZ,
        });
        operations.push({ op, lines: r.lines, preview: r.report.preview, clamps: r.report.clamps, warnings: r.report.warnings });
        const p = r.report.preview;
        this.log(`${op}: ${p.lines} lines, ${p.cuttingLength.toFixed(1)} mm cutting, ~${(p.estimatedSeconds / 60).toFixed(1)} min, minZ ${p.minZ}, max F ${p.maxFeed}${r.report.clamps.length ? `, ${r.report.clamps.length} value(s) clamped` : ""}`);
      } catch (e) {
        if (e instanceof GcodeError) throw new MachineError("UNSAFE_TOOLPATH", `${op}: ${e.message} [${e.code}]`, op, e);
        throw e;
      }
    }
    const estimatedSeconds = operations.reduce((a, o) => a + o.preview.estimatedSeconds, 0);
    if (estimatedSeconds > c.maxJobMinutes * 60) {
      throw new MachineError("TOO_LONG", `the estimate is ${(estimatedSeconds / 60).toFixed(1)} min, more than maxJobMinutes (${c.maxJobMinutes})`);
    }
    return { operations, estimatedSeconds };
  }

  // One board at a time. Resolves with the hash of the photo of the finished board. A failure carries `motion` (see motionOf).
  print(fab: readonly FabFile[], ctx: MachinePrintContext = {}): Promise<Hex> {
    const p = this.chain.catch(() => {}).then(() => this.run(fab, ctx));
    this.chain = p;
    return p;
  }

  // Only the photo, for a board that was already milled (a restart between the cut and the photo). Never moves the machine.
  takePhoto(_ctx: MachinePrintContext = {}): Promise<Hex> {
    const p = this.chain.catch(() => {}).then(() => this.photo());
    this.chain = p;
    return p;
  }

  // Stops the print that is running, if any (graceful shutdown): the controller's own cancel sequence.
  async stop(): Promise<void> {
    await this.active?.cancel().catch(() => {});
  }

  private async run(fab: readonly FabFile[], ctx: MachinePrintContext): Promise<Hex> {
    const c = this.cfg;
    // The context's progress callback is used only when the machine was built without one (with @fabswarm/manufacturer's
    // progressBridge the built-in callback already forwards to the same context: calling both would report twice).
    this.ctxProgress = this.d.onProgress ? undefined : ctx.onProgress;
    let motion: Motion = "none";
    this.set({ phase: "planning", op: undefined, opIndex: 0, opCount: c.operations.length, acked: 0, total: 0 });
    try {
      if (ctx.signal?.aborted) throw new MachineError("ABORTED", "the print was stopped before it started");
      const plan = await this.plan(fab);
      this.set({ phase: "connecting" });
      const ctl = await this.controller();
      this.active = ctl;
      const onAbort = () => void ctl.cancel().catch(() => {});
      ctx.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        await ctl.connect();
        for (let i = 0; i < plan.operations.length; i++) {
          const op = plan.operations[i]!;
          this.set({ phase: "waiting-arm", op: op.op, opIndex: i, acked: 0, total: op.lines.length });
          this.log(`${op.op}: waiting for the operator to arm (${this.arm instanceof ArmSwitch ? `touch ${this.arm.path}` : "arm switch"})`);
          await this.arm.waitUntilArmed({ requireDisarmFirst: i > 0, timeoutMs: c.arm.waitTimeoutMs });
          if (ctx.signal?.aborted) throw new MachineError("ABORTED", "the print was stopped");
          this.set({ phase: "printing" });
          this.log(`${op.op}: streaming ${op.lines.length} lines`);
          motion = "possible"; // from the first line on, the machine may have moved
          await ctl.stream(op.lines, {
            onProgress: (p) => this.set({ acked: p.acked, total: p.total }),
            gate: async () => {
              const armed = (await this.arm.check()).armed;
              this.set({ phase: armed ? "printing" : "paused" });
              return armed;
            },
            gateEvery: c.arm.checkEveryLines,
          });
        }
      } catch (e) {
        // A GrblError from stream() has already run the abort sequence. Anything else (an arm timeout, a bug) may leave the machine
        // between operations with the spindle off, but cancel is harmless there and certain everywhere else.
        if (!(e instanceof GrblError || e instanceof MarlinError)) await ctl.cancel().catch(() => {});
        throw e;
      } finally {
        ctx.signal?.removeEventListener("abort", onAbort);
        this.active = null;
        await ctl.close().catch(() => {});
      }
      this.set({ phase: "photo" });
      const hash = await this.photo();
      this.set({ phase: "done" });
      return hash;
    } catch (e) {
      this.set({ phase: "idle" });
      this.log(`print failed (${motion === "none" ? "before any motion" : "the machine may have moved"}): ${e instanceof Error ? e.message : String(e)}`);
      throw withMotion(e, motion);
    } finally {
      this.ctxProgress = undefined;
    }
  }

  // The controller for this machine's firmware, on freshly opened ports. Nothing is opened before a print starts.
  private async controller(): Promise<GrblController | MarlinController> {
    const c = this.cfg;
    if (c.firmware === "marlin") {
      const m = c.marlin;
      const relayPort = await this.d.openRelayTransport!();
      let transport: Transport;
      try {
        transport = await this.d.openTransport();
      } catch (e) {
        await relayPort.close().catch(() => {});
        throw e;
      }
      const relay = new Relay(relayPort, {
        bootMs: m.relay.bootMs, onCommand: m.relay.onCommand, offCommand: m.relay.offCommand, replyTimeoutMs: m.relay.replyTimeoutMs,
        ...(m.relay.reply === undefined ? {} : { reply: new RegExp(m.relay.reply) }), ...this.d.relay,
      });
      return new MarlinController(transport, relay, {
        startTimeoutMs: m.startTimeoutMs, connectTimeoutMs: m.connectTimeoutMs, ackTimeoutMs: m.ackTimeoutMs, maxPauseMs: c.arm.maxPauseMs,
        zeroAtStart: m.zeroAtStart, dialect: { rapidFeed: m.rapidFeed, arcSegmentMm: m.arcSegmentMm }, ...this.d.marlin,
      });
    }
    const transport = await this.d.openTransport();
    return new GrblController(transport, {
      flow: c.grbl.flow, ackTimeoutMs: c.grbl.ackTimeoutMs, silenceTimeoutMs: c.grbl.silenceTimeoutMs, statusIntervalMs: c.grbl.statusIntervalMs,
      connectTimeoutMs: c.grbl.connectTimeoutMs, home: c.grbl.home, maxPauseMs: c.arm.maxPauseMs, ...this.d.grbl,
    });
  }

  private async photo(): Promise<Hex> {
    const { retries, retryDelayMs } = this.cfg.photo;
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let last: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await takePhoto(this.capture, this.d.files);
      } catch (e) {
        last = e;
        this.log(`photo attempt ${attempt + 1} failed: ${e instanceof Error ? e.message : String(e)}`);
        if (attempt < retries) await sleep(retryDelayMs);
      }
    }
    throw last;
  }

  private set(p: Partial<PrintProgress>): void {
    this.progress = { ...this.progress, ...p };
    try {
      this.d.onProgress?.({ ...this.progress });
      this.ctxProgress?.({ ...this.progress });
    } catch {
      // progress reporting must never stop a print
    }
  }

  private log(m: string): void {
    this.d.log?.(`[machine] ${m}`);
  }
}
