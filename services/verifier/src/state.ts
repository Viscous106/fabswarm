// What the verifier remembers across a restart, in one small JSON file (PCBX_VERIFIER_STATE_FILE):
//   runs    pipeline runs begun per (job, designer), so a restart does not hand a crash-looping layout fresh runs
//           (one fee buys at most MAX_RUNS), pruned once the job's score window is long past
//   claims  completed payment references and the response each bought, so a consumed fee reference cannot be
//           replayed against a fresh request after a restart; the same reference for the SAME quote still replays
//           its response (core's requirePayment decides that by quoteHash), pruned after the retention
// A claim still pending when the process dies is never written, so it is simply fresh again after the restart.
//
// Every change is on disk before the call that made it resolves: write a temporary file next to the state file,
// fsync it, rename it over the state file, fsync the directory. A file that is not valid state makes `open` throw a
// StateFileError (the service must refuse to start): it is never reset, because resetting would hand every counter
// and every consumed reference back.
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { PaymentClaims, StoredResponse } from "@fabswarm/core/server";
import { z } from "zod";

/** Pipeline runs begun per (job, designer). `bump` resolves once the new count is durable. */
export interface RunCounts {
  get(jobId: number, designer: string): number;
  bump(jobId: number, designer: string, scoreDl: number): Promise<void>;
}

export class MemoryRunCounts implements RunCounts {
  private readonly counts = new Map<string, number>();

  get(jobId: number, designer: string): number {
    return this.counts.get(`${jobId}:${designer}`) ?? 0;
  }

  async bump(jobId: number, designer: string): Promise<void> {
    this.counts.set(`${jobId}:${designer}`, this.get(jobId, designer) + 1);
  }
}

export class StateFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StateFileError";
  }
}

export const DEFAULT_RETENTION_SECONDS = 7 * 86_400;

const Int = z.number().int().nonnegative();
const FileShape = z.strictObject({
  v: z.literal(1),
  runs: z.record(z.string(), z.strictObject({ runs: Int.min(1), scoreDl: Int })),
  claims: z.record(z.string(), z.strictObject({ quoteHash: z.string(), status: Int, contentType: z.string(), body: z.string(), at: Int })),
});

type Run = { runs: number; scoreDl: number };
type Done = StoredResponse & { at: number };

export interface VerifierState {
  runs: RunCounts;
  claims: PaymentClaims;
}

export interface StateOptions {
  now?: () => number; // unix seconds
  retentionSeconds?: number; // how long after a job's score deadline (or after a claim completed) its entry is kept, default a week
}

export async function openVerifierState(path: string, o: StateOptions = {}): Promise<VerifierState> {
  const now = o.now ?? (() => Math.floor(Date.now() / 1000));
  const retention = o.retentionSeconds ?? DEFAULT_RETENTION_SECONDS;
  const runs = new Map<string, Run>();
  const done = new Map<string, Done>();
  const pending = new Set<string>(); // in flight in this process only: never written

  let text: string | null = null;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw refuse(path, `cannot be read (${(e as Error).message})`);
  }
  if (text !== null) {
    let parsed: z.infer<typeof FileShape>;
    try {
      const r = FileShape.safeParse(JSON.parse(text));
      if (!r.success) throw new Error(r.error.issues[0] ? `${r.error.issues[0].path.join(".") || "(top level)"}: ${r.error.issues[0].message}` : "not valid state");
      parsed = r.data;
    } catch (e) {
      throw refuse(path, `is corrupt (${(e as Error).message})`);
    }
    for (const [k, v] of Object.entries(parsed.runs)) runs.set(k, v);
    for (const [k, v] of Object.entries(parsed.claims)) done.set(k, v);
  }

  function prune(): void {
    const t = now();
    for (const [k, v] of runs) if (v.scoreDl + retention < t) runs.delete(k);
    for (const [k, v] of done) if (v.at + retention < t) done.delete(k);
  }

  // One write at a time; each writes the whole state as it is when its turn comes, so the last write has everything.
  let queue: Promise<void> = Promise.resolve();
  function save(): Promise<void> {
    const write = queue.then(async () => {
      prune();
      const snapshot = { v: 1, runs: Object.fromEntries(runs), claims: Object.fromEntries(done) };
      await writeAtomic(path, JSON.stringify(snapshot));
    });
    queue = write.catch(() => {});
    return write;
  }

  prune();
  await mkdir(dirname(path), { recursive: true });
  await save(); // a path that cannot be written fails now, not at the first paid request; also writes back the pruning

  return {
    runs: {
      get: (jobId, designer) => runs.get(`${jobId}:${designer}`)?.runs ?? 0,
      async bump(jobId, designer, scoreDl) {
        const k = `${jobId}:${designer}`;
        runs.set(k, { runs: (runs.get(k)?.runs ?? 0) + 1, scoreDl });
        await save(); // when this fails the count stays: refusing a run too many is the safe side
      },
    },
    claims: {
      async claim(ref) {
        const d = done.get(ref);
        if (d) return { quoteHash: d.quoteHash, status: d.status, contentType: d.contentType, body: d.body };
        if (pending.has(ref)) return "pending";
        pending.add(ref);
        return "fresh";
      },
      async release(ref) {
        pending.delete(ref); // a completed claim is not in `pending`: it cannot be released
      },
      async complete(ref, response) {
        pending.delete(ref);
        done.set(ref, { ...response, at: now() }); // kept even if the write fails, so a retry in this process replays instead of running again
        await save();
      },
    },
  };
}

function refuse(path: string, why: string): StateFileError {
  return new StateFileError(`verifier state file ${path} ${why}; refusing to start (resetting it would forget every run count and consumed payment reference). Fix or move the file away deliberately.`);
}

async function writeAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    const f = await open(tmp, "w", 0o600);
    try {
      await f.writeFile(data);
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  // The rename itself is only durable once the directory entry is; some platforms cannot open a directory: skip there.
  // Windows opens a directory fine but refuses to fsync it (EPERM), which would reject every write after the rename.
  if (process.platform === "win32") return;
  let d;
  try {
    d = await open(dirname(path), "r");
  } catch {
    return;
  }
  try {
    await d.sync();
  } finally {
    await d.close();
  }
}
