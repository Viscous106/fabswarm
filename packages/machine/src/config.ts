// The machine configuration: one JSON file (PCBX_MACHINE_CONFIG). Every machine-specific number lives here, with a conservative
// default that is a PLACEHOLDER for assumption A1, not a measurement. Only `serial.device` is required. The file is validated
// strictly: unknown keys are errors (a typo must not silently fall back to a default), numbers must be sane, and the toolpath
// parameters are cross-checked against the safety limits so a config that would be refused at print time is refused at startup.
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { checkToolpathAgainstLimits, ToolpathConfig } from "./toolpath.ts";

export class MachineConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MachineConfigError";
  }
}

const BAUDS = [9600, 19200, 38400, 57600, 115200, 230400, 250000, 460800, 921600] as const;
const pos = (max: number) => z.number().positive().max(max);
const range = (bound: number) =>
  z
    .tuple([z.number().min(-bound).max(bound), z.number().min(-bound).max(bound)])
    .refine(([a, b]) => a < b, { message: "must be [min, max] with min below max" });

const Limits = z
  .strictObject({
    x: range(2000).default([0, 100]), // mm, work coordinates (zero at the board's corner)
    y: range(2000).default([0, 75]),
    zFloor: z.number().min(-50).max(50).default(-0.2), // deepest Z for isolation routing
    zFloorThrough: z.number().min(-50).max(50).default(-1.9), // deepest Z for drilling and the outline (through the board)
    zMax: pos(200).default(10), // highest Z
    maxFeed: pos(5000).default(300), // mm/min cap on any feed
    maxSpindle: pos(100000).default(10000), // cap on S (units set by GRBL $30)
  })
  .superRefine((l, ctx) => {
    if (!(l.zFloor < l.zMax)) ctx.addIssue({ code: "custom", path: ["zFloor"], message: "must be below zMax" });
    if (!(l.zFloorThrough <= l.zFloor)) ctx.addIssue({ code: "custom", path: ["zFloorThrough"], message: "must not be above zFloor" });
  });

const Operations = z
  .array(z.enum(["back", "drill", "outline"]))
  .min(1)
  .refine((o) => new Set(o).size === o.length, { message: "must not repeat an operation" })
  .refine((o) => o.includes("back"), { message: 'must include "back" (isolation routing)' })
  .refine((o) => o.every((x, i) => i === 0 || ["back", "drill", "outline"].indexOf(o[i - 1]!) < ["back", "drill", "outline"].indexOf(x)), { message: "must be in the order back, drill, outline" });

const DEVICE = z.string().regex(/^(\/dev\/[A-Za-z0-9._\/-]+|COM\d{1,3})$/, "must be a /dev/... path or a COMn port");

// The Marlin path (issue #25): an Ender 3 with the spindle on an Arduino relay that has its own serial port.
const Marlin = z
  .strictObject({
    startTimeoutMs: pos(120_000).default(8000), // wait for Marlin's "start" after the port opens (the CH340 resets the board)
    connectTimeoutMs: pos(120_000).default(5000),
    ackTimeoutMs: pos(3_600_000).default(600_000), // M400 holds its ok until every queued move has finished
    rapidFeed: pos(3000).default(600), // mm/min for G0 travel (Marlin would otherwise reuse the last cutting feed)
    arcSegmentMm: z.number().min(0.01).max(5).default(0.2), // arcs are cut into straight segments no longer than this
    zeroAtStart: z.enum(["xyz", "z"]).default("xyz"), // what the first operation's G92 zeroes at the touched-off point
    relay: z
      .strictObject({
        device: DEVICE.optional(), // the Arduino's port (required with firmware "marlin")
        baud: z.number().refine((b) => (BAUDS as readonly number[]).includes(b), { message: `must be one of ${BAUDS.join(", ")}` }).default(9600),
        bootMs: z.number().min(0).max(30_000).default(2500), // the Arduino resets when its port opens
        onCommand: z.string().regex(/^[A-Za-z0-9_ ]{1,32}$/).default("ON"),
        offCommand: z.string().regex(/^[A-Za-z0-9_ ]{1,32}$/).default("OFF"),
        reply: z.string().max(200).optional(), // a regular expression every answer must match; unset = no answer expected
        replyTimeoutMs: pos(60_000).default(1500),
      })
      .prefault({}),
  })
  .prefault({});

export const MachineConfigSchema = z
  .strictObject({
    firmware: z.enum(["grbl", "marlin"]).default("grbl"),
    marlin: Marlin,
    serial: z.strictObject({
      device: DEVICE,
      baud: z.number().refine((b) => (BAUDS as readonly number[]).includes(b), { message: `must be one of ${BAUDS.join(", ")}` }).default(115200),
    }).prefault({} as never), // a missing `serial` reports "serial.device" as the thing that is missing
    grbl: z
      .strictObject({
        flow: z.enum(["simple", "counting"]).default("simple"), // simple ok/ack, or character counting
        ackTimeoutMs: pos(3_600_000).default(600_000), // longest an `ok` may take
        silenceTimeoutMs: pos(300_000).default(5000), // no bytes at all for this long = dead link
        statusIntervalMs: z.number().min(0).max(10_000).default(250), // `?` polling while streaming; 0 = off
        connectTimeoutMs: pos(120_000).default(5000),
        home: z.boolean().default(false), // run $H on connect (needs limit switches; off by default)
      })
      .prefault({}),
    limits: Limits.prefault({}),
    outOfBounds: z.enum(["reject", "clamp"]).default("reject"),
    spindleRequiredBelowZ: z.number().min(-100).max(100).default(0), // a move ending below this Z needs the spindle on
    rapidRate: pos(20000).default(1000), // mm/min, for the time estimate only
    toolpath: ToolpathConfig.prefault({}),
    operations: Operations.default(["back"]),
    pcb2gcode: z.strictObject({ command: z.string().regex(/^[A-Za-z0-9_.\/+-]+$/).max(200).default("pcb2gcode"), timeoutMs: pos(3_600_000).default(120_000) }).prefault({}),
    arm: z
      .strictObject({
        file: z.string().min(1).max(500).default("./ARMED"),
        maxAgeMs: pos(86_400_000).default(30_000), // how recently the arm file must have been touched
        checkEveryLines: z.number().int().min(1).max(10_000).default(20), // re-check the arm file every N G-code lines
        waitTimeoutMs: pos(86_400_000).default(600_000), // how long to wait for the operator to arm
        maxPauseMs: pos(86_400_000).default(600_000), // a disarmed pause longer than this cancels the job
      })
      .prefault({}),
    photo: z
      .strictObject({
        command: z.string().regex(/^[A-Za-z0-9_.\/+-]+$/).max(200).default("fswebcam"),
        args: z.array(z.string().max(200)).max(40).default(["-r", "1280x720", "--no-banner", "--jpeg", "90", "{out}"]),
        timeoutMs: pos(300_000).default(20_000),
        retries: z.number().int().min(0).max(10).default(2),
        retryDelayMs: z.number().min(0).max(60_000).default(1000),
      })
      .refine((p) => p.args.some((a) => a.includes("{out}")), { path: ["args"], message: "must contain the {out} placeholder" })
      .prefault({}),
    maxJobMinutes: pos(24 * 60).default(90), // refuse a job whose estimate exceeds this
  })
  .superRefine((c, ctx) => {
    for (const m of checkToolpathAgainstLimits(c.toolpath, c.limits, c.operations)) ctx.addIssue({ code: "custom", path: [], message: m });
    if (c.marlin.relay.reply !== undefined) {
      try {
        new RegExp(c.marlin.relay.reply);
      } catch {
        ctx.addIssue({ code: "custom", path: ["marlin", "relay", "reply"], message: "must be a valid regular expression" });
      }
    }
    if (c.firmware === "marlin") {
      if (!c.marlin.relay.device) ctx.addIssue({ code: "custom", path: ["marlin", "relay", "device"], message: "is required with firmware marlin (the spindle relay's serial port)" });
      else if (c.marlin.relay.device === c.serial.device) ctx.addIssue({ code: "custom", path: ["marlin", "relay", "device"], message: "must not be the printer's own port" });
      // Shreyansh's rule for this machine: approach and retract at least 5 mm above the work surface.
      if (c.toolpath.zsafe < 5) ctx.addIssue({ code: "custom", path: ["toolpath", "zsafe"], message: 'must be at least 5 mm with firmware "marlin" (approach and retract 5 mm above the work)' });
      if (c.grbl.home) ctx.addIssue({ code: "custom", path: ["grbl", "home"], message: "homing is never done on the Ender (the head carries a cutting bit)" });
    }
  });

export type MachineConfig = z.output<typeof MachineConfigSchema>;

function format(err: z.ZodError): string {
  return err.issues.map((i) => `  - ${i.path.join(".") || "(config)"}: ${i.message}`).join("\n");
}

export function parseMachineConfig(input: unknown, env: { armedFile?: string | undefined } = {}): MachineConfig {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new MachineConfigError("invalid machine config: it must be a JSON object");
  const r = MachineConfigSchema.safeParse(input);
  if (!r.success) throw new MachineConfigError(`invalid machine config:\n${format(r.error)}`);
  const cfg = r.data;
  if (env.armedFile !== undefined && env.armedFile !== "") cfg.arm.file = env.armedFile;
  return cfg;
}

export async function loadMachineConfig(path: string, env: { armedFile?: string | undefined } = {}, read: (p: string) => Promise<string> = (p) => readFile(p, "utf8")): Promise<MachineConfig> {
  let text: string;
  try {
    text = await read(path);
  } catch (e) {
    throw new MachineConfigError(`cannot read the machine config ${path}: ${(e as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new MachineConfigError(`the machine config ${path} is not valid JSON`);
  }
  try {
    return parseMachineConfig(json, env);
  } catch (e) {
    if (e instanceof MachineConfigError) throw new MachineConfigError(`${path}: ${e.message}`);
    throw e;
  }
}
