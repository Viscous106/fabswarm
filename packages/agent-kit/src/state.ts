// The kit's persistent state: $PCBX_KIT_HOME/state.json (default ~/.fabswarm-kit) = { paidJobs, spentByDay, salts } plus
// `layouts` (the hash of the layout each salt commits to; the layout bytes themselves are copied to
// layouts/<hash>.kicad_pcb so a reveal after a crash still has exactly what was committed).
//
// Writes are atomic: the new content goes to a temp file in the same directory and is renamed over state.json, so a
// crash leaves either the old complete file or the new complete file, never half of one.
//
// DECISION: a state file that cannot be read or does not have the expected shape is an ERROR the user sees
// (StateCorruptError, naming the file), never a silent reset to empty. paidJobs is what stops the agent paying the
// same print twice, and salts are what let a designer reveal; forgetting either silently would lose money or a win.
// The file is left untouched; the human inspects it and moves it away if they decide to start over.
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { hashBytes, Hex32, type Hex } from "@fabswarm/core";
import { z } from "zod";

const uint = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

// A payment's life: reserved (claimed and saved BEFORE the money is sent; if the kit dies here the payment MAY have been made)
// -> pending-delivery (money moved, reference known, seller has not delivered yet: retry with the SAME reference)
// -> paid (delivered), or lost (the seller refused for good, e.g. the quote changed: a human must resolve it).
// Entries written by an older kit have no status and read as paid.
export const PAID_STATUSES = ["reserved", "pending-delivery", "paid", "lost"] as const;
const PaidEntry = z.strictObject({
  amount: uint,
  ref: z.string().nullable(), // what may be shown: a ledger reference, or an x402 transaction id (never the bearer payload)
  sig: z.string().max(16384).optional(), // x402 only: the signed payload (PAYMENT-SIGNATURE), kept so a delivery can resend the SAME payment; never shown
  ts: uint,
  status: z.enum(PAID_STATUSES).default("paid"),
  fp: Hex32.optional(), // fingerprint of the job INSTANCE this payment belongs to (see jobFingerprint); absent = written by an older kit
  reqHash: Hex32.optional(), // hashJson of the requirements that were paid: a resume is only allowed against an identical quote
  req: z.record(z.string(), z.unknown()).optional(),
  note: z.string().max(500).optional(),
});
const KitStateSchema = z.strictObject({
  paidJobs: z.record(z.string(), PaidEntry), // "<kind>:<jobId>@<job fingerprint>" -> the payment; kind is print | verify | bounty
  spentByDay: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), uint), // UTC date -> tinybars, every instance's payments included
  // "<jobId>@<job fingerprint>" -> commit-reveal salt; a bare "<jobId>" key was written by an older kit
  salts: z.record(z.string().regex(/^[1-9][0-9]*(@[0-9a-f]{64})?$/), Hex32),
  layouts: z.record(z.string().regex(/^[1-9][0-9]*(@[0-9a-f]{64})?$/), Hex32), // same keys -> layoutHash the salt commits to
});
export type KitState = z.infer<typeof KitStateSchema>;
export type PaidEntry = z.infer<typeof PaidEntry>;

export class StateCorruptError extends Error {
  readonly path: string;
  constructor(path: string, why: string) {
    super(
      `The kit's state file is corrupt (${why}): ${path}. Refusing to continue, because resetting it would forget which jobs are already paid. ` +
        `The file was left untouched. Ask the human to inspect it, and to move it away only if they want to start from empty.`,
    );
    this.path = path;
  }
}

export function emptyState(): KitState {
  return { paidJobs: {}, spentByDay: {}, salts: {}, layouts: {} };
}

export function kitHome(env: Record<string, string | undefined> = process.env): string {
  return env.PCBX_KIT_HOME || join(homedir(), ".fabswarm-kit");
}

const stateFile = (home: string) => join(home, "state.json");

export function loadState(home: string): KitState {
  const path = stateFile(home);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
    throw new StateCorruptError(path, `unreadable: ${(e as Error).message}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new StateCorruptError(path, "not valid JSON");
  }
  const parsed = KitStateSchema.safeParse(raw);
  if (!parsed.success) throw new StateCorruptError(path, `unexpected shape: ${parsed.error.issues[0]?.path.join(".") || "root"}`);
  return parsed.data;
}

export function saveState(home: string, state: KitState): void {
  writeAtomic(stateFile(home), JSON.stringify(state, null, 2) + "\n");
}

// The layout the designer committed to, kept by hash (content-addressed, so it can never be overwritten with other bytes).
const layoutFile = (home: string, hash: Hex) => join(home, "layouts", `${hash}.kicad_pcb`);

export function saveLayout(home: string, hash: Hex, bytes: Uint8Array): void {
  const path = layoutFile(home, hash);
  if (existsSync(path) && hashBytes(new Uint8Array(readFileSync(path))) === hash) return;
  writeAtomic(path, bytes);
}

export function readLayout(home: string, hash: Hex): Uint8Array {
  const path = layoutFile(home, hash);
  if (!existsSync(path)) throw new Error(`no stored layout for ${hash} (expected ${path})`);
  return new Uint8Array(readFileSync(path));
}

// Durable as well as atomic: the temp file is fsynced before the rename, and the directory after it, so a power cut
// cannot leave a rename that points at unwritten data, or lose the rename itself.
function writeAtomic(path: string, data: string | Uint8Array): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const fd = openSync(tmp, "w", 0o600);
    try {
      writeSync(fd, typeof data === "string" ? Buffer.from(data) : data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    throw e;
  }
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // a platform that cannot fsync a directory: the file itself is already durable
  }
}
