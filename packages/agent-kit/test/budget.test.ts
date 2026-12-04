import { describe, expect, test, vi } from "vitest";
import { BudgetGuard, BudgetError, DEFAULT_POLICY, jobFingerprint, paidKey, type Policy } from "../src/budget.ts";
import { emptyState } from "../src/state.ts";

const POLICY: Policy = { maxPerBoard: 200_000_000, maxPerDay: 1_000_000_000, maxBounty: 500_000_000, askHumanAbove: 200_000_000 };
const T = Date.UTC(2026, 11, 1, 12, 0, 0) / 1000;
const guard = (over: Partial<Policy> = {}, now: () => number = () => T) => new BudgetGuard({ ...POLICY, ...over }, emptyState(), { now });

describe("BudgetGuard.check", () => {
  test("the defaults are the HLD 6.1 / plan numbers", () => {
    expect(DEFAULT_POLICY).toEqual(POLICY);
  });

  test("per board: an amount over maxPerBoard is refused, exactly maxPerBoard is fine", () => {
    const g = guard();
    expect(g.check(200_000_000, 1)).toEqual({ ok: true });
    expect(g.check(200_000_001, 1)).toEqual({ ok: false, reason: "PER_BOARD" });
  });

  test("askHumanAbove below maxPerBoard is the effective per-payment limit", () => {
    const g = guard({ askHumanAbove: 50_000_000 });
    expect(g.check(50_000_000, 1).ok).toBe(true);
    expect(g.check(50_000_001, 1)).toEqual({ ok: false, reason: "PER_BOARD" });
  });

  test("per day: what was spent today counts, exactly maxPerDay is fine", () => {
    const g = guard();
    g.record(200_000_000, 1);
    g.record(200_000_000, 2);
    g.record(200_000_000, 3);
    g.record(200_000_000, 4);
    expect(g.check(200_000_000, 5)).toEqual({ ok: true }); // 800M + 200M = the cap
    g.record(100_000_000, 5);
    expect(g.check(200_000_000, 6)).toEqual({ ok: false, reason: "PER_DAY" }); // 900M + 200M
    expect(g.check(100_000_000, 6)).toEqual({ ok: true });
  });

  test("bounty: over maxBounty is refused; a bounty above maxPerBoard is allowed; it counts against the day", () => {
    const g = guard();
    expect(g.check(500_000_000, 0, "bounty")).toEqual({ ok: true });
    expect(g.check(500_000_001, 0, "bounty")).toEqual({ ok: false, reason: "BOUNTY" });
    g.record(500_000_000, 1, "bounty");
    g.record(400_000_000, 2, "bounty");
    expect(g.check(200_000_000, 0, "bounty")).toEqual({ ok: false, reason: "PER_DAY" });
  });

  test("ALREADY_PAID after record (Review Focus 4), per job and per kind", () => {
    const g = guard();
    expect(g.check(1, 7)).toEqual({ ok: true });
    g.record(1, 7);
    expect(g.check(1, 7)).toEqual({ ok: false, reason: "ALREADY_PAID" });
    expect(g.check(1, 8)).toEqual({ ok: true }); // another job
    expect(g.check(1, 7, "verify")).toEqual({ ok: true }); // the verifier fee for job 7 is a different purchase
    g.record(1, 7, "verify");
    expect(g.check(1, 7, "verify")).toEqual({ ok: false, reason: "ALREADY_PAID" });
  });

  test("ALREADY_PAID wins over the other reasons, so the human is told the real problem", () => {
    const g = guard();
    g.record(10, 3);
    expect(g.check(900_000_000, 3).reason).toBe("ALREADY_PAID");
  });

  test("the paid set survives a restart: a guard built from the saved state still refuses", () => {
    const first = guard();
    first.record(5, 9, "print", "L-1");
    const restarted = new BudgetGuard(POLICY, structuredClone(first.state), { now: () => T });
    expect(restarted.check(5, 9)).toEqual({ ok: false, reason: "ALREADY_PAID" });
    expect(restarted.state.paidJobs["print:9"]).toMatchObject({ amount: 5, ref: "L-1" });
  });

  test("nonsense amounts are rejected, not treated as free", () => {
    const g = guard();
    for (const bad of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(() => g.check(bad, 1), String(bad)).toThrow(RangeError);
  });
});

describe("the day rolls over at UTC midnight", () => {
  test("spending stops at the cap, then resumes at 00:00:00 UTC; each day keeps its own total", () => {
    let now = Date.UTC(2026, 11, 1, 23, 59, 59) / 1000;
    const g = guard({}, () => now);
    g.record(900_000_000, 1, "bounty");
    expect(g.check(200_000_000, 2)).toEqual({ ok: false, reason: "PER_DAY" });
    expect(g.status().day).toBe("2026-12-01");
    now = Date.UTC(2026, 11, 2, 0, 0, 0) / 1000;
    expect(g.status()).toMatchObject({ day: "2026-12-02", spentToday: 0, remainingToday: 1_000_000_000 });
    expect(g.check(200_000_000, 2)).toEqual({ ok: true });
    g.record(200_000_000, 2);
    expect(g.state.spentByDay).toEqual({ "2026-12-01": 900_000_000, "2026-12-02": 200_000_000 });
  });

  test("a timezone-offset 'today' is not used: the key is the UTC date", () => {
    const g = guard({}, () => Date.UTC(2026, 0, 31, 23, 30) / 1000);
    g.record(1, 1);
    expect(Object.keys(g.state.spentByDay)).toEqual(["2026-01-31"]);
  });
});

describe("authorize, record and persistence", () => {
  test("authorize throws a BudgetError that tells the agent to ask the human", () => {
    const g = guard();
    let err: unknown;
    try {
      g.authorize(300_000_000, 1, "print");
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(BudgetError);
    expect((err as BudgetError).reason).toBe("PER_BOARD");
    expect((err as BudgetError).message).toMatch(/ask the human/);
    expect(() => guard().authorize(1, 1, "print")).not.toThrow();
  });

  test("every reason's message says to ask the human", () => {
    const g = guard();
    g.record(1, 1);
    for (const f of [() => g.authorize(1, 1, "print"), () => g.authorize(900_000_000, 2, "print"), () => g.authorize(600_000_000, 0, "bounty")]) {
      expect(f).toThrow(/ask the human/);
    }
    const day = guard({ maxPerDay: 10 });
    expect(() => day.authorize(11, 1, "print")).toThrow(/ask the human/);
  });

  test("record saves through the persist callback", () => {
    const persist = vi.fn();
    const g = new BudgetGuard(POLICY, emptyState(), { now: () => T, persist });
    g.record(7, 1, "print", "L-9");
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist.mock.calls[0]![0].paidJobs["print:1"]).toEqual({ amount: 7, ref: "L-9", ts: T, status: "paid" });
  });

  test("a guard built on an unreadable state file refuses everything with the original error", () => {
    const fault = new Error("state file is corrupt");
    const g = BudgetGuard.broken(POLICY, fault);
    expect(() => g.check(1, 1)).toThrow(fault);
    expect(() => g.authorize(1, 1)).toThrow(fault);
    expect(() => g.record(1, 1)).toThrow(fault);
    expect(() => g.save()).toThrow(fault);
    expect(() => g.status()).toThrow(fault);
    expect(g.fault).toBe(fault);
  });
});

describe("reservations (a payment is claimed in the same tick as its check)", () => {
  test("reserve counts at once: the same job cannot be reserved twice, a different job can", () => {
    const g = guard();
    expect(g.reserve(5, 1)).toBe("print:1");
    expect(() => g.reserve(5, 1)).toThrow(/ask the human/);
    expect(g.check(5, 1)).toEqual({ ok: false, reason: "ALREADY_PAID" });
    expect(() => g.reserve(5, 2)).not.toThrow();
  });

  test("a reservation counts against the day immediately, before anything is confirmed", () => {
    const g = guard({ maxPerDay: 150_000_000 });
    g.reserve(100_000_000, 1);
    expect(g.spentToday()).toBe(100_000_000);
    expect(g.check(100_000_000, 2)).toEqual({ ok: false, reason: "PER_DAY" });
    expect(() => g.reserve(100_000_000, 2)).toThrow(/ask the human/);
  });

  test("reserve still enforces the per-board and bounty limits and reserves nothing when it refuses", () => {
    const g = guard();
    expect(() => g.reserve(300_000_000, 1)).toThrow(/ask the human/);
    expect(() => g.reserve(600_000_000, 0, "bounty", "bounty:pending-x")).toThrow(/ask the human/);
    expect(g.state.paidJobs).toEqual({});
    expect(g.spentToday()).toBe(0);
  });

  test("the reservation is persisted BEFORE reserve returns (so before any money can move)", () => {
    const seen: string[] = [];
    const g = new BudgetGuard(POLICY, emptyState(), { now: () => T, persist: (s) => seen.push(JSON.stringify(s.paidJobs)) });
    g.reserve(7, 3, "verify");
    expect(seen).toHaveLength(1);
    expect(JSON.parse(seen[0]!)["verify:3"]).toMatchObject({ amount: 7, ref: null, status: "reserved" });
  });

  test("if the reservation cannot be saved, nothing is reserved and the caller must not pay", () => {
    const g = new BudgetGuard(POLICY, emptyState(), { now: () => T, persist: () => { throw new Error("disk full"); } });
    expect(() => g.reserve(7, 3)).toThrow(/disk full/);
    expect(g.state.paidJobs).toEqual({});
    expect(g.spentToday()).toBe(0);
  });

  test("release gives the money back to the day (on the day it was reserved) and frees the job", () => {
    let now = Date.UTC(2026, 11, 1, 23, 59, 59) / 1000;
    const g = guard({}, () => now);
    const key = g.reserve(50, 1);
    now += 5; // the next UTC day
    g.release(key);
    expect(g.state.paidJobs).toEqual({});
    expect(g.state.spentByDay["2026-12-01"] ?? 0).toBe(0);
    expect(g.check(50, 1)).toEqual({ ok: true });
  });

  test("a reserved entry that was never confirmed is read as 'maybe paid: ask the human', never as free", () => {
    const g = guard();
    g.reserve(5, 1);
    const restarted = new BudgetGuard(POLICY, structuredClone(g.state), { now: () => T });
    expect(restarted.entry("print", 1)).toMatchObject({ status: "reserved", ref: null });
    expect(() => restarted.authorize(5, 1, "print")).toThrow(/MAY have been paid.*ask the human/s);
  });

  test("update and rekey change an entry and save", () => {
    const persist = vi.fn();
    const g = new BudgetGuard(POLICY, emptyState(), { now: () => T, persist });
    const key = g.reserve(5, 0, "bounty", "bounty:pending-1");
    g.rekey(key, "bounty:9", { status: "paid", ref: "E-4" });
    expect(g.state.paidJobs).toEqual({ "bounty:9": { amount: 5, ref: "E-4", ts: T, status: "paid" } });
    g.update("bounty:9", { note: "x" });
    expect(g.state.paidJobs["bounty:9"]!.note).toBe("x");
    expect(persist).toHaveBeenCalledTimes(3);
  });

  test("status lists payments that need the human", () => {
    const g = guard();
    g.reserve(1, 1);
    g.reserve(1, 2);
    g.update("print:2", { status: "pending-delivery", ref: "L-1" });
    g.record(1, 3);
    expect(g.status().unresolved.sort()).toEqual(["print:1", "print:2"]);
  });
});

describe("job instances (a record applies to one job, not to a job number)", () => {
  const FP_A = `0x${"aa".repeat(32)}` as const;
  const FP_B = `0x${"bb".repeat(32)}` as const;
  const job = { client: "0x00000000000000000000000000000000000000c1", draftHash: `0x${"01".repeat(32)}`, rulesHash: `0x${"02".repeat(32)}`, bounty: 5, commitDl: 100, revealDl: 200, scoreDl: 300 } as const;

  test("the fingerprint is stable, case-insensitive for addresses and hashes, and changes with any creation-time field", () => {
    const base = jobFingerprint(job);
    expect(base).toMatch(/^0x[0-9a-f]{64}$/);
    expect(jobFingerprint({ ...job, client: job.client.replace("c1", "C1") as `0x${string}`, draftHash: job.draftHash.toUpperCase().replace("0X", "0x") as `0x${string}` })).toBe(base);
    for (const change of [{ client: "0x00000000000000000000000000000000000000c2" }, { draftHash: `0x${"09".repeat(32)}` }, { rulesHash: `0x${"09".repeat(32)}` }, { bounty: 6 }, { commitDl: 101 }, { revealDl: 201 }, { scoreDl: 301 }]) {
      expect(jobFingerprint({ ...job, ...change } as typeof job), JSON.stringify(change)).not.toBe(base);
    }
  });

  test("a payment for job 1 with fingerprint A does not block job 1 with fingerprint B, and both records coexist", () => {
    const g = guard();
    g.record(5, 1, "print", "L-1", FP_A);
    expect(g.check(5, 1, "print", FP_A)).toEqual({ ok: false, reason: "ALREADY_PAID" });
    expect(g.check(5, 1, "print", FP_B)).toEqual({ ok: true });
    g.reserve(5, 1, "print", undefined, FP_B);
    expect(Object.keys(g.state.paidJobs).sort()).toEqual([paidKey("print", 1, FP_A), paidKey("print", 1, FP_B)].sort());
    expect(g.state.paidJobs[paidKey("print", 1, FP_A)]).toMatchObject({ ref: "L-1", fp: FP_A, status: "paid" });
    expect(g.entry("print", 1, FP_B)).toMatchObject({ status: "reserved", fp: FP_B });
    expect(g.check(5, 1, "print", FP_B)).toEqual({ ok: false, reason: "ALREADY_PAID" });
  });

  test("the other instance's record still counts toward the day", () => {
    const g = guard({ maxPerDay: 150 });
    g.record(100, 1, "print", "L-1", FP_A);
    expect(g.spentToday()).toBe(100);
    expect(g.check(100, 1, "print", FP_B)).toEqual({ ok: false, reason: "PER_DAY" });
  });

  test("a legacy record (no fingerprint) cannot be told apart, so it blocks that job number, with a message that says so", () => {
    const g = guard();
    g.record(5, 1, "print", "L-old"); // no fingerprint: what an older kit wrote
    expect(g.check(5, 1, "print", FP_B)).toEqual({ ok: false, reason: "ALREADY_PAID" });
    expect(() => g.authorize(5, 1, "print", FP_B)).toThrow(/legacy.*ask the human/is);
    expect(g.check(5, 2, "print", FP_B)).toEqual({ ok: true }); // another job number is unaffected
    expect(() => g.reserve(5, 1, "print", undefined, FP_B)).toThrow(/ask the human/);
    expect(g.lookup("print", 1, FP_B)).toMatchObject({ legacy: true, key: "print:1" });
  });

  test("a fingerprinted match wins over a legacy record for the same number", () => {
    const g = guard();
    g.record(5, 1, "print", "L-old");
    g.record(5, 1, "print", "L-new", FP_B);
    expect(g.lookup("print", 1, FP_B)).toMatchObject({ legacy: false, key: paidKey("print", 1, FP_B) });
  });

  test("status lists legacy records (no fingerprint) separately from unresolved ones", () => {
    const g = guard();
    g.record(5, 1, "print", "L-old");
    g.record(5, 2, "print", "L-new", FP_A);
    g.reserve(5, 3, "print", undefined, FP_A);
    const st = g.status();
    expect(st.legacy).toEqual(["print:1"]);
    expect(st.unresolved).toEqual([paidKey("print", 3, FP_A)]);
  });

  test("a bounty is renamed to its fingerprinted key when the job exists; an older bounty:<id> record is never overwritten", () => {
    const g = guard();
    g.record(7, 1, "bounty", "E-old"); // an older kit's bounty for some earlier job 1
    const pending = g.reserve(9, 0, "bounty", "bounty:pending-1");
    g.rekey(pending, paidKey("bounty", 1, FP_B), { status: "paid", ref: "E-9", fp: FP_B });
    expect(g.state.paidJobs["bounty:1"]).toMatchObject({ amount: 7, ref: "E-old" });
    expect(g.state.paidJobs[paidKey("bounty", 1, FP_B)]).toMatchObject({ amount: 9, ref: "E-9", fp: FP_B });
  });
});
