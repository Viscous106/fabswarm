// Which x402 payments a seller has seen, keyed on the Hedera transaction id parsed from the signed transaction (never
// on the client's JSON, which can be re-encoded at will).
//
//   fresh     never seen: claim() locks it (busy) for this request
//   busy      locked by a request in THIS process (locks are never persisted): 409 PAYMENT_PENDING
//   running   (durable) the handler is about to run / running. Written BEFORE the handler, so a crash can never let
//             the handler run twice: after a restart an unlocked running entry reads as failed ("interrupted")
//   settling  (durable) the handler succeeded, its response is kept, settlement is not confirmed. A retry never runs the
//             handler again: it only retries settlement. claim() locks it. (settle-first sellers write it BEFORE settling,
//             with status 0: the handler has not run yet, so a retry confirms the settlement and then runs the handler.)
//   paid      (durable) settle-first only: settlement is confirmed, the handler has not succeeded yet. A retry of the same
//             payload runs the handler again and never settles again. claim() locks it.
//   done      (durable) settled: the stored response and receipt are replayed for the same payload
//   failed    (durable) settlement definitely failed (or was interrupted): the payload is burned
//
// release() drops the lock only. abandon() durably forgets a running entry (the handler failed: the payment stays
// usable). Every durable change is committed to memory only after it was persisted, so memory and disk agree.
//
// ONE store per payTo, in ONE process: locks are in-process and the file store's last writer wins. Two processes, or
// two routes with separate stores taking payments to the same account, could each accept the same payload.
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export interface X402Record {
  issued: Record<string, unknown>; // the payment requirements this payload was matched against when it was accepted
  txHash: string; // sha256 of the exact signed transaction bytes: replays need the same bytes, not just the same id
  expiresAt: number; // ms: validStart + transactionValidDuration of the signed transaction
  status: number; // the handler's response (0 while running)
  contentType: string;
  body: string;
  receipt?: string; // PAYMENT-RESPONSE, once settled
  reason?: string; // why settlement failed
  at: number; // ms, when this state was written
}

export type X402Claim =
  | { state: "fresh" }
  | { state: "busy" }
  | { state: "settling"; record: X402Record }
  | { state: "paid"; record: X402Record }
  | { state: "done"; record: X402Record }
  | { state: "failed"; record: X402Record };

export interface X402Claims {
  claim(txId: string): Promise<X402Claim>;
  release(txId: string): Promise<void>;
  start(txId: string, record: X402Record): Promise<void>;
  abandon(txId: string): Promise<void>;
  settling(txId: string, record: X402Record): Promise<void>;
  paid(txId: string, record: X402Record): Promise<void>;
  complete(txId: string, record: X402Record): Promise<void>;
  fail(txId: string, record: X402Record): Promise<void>;
}

type State = "running" | "settling" | "paid" | "done" | "failed";
type Saved = { state: State; record: X402Record };
type Snapshot = Map<string, Saved>;

export interface ClaimsOptions {
  now?: () => number; // ms
  // Finished (done/failed) entries are kept this long after they were written; running/settling entries this long
  // after their transaction expired (by then it can no longer reach consensus, and any that did is confirmable on the
  // mirror node for a week, so a pruned settling payment is lost only if nobody retried it in that time). Default 7 days.
  retentionSeconds?: number;
  maxEntries?: number; // hard cap on the table (default 100 000): finished entries go first, then long-expired ones
}

export class MemoryX402Claims implements X402Claims {
  protected entries: Snapshot = new Map();
  private readonly locks = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private readonly now: () => number;
  private readonly retentionMs: number;
  private readonly maxEntries: number;

  constructor(o: ClaimsOptions = {}) {
    this.now = o.now ?? (() => Date.now());
    this.retentionMs = (o.retentionSeconds ?? 7 * 86_400) * 1000;
    this.maxEntries = o.maxEntries ?? 100_000;
  }

  size(): number {
    return this.entries.size;
  }

  // Synchronous up to the first await, so two requests in one process cannot both get "fresh".
  async claim(txId: string): Promise<X402Claim> {
    if (this.locks.has(txId)) return { state: "busy" };
    const e = this.entries.get(txId);
    if (e && this.expired(e, this.now())) return this.lock(txId); // past retention: as good as never seen
    if (e?.state === "done" || e?.state === "failed") return { state: e.state, record: e.record };
    if (e?.state === "running") return { state: "failed", record: { ...e.record, reason: "interrupted" } }; // nobody holds it
    if (!e) return this.lock(txId);
    this.locks.add(txId);
    return e.state === "paid" ? { state: "paid", record: e.record } : { state: "settling", record: e.record };
  }

  private lock(txId: string): X402Claim {
    this.locks.add(txId);
    return { state: "fresh" };
  }

  async release(txId: string): Promise<void> {
    this.locks.delete(txId);
  }

  start(txId: string, record: X402Record): Promise<void> {
    return this.commit((m) => void m.set(txId, { state: "running", record }));
  }

  abandon(txId: string): Promise<void> {
    return this.commit((m) => void (m.get(txId)?.state === "running" && m.delete(txId)));
  }

  settling(txId: string, record: X402Record): Promise<void> {
    return this.commit((m) => void m.set(txId, { state: "settling", record }));
  }

  paid(txId: string, record: X402Record): Promise<void> {
    return this.commit((m) => void m.set(txId, { state: "paid", record }));
  }

  async complete(txId: string, record: X402Record): Promise<void> {
    await this.commit((m) => void m.set(txId, { state: "done", record }));
    this.locks.delete(txId);
  }

  async fail(txId: string, record: X402Record): Promise<void> {
    await this.commit((m) => void m.set(txId, { state: "failed", record }));
    this.locks.delete(txId);
  }

  // One change at a time: apply it to a copy, prune, persist, and only then make it the live table.
  private commit(change: (m: Snapshot) => void): Promise<void> {
    const run = this.queue.then(async () => {
      const next = new Map(this.entries);
      change(next);
      this.prune(next);
      await this.persist(next);
      this.entries = next;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  protected async persist(_next: Snapshot): Promise<void> {}

  private expired(e: Saved, t: number): boolean {
    return e.state === "done" || e.state === "failed" ? e.record.at + this.retentionMs < t : e.record.expiresAt + this.retentionMs < t;
  }

  private prune(m: Snapshot): void {
    const t = this.now();
    for (const [k, e] of m) if (this.expired(e, t)) m.delete(k);
    if (m.size <= this.maxEntries) return;
    const rank = (e: Saved) => (e.state === "done" || e.state === "failed" ? [0, e.record.at] : e.record.expiresAt < t ? [1, e.record.expiresAt] : [2, e.record.expiresAt]);
    const order = [...m].sort((a, b) => {
      const [x, y] = [rank(a[1]), rank(b[1])];
      return x[0]! - y[0]! || x[1]! - y[1]!;
    });
    for (const [k] of order) {
      if (m.size <= this.maxEntries) break;
      if (rank(m.get(k)!)[0] === 2) break; // never drop a payment whose transaction can still settle
      m.delete(k);
    }
  }
}

// Durable: every change is written to `path` atomically (temp file, fsync, rename, fsync of the directory where the
// platform allows it; the temp file is removed when a write fails), one write at a time. Single process only.
class FileX402Claims extends MemoryX402Claims {
  private seq = 0;
  private readonly path: string;

  constructor(path: string, o: ClaimsOptions, saved: Record<string, Saved>) {
    super(o);
    this.path = path;
    for (const [k, v] of Object.entries(saved)) this.entries.set(k, v);
  }

  protected override async persist(next: Snapshot): Promise<void> {
    const tmp = `${this.path}.${process.pid}.${this.seq++}.tmp`;
    try {
      const fh = await open(tmp, "w");
      try {
        await fh.writeFile(JSON.stringify({ v: 2, entries: Object.fromEntries(next) }), "utf8");
        await fh.sync();
      } finally {
        await fh.close();
      }
      await rename(tmp, this.path);
    } catch (e) {
      await unlink(tmp).catch(() => {});
      throw e;
    }
    if (process.platform !== "win32") {
      try {
        const d = await open(dirname(this.path), "r");
        try {
          await d.sync();
        } finally {
          await d.close();
        }
      } catch {
        // some filesystems cannot fsync a directory; the rename itself is already atomic
      }
    }
  }
}

function validRecord(r: unknown): r is X402Record {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  return (
    !!x.issued && typeof x.issued === "object" && typeof x.txHash === "string" && typeof x.expiresAt === "number" && Number.isInteger(x.status) &&
    typeof x.contentType === "string" && typeof x.body === "string" && typeof x.at === "number" &&
    (x.receipt === undefined || typeof x.receipt === "string") && (x.reason === undefined || typeof x.reason === "string")
  );
}

export async function openX402FileClaims(path: string, o: ClaimsOptions = {}): Promise<X402Claims & { size(): number }> {
  let saved: Record<string, Saved> = {};
  let text: string | null = null;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`x402 claim store ${path} cannot be read: ${(e as Error).message}`);
  }
  if (text !== null) {
    try {
      const parsed = JSON.parse(text) as { v?: unknown; entries?: unknown };
      if (parsed.v !== 2 || !parsed.entries || typeof parsed.entries !== "object") throw new Error("not a v2 claim store");
      for (const [k, v] of Object.entries(parsed.entries as Record<string, unknown>)) {
        const e = v as { state?: unknown; record?: unknown };
        if (!["running", "settling", "paid", "done", "failed"].includes(e.state as string) || !validRecord(e.record)) throw new Error(`entry ${k} is malformed`);
      }
      saved = parsed.entries as Record<string, Saved>;
    } catch (e) {
      throw new Error(`x402 claim store ${path} is corrupt (${(e as Error).message}); refusing to start rather than forget payments`);
    }
  }
  await mkdir(dirname(path), { recursive: true });
  return new FileX402Claims(path, o, saved);
}
