// The print journal: a small durable record, per job, of how far the REAL machine got with the board. It exists because the job
// board only knows "PrintStarted" (paid) and "PrintDone" (photo taken); between those two a restart cannot tell a board that was
// never put on the machine from one that was milled and only lacks its photo. Cutting a second time ruins the stock.
//
//   started  written (and fsynced) right before the machine is told to print
//   milled   written (and fsynced) the moment the machine reports the cut finished, before the photo
//   done     the photo was taken and its hash is kept here BEFORE the job board is told, so a crash in between can finish the job
//   failed-before-motion
//            the print failed and the driver reported that NO G-code was ever sent (the toolpath was refused, a port did not open,
//            the operator never armed): the board is untouched. Not retried automatically. An operator who has looked at the bed
//            releases it with `pnpm -F @fabswarm/manufacturer journal release <jobId> --bed-checked` (with the agent stopped: the
//            journal lock guarantees it), which removes the entry so the paid job can print again.
//
// States only move forward. Every change is an atomic replace of the whole file: write a temp file, fsync it, rename it over the
// journal, fsync the directory. All of it is synchronous on purpose: the caller (a progress callback of the machine) must not move
// on until the record is on disk. A journal file that cannot be read is an error, never "empty": an empty journal would claim
// that nothing was ever cut.
//
// One process per journal file: opening a file journal takes `<file>.lock` (O_EXCL, holding the owner's pid; stale if that pid is
// dead or the content is garbage; the same pid may re-acquire; removed on exit), the same pattern as packages/agent-kit's kit.lock.
// Two processes would each keep their own in-memory copy and overwrite each other's `started` entries.
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

export class JournalError extends Error {
  readonly code: "CORRUPT" | "ILLEGAL" | "WRITE_FAILED" | "READ_FAILED" | "LOCKED";
  constructor(code: JournalError["code"], message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "JournalError";
    this.code = code;
  }
}

export type JournalState = "started" | "failed-before-motion" | "milled" | "done";
export interface JournalEntry {
  state: JournalState;
  startedAt: number;
  milledAt?: number;
  doneAt?: number;
  photoHash?: `0x${string}`;
  failedAt?: number; // failed-before-motion only
  error?: string; // failed-before-motion only: the failure's code
}

// The file system operations the journal needs, as a seam so tests can crash between any two of them.
export interface JournalFs {
  read(path: string): string | null; // null when the file does not exist
  mkdirp(dir: string): void;
  open(path: string): number; // create or truncate for writing, owner-only
  write(fd: number, data: string): void;
  fsync(fd: number): void;
  close(fd: number): void;
  rename(from: string, to: string): void;
  fsyncDir(dir: string): void;
}

export const nodeJournalFs: JournalFs = {
  read(path) {
    try {
      return readFileSync(path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  },
  mkdirp: (dir) => void mkdirSync(dir, { recursive: true, mode: 0o700 }),
  open(path) {
    const fd = openSync(path, "w", 0o600);
    chmodSync(path, 0o600); // a stale temp file may have been created with other permissions
    return fd;
  },
  write: (fd, data) => void writeSync(fd, data),
  fsync: (fd) => fsyncSync(fd),
  close: (fd) => closeSync(fd),
  rename: (from, to) => renameSync(from, to),
  fsyncDir(dir) {
    // Windows cannot open a directory for fsync (the rename itself is already durable enough there); POSIX needs it.
    if (process.platform === "win32") return;
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  },
};

const Hash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const Time = z.number().int().nonnegative();
const Entry = z
  .strictObject({
    state: z.enum(["started", "failed-before-motion", "milled", "done"]), startedAt: Time, milledAt: Time.optional(), doneAt: Time.optional(), photoHash: Hash.optional(),
    failedAt: Time.optional(), error: z.string().regex(/^[A-Z][A-Z0-9_]{1,40}$/).optional(),
  })
  .refine((e) => (e.state === "failed-before-motion" ? e.failedAt !== undefined && e.error !== undefined && e.milledAt === undefined && e.doneAt === undefined && e.photoHash === undefined : e.failedAt === undefined && e.error === undefined))
  .refine((e) => (e.state === "started" ? e.milledAt === undefined && e.doneAt === undefined && e.photoHash === undefined : true))
  .refine((e) => (e.state === "milled" ? e.milledAt !== undefined && e.doneAt === undefined && e.photoHash === undefined : true))
  .refine((e) => (e.state === "done" ? e.milledAt !== undefined && e.doneAt !== undefined && e.photoHash !== undefined : true));
const File = z.strictObject({ v: z.literal(1), legacyScanned: z.boolean(), jobs: z.record(z.string().regex(/^[1-9]\d{0,15}$/), Entry) });
type FileData = { v: 1; legacyScanned: boolean; jobs: Record<string, JournalEntry> };

const rank: Record<Exclude<JournalState, "failed-before-motion">, number> = { started: 0, milled: 1, done: 2 };

export class PrintJournal {
  private data: FileData;
  private readonly path: string | null;
  private readonly fs: JournalFs;
  private readonly now: () => number;

  private constructor(path: string | null, fs: JournalFs, now: () => number, data: FileData) {
    this.path = path;
    this.fs = fs;
    this.now = now;
    this.data = data;
  }

  // `path` null keeps the journal in memory only (the simulated machine has nothing to lose). A missing file is created.
  static open(path: string | null, opts: { fs?: JournalFs; now?: () => number } = {}): PrintJournal {
    const fs = opts.fs ?? nodeJournalFs;
    const now = opts.now ?? Date.now;
    const empty: FileData = { v: 1, legacyScanned: false, jobs: {} };
    if (path === null) return new PrintJournal(null, fs, now, empty);
    if (opts.fs === undefined) acquireLock(path); // a test's fake file system has no second process to guard against
    let text: string | null;
    try {
      text = fs.read(path);
    } catch (e) {
      throw new JournalError("READ_FAILED", `cannot read the print journal ${path}: ${errText(e)}. It was left untouched; fix the permissions or the file, then start again`, e);
    }
    if (text === null) {
      const j = new PrintJournal(path, fs, now, empty);
      try {
        fs.mkdirp(dirname(path));
      } catch (e) {
        throw new JournalError("WRITE_FAILED", `cannot create the print journal directory for ${path}: ${errText(e)}`, e);
      }
      j.commit(empty);
      return j;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new JournalError("CORRUPT", `the print journal ${path} is not valid JSON; it was left untouched. Check the machine bed for every job, then repair or remove the file by hand`, e);
    }
    const parsed = File.safeParse(raw);
    if (!parsed.success) throw new JournalError("CORRUPT", `the print journal ${path} is not a valid journal (${parsed.error.issues[0]?.message ?? "bad shape"}); it was left untouched. Check the machine bed for every job, then repair or remove the file by hand`);
    return new PrintJournal(path, fs, now, parsed.data as FileData);
  }

  // True once resume() has gone through the jobs that were already printing before this journal existed (see app.ts).
  get legacyScanned(): boolean {
    return this.data.legacyScanned;
  }

  markLegacyScanned(): void {
    if (this.data.legacyScanned) return;
    this.commit({ ...this.data, legacyScanned: true });
  }

  get(jobId: number): JournalEntry | undefined {
    const e = this.data.jobs[String(jobId)];
    return e ? { ...e } : undefined;
  }

  started(jobId: number): void {
    this.advance(jobId, "started", {});
  }

  milled(jobId: number): void {
    this.advance(jobId, "milled", { milledAt: this.now() });
  }

  done(jobId: number, photoHash: `0x${string}`): void {
    if (!Hash.safeParse(photoHash).success) throw new JournalError("ILLEGAL", `job ${jobId}: the photo hash must be a 32-byte hex hash`);
    const cur = this.data.jobs[String(jobId)];
    if (cur?.state === "done" && cur.photoHash !== undefined && cur.photoHash.toLowerCase() !== photoHash.toLowerCase()) {
      throw new JournalError("ILLEGAL", `job ${jobId} is already done with a different photo`);
    }
    this.advance(jobId, "done", { doneAt: this.now(), photoHash });
  }

  // The print failed and the driver proved nothing moved (see @fabswarm/machine motionOf). Only from `started`.
  failedBeforeMotion(jobId: number, error: string): void {
    if (!/^[A-Z][A-Z0-9_]{1,40}$/.test(error)) throw new JournalError("ILLEGAL", `job ${jobId}: the failure code must be an UPPER_CASE code`);
    const cur = this.data.jobs[String(jobId)];
    if (cur?.state === "failed-before-motion") return;
    if (cur?.state !== "started") throw new JournalError("ILLEGAL", `job ${jobId} is ${cur?.state ?? "not in the journal"}; only a started job can fail before motion`);
    this.commit({ ...this.data, jobs: { ...this.data.jobs, [String(jobId)]: { state: "failed-before-motion", startedAt: cur.startedAt, failedAt: this.now(), error } } });
  }

  // Operator only (journal-cli.ts, never an HTTP route or an agent action): forget a job whose board is known to be untouched, so
  // the paid job can print again. `bedChecked` is the operator's statement that they looked at the machine. A milled or done job
  // is never released: its board exists.
  release(jobId: number, o: { bedChecked: boolean }): JournalEntry {
    if (!o.bedChecked) throw new JournalError("ILLEGAL", "look at the machine bed first, then pass --bed-checked");
    const cur = this.data.jobs[String(jobId)];
    if (cur === undefined) throw new JournalError("ILLEGAL", `job ${jobId} is not in the print journal`);
    if (cur.state === "milled" || cur.state === "done") throw new JournalError("ILLEGAL", `job ${jobId} is ${cur.state}: its board was cut, so it is never released to be cut again`);
    const jobs = { ...this.data.jobs };
    delete jobs[String(jobId)];
    this.commit({ ...this.data, jobs });
    return { ...cur };
  }

  // Every job in the journal (for the operator's `journal show`).
  entries(): [number, JournalEntry][] {
    return Object.entries(this.data.jobs).map(([k, v]) => [Number(k), { ...v }]);
  }

  private advance(jobId: number, to: Exclude<JournalState, "failed-before-motion">, fields: Partial<JournalEntry>): void {
    if (!Number.isSafeInteger(jobId) || jobId < 1) throw new JournalError("ILLEGAL", `bad job id ${String(jobId)}`);
    const cur = this.data.jobs[String(jobId)];
    if (cur?.state === "failed-before-motion") throw new JournalError("ILLEGAL", `job ${jobId} failed before any motion; an operator must release it (journal release ${jobId} --bed-checked) before it can be printed`);
    if (cur === undefined) {
      if (to !== "started") throw new JournalError("ILLEGAL", `job ${jobId} cannot be ${to}: it never started`);
    } else {
      if (rank[to] === rank[cur.state]) return; // already there
      if (rank[to] < rank[cur.state]) throw new JournalError("ILLEGAL", `job ${jobId} is ${cur.state}; it cannot go back to ${to}`);
      if (rank[to] > rank[cur.state] + 1) throw new JournalError("ILLEGAL", `job ${jobId} cannot go from ${cur.state} to ${to}`);
    }
    const next: JournalEntry = cur === undefined ? { state: to, startedAt: this.now() } : { ...cur, state: to, ...fields };
    this.commit({ ...this.data, jobs: { ...this.data.jobs, [String(jobId)]: next } });
  }

  // Replace the file atomically and durably; the in-memory state only moves once the file has.
  private commit(next: FileData): void {
    if (this.path !== null) {
      try {
        const tmp = `${this.path}.tmp`;
        const fd = this.fs.open(tmp);
        try {
          this.fs.write(fd, JSON.stringify(next) + "\n");
          this.fs.fsync(fd);
        } finally {
          this.fs.close(fd);
        }
        this.fs.rename(tmp, this.path);
        this.fs.fsyncDir(dirname(this.path));
      } catch (e) {
        throw new JournalError("WRITE_FAILED", `cannot write the print journal ${this.path}: ${errText(e)}`, e);
      }
    }
    this.data = next;
  }
}

const lockHeld = new Set<string>();
let exitHooked = false;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // exists, owned by someone else
  }
}

function lockOwner(lock: string): number | null {
  try {
    const n = Number(readFileSync(lock, "utf8").trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function releaseLocks(): void {
  for (const lock of lockHeld) {
    if (lockOwner(lock) !== process.pid) continue;
    try {
      unlinkSync(lock);
    } catch {
      // already gone
    }
  }
  lockHeld.clear();
}

function acquireLock(path: string): void {
  const lock = `${path}.lock`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  } catch (e) {
    throw new JournalError("WRITE_FAILED", `cannot create the print journal directory for ${path}: ${errText(e)}`, e);
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      try {
        writeSync(fd, `${process.pid}\n`);
      } finally {
        closeSync(fd);
      }
      lockHeld.add(lock);
      if (!exitHooked) {
        exitHooked = true;
        process.on("exit", releaseLocks);
      }
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw new JournalError("WRITE_FAILED", `cannot take the print journal lock ${lock}: ${errText(e)}`, e);
    }
    const owner = lockOwner(lock);
    if (owner === process.pid) {
      lockHeld.add(lock);
      return;
    }
    if (owner !== null && pidAlive(owner)) {
      throw new JournalError(
        "LOCKED",
        `the print journal ${path} is in use by another running process (pid ${owner}). Two agents must not share one journal: they would overwrite each other's records of which boards were cut. ` +
          `Use a different journal file (PCBX_JOURNAL_FILE or PCBX_DATA_DIR) for this one. If no other agent is running (the pid was reused), delete ${lock}.`,
      );
    }
    // stale: break it only if it is still the same stale content
    if (lockOwner(lock) === owner) {
      try {
        unlinkSync(lock);
      } catch {
        // someone else broke it first
      }
    }
  }
  throw new JournalError("LOCKED", `could not take the print journal lock ${lock}`);
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
