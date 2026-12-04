// The spending guard (HLD 6.1, 11.6): what the agent may pay without asking the human. Every payment the kit makes
// goes through authorize() first and record() right after the money moves.
//
// check(amount, jobId) -> { ok, reason } where reason is PER_BOARD | PER_DAY | ALREADY_PAID | BOUNTY.
//   print / verify: ALREADY_PAID (this job, this kind, already paid) > PER_BOARD > PER_DAY
//   bounty:         BOUNTY (over maxBounty) > PER_DAY; a bounty is not limited by maxPerBoard (it is the prize, not a print)
// askHumanAbove is a second per-payment threshold: the effective per-payment limit is min(maxPerBoard, askHumanAbove),
// and above it the reason is PER_BOARD. The day is the UTC date, so it rolls over at 00:00:00 UTC.
//
// Job instances: a job NUMBER is not a job. If the API database is reset, ids restart at 1 while this state file still
// holds the records of the old database. Every payment record therefore carries jobFingerprint(job): a hash of the
// fields the board fixes when it creates the job (client, draftHash, rulesHash, bounty and the three deadlines). A
// record applies only to the job whose fingerprint equals its own; a record of another instance with the same number
// neither blocks nor is resumed, but it is never deleted and its amount stays in spentByDay (it is still money that moved).
// Records written by an older kit have no fingerprint ("legacy"): they cannot be told apart from the job they might be
// for, and the safe side is to never risk a double payment, so a legacy record is treated as belonging to ANY job with
// that number: it blocks (never resumes), with a message saying so; the human reviews state.json and removes it if the
// board really was reset. (A job's id is the board's word; if a malicious board lies about a job's fields the kit can
// be made to see a paid job as new. The chain is the root of trust in phase 2; the payee is still checked every time.)
//
// Concurrency: MCP runs tool calls in parallel, and paying awaits the network. So a payment is RESERVED in the same
// synchronous step as its check (reserve(): check + claim the job + count the amount against the day + save), before
// anything is awaited, and the reservation is saved before the money is sent. The reservation is then settled by the
// caller: update() to pending-delivery / paid / lost, or release() when the ledger provably refused (no money moved).
// A reservation that is never settled (the process died mid-payment) means "maybe paid": it blocks, it never frees.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { hashJson, type Hex, type JobView } from "@fabswarm/core";
import { acquireHomeLock } from "./lock.ts";
import { emptyState, loadState, saveState, type KitState, type PaidEntry } from "./state.ts";

export interface Policy {
  maxPerBoard: number; // tinybars per print / per verifier fee
  maxPerDay: number; // tinybars per UTC day, bounties included
  maxBounty: number; // tinybars per posted job
  askHumanAbove: number; // tinybars: a single payment above this needs the human
}

// HLD 6.1 / plan "Seed values": 2 HBAR per board, 10 HBAR per day, 5 HBAR bounty, ask above a board's worth.
export const DEFAULT_POLICY: Policy = { maxPerBoard: 200_000_000, maxPerDay: 1_000_000_000, maxBounty: 500_000_000, askHumanAbove: 200_000_000 };

export type FingerprintFields = Pick<JobView, "client" | "draftHash" | "rulesHash" | "bounty" | "commitDl" | "revealDl" | "scoreDl">;

// Identifies a job INSTANCE: everything the board fixes at creation, normalised to lowercase. Two jobs share a
// fingerprint only if they agree on all of it, deadlines in seconds included.
export function jobFingerprint(j: FingerprintFields): Hex {
  return hashJson({
    client: j.client.toLowerCase(), draftHash: j.draftHash.toLowerCase(), rulesHash: j.rulesHash.toLowerCase(),
    bounty: j.bounty, commitDl: j.commitDl, revealDl: j.revealDl, scoreDl: j.scoreDl,
  });
}

export type SpendKind = "print" | "verify" | "bounty";
export type BudgetReason = "PER_BOARD" | "PER_DAY" | "ALREADY_PAID" | "BOUNTY";

export class BudgetError extends Error {
  readonly reason: BudgetReason;
  constructor(reason: BudgetReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface BudgetOptions {
  now?: () => number; // unix seconds
  persist?: (state: KitState) => void;
  home?: string; // where state.json and layouts/ live; set by openBudget
  fault?: Error; // set by BudgetGuard.broken
}

const hbar = (t: number) => `${t} tinybars (${t / 1e8} HBAR)`;

export class BudgetGuard {
  readonly policy: Policy;
  readonly state: KitState;
  readonly home: string;
  fault: Error | null; // set when this guard must not be used (unreadable state, home locked, superseded)
  private readonly now: () => number;
  private readonly persist: (state: KitState) => void;

  constructor(policy: Policy, state: KitState, opts: BudgetOptions = {}) {
    this.policy = policy;
    this.state = state;
    this.home = opts.home ?? "";
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
    this.persist = opts.persist ?? (() => {});
    this.fault = opts.fault ?? null;
  }

  // A guard for a state file that could not be read: it holds nothing and refuses every use with the original error,
  // so the MCP server can still start and show that error to the user instead of crashing.
  static broken(policy: Policy, fault: Error, opts: BudgetOptions = {}): BudgetGuard {
    return new BudgetGuard(policy, emptyState(), { ...opts, fault });
  }

  // A newer guard now owns this home in this process (a restarted ctx): this one holds a stale copy of the state and
  // must never write it over the newer one's.
  supersede(): void {
    this.fault ??= new Error(
      `This kit context was superseded: a newer one was opened on the same home ${this.home} in this process, and this one holds a stale copy of its state. ` +
        `Use only the newest context (one per process and home).`,
    );
  }

  assertUsable(): void {
    if (this.fault) throw this.fault;
  }

  day(): string {
    return new Date(this.now() * 1000).toISOString().slice(0, 10);
  }

  spentToday(): number {
    return this.state.spentByDay[this.day()] ?? 0;
  }

  // The record that applies to this job: the one with its fingerprint, else a legacy one for that number (see above).
  lookup(kind: SpendKind, jobId: number, fp?: Hex): { key: string; entry: PaidEntry; legacy: boolean } | undefined {
    if (fp) {
      const key = paidKey(kind, jobId, fp);
      const entry = this.state.paidJobs[key];
      if (entry) return { key, entry, legacy: false };
    }
    const key = paidKey(kind, jobId);
    const entry = this.state.paidJobs[key];
    return entry ? { key, entry, legacy: true } : undefined;
  }

  check(amount: number, jobId: number, kind: SpendKind = "print", fp?: Hex): { ok: boolean; reason?: BudgetReason } {
    this.assertUsable();
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new RangeError(`amount must be a positive integer of tinybars, got ${amount}`);
    const p = this.policy;
    if (kind === "bounty") {
      if (amount > p.maxBounty) return { ok: false, reason: "BOUNTY" };
    } else {
      if (this.lookup(kind, jobId, fp)) return { ok: false, reason: "ALREADY_PAID" };
      if (amount > Math.min(p.maxPerBoard, p.askHumanAbove)) return { ok: false, reason: "PER_BOARD" };
    }
    if (this.spentToday() + amount > p.maxPerDay) return { ok: false, reason: "PER_DAY" };
    return { ok: true };
  }

  // check(), but throwing what the agent will read: every refusal ends with "ask the human".
  authorize(amount: number, jobId: number, kind: SpendKind = "print", fp?: Hex): void {
    const r = this.check(amount, jobId, kind, fp);
    if (r.ok) return;
    const p = this.policy;
    const what = kind === "bounty" ? "a bounty" : kind === "verify" ? `the verifier fee for job ${jobId}` : `the print of job ${jobId}`;
    const found = kind === "bounty" ? undefined : this.lookup(kind, jobId, fp);
    const held = found?.entry;
    const already: Record<string, string> = {
      reserved: `${what} is RESERVED but never confirmed: a payment is in progress, or an earlier run stopped part-way and it MAY have been paid (see budget_status; check the ledger)`,
      "pending-delivery": `${what} was paid (reference ${held?.ref}) but not delivered yet; it is retried with the same payment, never paid again`,
      lost: `${what} was paid (reference ${held?.ref}) but the seller refused to deliver${held?.note ? ` (${held.note})` : ""}: that payment is lost until the human resolves it`,
    };
    const why: Record<BudgetReason, string> = {
      PER_BOARD: `${hbar(amount)} is over the per-payment limit (${hbar(Math.min(p.maxPerBoard, p.askHumanAbove))})`,
      PER_DAY: `${hbar(amount)} would take today's spending (${hbar(this.spentToday())}) over the daily limit (${hbar(p.maxPerDay)})`,
      ALREADY_PAID: found?.legacy
        ? `a LEGACY record (written before the kit tracked which job instance a payment belongs to; status ${held?.status}, reference ${held?.ref}) exists for job number ${jobId}. ` +
          `It cannot be told apart from this job, so it is treated as this job's, to rule out a double payment. If the job board was reset since then and this is a different job, ` +
          `the human can review and remove that entry in ${join(this.home || "<PCBX_KIT_HOME>", "state.json")}. ` +
          `That record's own state: ${already[held?.status ?? ""] ?? "paid"}`
        : (already[held?.status ?? ""] ?? `${what} was already paid (see budget_status); paying again would be a double payment`),
      BOUNTY: `${hbar(amount)} is over the bounty limit (${hbar(p.maxBounty)})`,
    };
    throw new BudgetError(r.reason!, `Budget refused ${what}: ${why[r.reason!]}. Do not pay. Stop and ask the human.`);
  }

  entry(kind: SpendKind, jobId: number, fp?: Hex): PaidEntry | undefined {
    return this.lookup(kind, jobId, fp)?.entry;
  }

  // Check and claim in ONE synchronous step (no await between them), and save the claim before returning, so two
  // parallel calls cannot both pass the check and the claim survives a crash. Returns the key to settle.
  reserve(amount: number, jobId: number, kind: SpendKind = "print", keyOverride?: string, fp?: Hex): string {
    this.authorize(amount, jobId, kind, fp);
    const key = keyOverride ?? paidKey(kind, jobId, fp);
    const day = this.day();
    this.state.paidJobs[key] = { amount, ref: null, ts: this.now(), status: "reserved", ...(fp ? { fp } : {}) };
    this.state.spentByDay[day] = (this.state.spentByDay[day] ?? 0) + amount;
    try {
      this.persist(this.state);
    } catch (e) {
      this.undo(key); // not saved, so nothing may be paid on its strength
      throw e;
    }
    return key;
  }

  // The ledger provably refused: no money moved, so the claim and its day's spending are given back.
  release(key: string): void {
    this.assertUsable();
    this.undo(key);
    this.persist(this.state);
  }

  update(key: string, patch: Partial<PaidEntry>): void {
    this.assertUsable();
    const e = this.state.paidJobs[key];
    if (!e) throw new Error(`no payment entry ${key}`);
    this.state.paidJobs[key] = { ...e, ...patch };
    this.persist(this.state);
  }

  // Move an entry to its final key (a bounty is reserved before its job id exists), applying a patch; one save.
  rekey(from: string, to: string, patch: Partial<PaidEntry> = {}): void {
    this.assertUsable();
    const e = this.state.paidJobs[from];
    if (!e) throw new Error(`no payment entry ${from}`);
    delete this.state.paidJobs[from];
    this.state.paidJobs[to] = { ...e, ...patch };
    this.persist(this.state);
  }

  private undo(key: string): void {
    const e = this.state.paidJobs[key];
    if (!e) return;
    delete this.state.paidJobs[key];
    const day = new Date(e.ts * 1000).toISOString().slice(0, 10);
    this.state.spentByDay[day] = Math.max(0, (this.state.spentByDay[day] ?? 0) - e.amount);
  }

  record(amount: number, jobId: number, kind: SpendKind = "print", ref: string | null = null, fp?: Hex): void {
    this.assertUsable();
    this.state.paidJobs[paidKey(kind, jobId, fp)] = { amount, ref, ts: this.now(), status: "paid", ...(fp ? { fp } : {}) };
    const day = this.day();
    this.state.spentByDay[day] = (this.state.spentByDay[day] ?? 0) + amount;
    this.persist(this.state);
  }

  // For callers that mutate state themselves (the designer's salts): write it out now.
  save(): void {
    this.assertUsable();
    this.persist(this.state);
  }

  status() {
    this.assertUsable();
    const spentToday = this.spentToday();
    return {
      policy: this.policy,
      day: this.day(),
      spentToday,
      remainingToday: Math.max(0, this.policy.maxPerDay - spentToday),
      spentByDay: this.state.spentByDay,
      perJob: this.state.paidJobs,
      // payments that need the human: reserved and never confirmed, paid but undelivered, or lost
      unresolved: Object.entries(this.state.paidJobs).filter(([, e]) => e.status !== "paid").map(([k]) => k),
      // records from before payments carried a job fingerprint: each blocks its job number until the human reviews it
      legacy: Object.entries(this.state.paidJobs).filter(([k, e]) => e.fp === undefined && !k.startsWith("bounty:pending-")).map(([k]) => k),
    };
  }
}

// "<kind>:<jobId>@<fingerprint>"; without a fingerprint, the legacy "<kind>:<jobId>".
export const paidKey = (kind: SpendKind, jobId: number, fp?: Hex) => (fp ? `${kind}:${jobId}@${fp.slice(2)}` : `${kind}:${jobId}`);
// Keys of the commit-reveal records ("<jobId>@<fingerprint>"); the bare "<jobId>" is the legacy form.
export const instanceKey = (jobId: number, fp: Hex) => `${jobId}@${fp.slice(2)}`;
// A bounty is reserved before its job exists, under a throwaway key, and renamed once the job id is known.
export const pendingBountyKey = () => `bounty:pending-${randomBytes(4).toString("hex")}`;

// Loads the state from `home` and wires persistence there.
const owners = new Map<string, BudgetGuard>();

export function openBudget(home: string, policy: Policy, now?: () => number): BudgetGuard {
  const persist = (s: KitState) => saveState(home, s);
  const opts: BudgetOptions = { home, persist, ...(now ? { now } : {}) };
  try {
    acquireHomeLock(home); // one process per home, or the state files would overwrite each other
    const guard = new BudgetGuard(policy, loadState(home), opts);
    owners.get(home)?.supersede(); // and one live context per home inside this process, the newest
    owners.set(home, guard);
    return guard;
  } catch (e) {
    return BudgetGuard.broken(policy, e instanceof Error ? e : new Error(String(e)), opts);
  }
}
