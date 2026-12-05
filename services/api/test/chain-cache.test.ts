// The GET /jobs cache of chain mode (ChainBoardView): a short TTL, invalidated by the indexer, never caching a failure and
// never letting a load that started before an invalidation repopulate the cache. Pure unit tests with a stub board; the
// counting-RPC test against a real chain is in chain.test.ts.
import type { EvmJobBoard } from "@fabswarm/adapter-evm";
import type { JobView } from "@fabswarm/core";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ChainBoardView, DEFAULT_JOBS_CACHE_MS } from "../src/chain/mode.ts";

const job = (jobId: number): JobView => ({ jobId }) as JobView;

function stub() {
  const pending: { resolve: (j: JobView[]) => void; reject: (e: unknown) => void }[] = [];
  const getCalls: number[] = [];
  let calls = 0;
  const evm = {
    listJobs: () => {
      calls++;
      return new Promise<JobView[]>((resolve, reject) => pending.push({ resolve, reject }));
    },
    getJob: (jobId: number) => {
      getCalls.push(jobId);
      return Promise.resolve(job(jobId));
    },
  } as unknown as EvmJobBoard;
  return { evm, calls: () => calls, pending, getCalls };
}

describe("ChainBoardView.listJobs cache", () => {
  test("the default TTL is 2 seconds", () => {
    expect(DEFAULT_JOBS_CACHE_MS).toBe(2000);
  });

  test("answers within the TTL come from the cache, one load serves concurrent callers, and the entry expires after the TTL", async () => {
    const s = stub();
    let now = 10_000;
    const view = new ChainBoardView(s.evm, { ttlMs: 2000, clock: () => now });
    const [a, b] = [view.listJobs(), view.listJobs()];
    expect(s.calls()).toBe(1); // in flight: the second caller joins it
    s.pending[0]!.resolve([job(1)]);
    expect(await a).toEqual([job(1)]);
    expect(await b).toEqual([job(1)]);
    now += 1999;
    expect(await view.listJobs()).toEqual([job(1)]);
    expect(s.calls()).toBe(1);
    now += 1; // exactly the TTL old
    const c = view.listJobs();
    expect(s.calls()).toBe(2);
    s.pending[1]!.resolve([job(2)]);
    expect(await c).toEqual([job(2)]);
  });

  test("invalidate() drops the entry, so the next call loads again", async () => {
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 60_000, clock: () => 0 });
    const a = view.listJobs();
    s.pending[0]!.resolve([job(1)]);
    await a;
    view.invalidate();
    const b = view.listJobs();
    expect(s.calls()).toBe(2);
    s.pending[1]!.resolve([job(1), job(2)]);
    expect(await b).toHaveLength(2);
  });

  test("a load that started before an invalidation does not repopulate the cache with its stale answer", async () => {
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 60_000, clock: () => 0 });
    const stale = view.listJobs(); // load 0 is in flight...
    view.invalidate(); // ...the indexer ingests a batch...
    s.pending[0]!.resolve([job(1)]); // ...and the old load finishes
    await stale;
    const fresh = view.listJobs();
    expect(s.calls()).toBe(2); // a new load, not the stale entry
    s.pending[1]!.resolve([job(1), job(2)]);
    expect(await fresh).toHaveLength(2);
  });

  test("a failure is not cached: the next call tries again", async () => {
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 60_000, clock: () => 0 });
    const first = view.listJobs();
    s.pending[0]!.reject(new Error("rpc down"));
    await expect(first).rejects.toMatchObject({ status: 502 });
    const second = view.listJobs();
    expect(s.calls()).toBe(2);
    s.pending[1]!.resolve([job(1)]);
    expect(await second).toEqual([job(1)]);
  });

  test("ttlMs 0 turns the cache off: every call loads", async () => {
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 0, clock: () => 0 });
    for (let i = 0; i < 3; i++) {
      const p = view.listJobs();
      s.pending[i]!.resolve([job(i)]);
      await p;
    }
    expect(s.calls()).toBe(3);
  });
});

// Every contract read from a shared, rate-limited node address costs a rescan of the whole log (16-19 s from the Hetzner box), and the
// website waits 8 s: a job page must come from the list the cache already holds, and that list must be reloaded before it expires.
describe("ChainBoardView.getJob", () => {
  test("is answered from the cached list, with no contract read of its own", async () => {
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 60_000, clock: () => 0 });
    const list = view.listJobs();
    s.pending[0]!.resolve([job(1), job(2)]);
    await list;
    expect(await view.getJob(2)).toEqual(job(2));
    expect(s.getCalls).toEqual([]);
  });

  test("a getJob that arrives first starts (or joins) the one list load, not a scan of its own", async () => {
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 60_000, clock: () => 0 });
    const a = view.getJob(1);
    const b = view.getJob(2);
    expect(s.calls()).toBe(1);
    expect(s.getCalls).toEqual([]);
    s.pending[0]!.resolve([job(1), job(2)]);
    expect(await a).toEqual(job(1));
    expect(await b).toEqual(job(2));
  });

  test("a job the list does not have is read from the contract (it may be newer than the cache)", async () => {
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 60_000, clock: () => 0 });
    const p = view.getJob(5);
    s.pending[0]!.resolve([job(1)]);
    expect(await p).toEqual(job(5));
    expect(s.getCalls).toEqual([5]);
  });

  test("when the list cannot be read, it tries the contract itself", async () => {
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 60_000, clock: () => 0 });
    const p = view.getJob(1);
    s.pending[0]!.reject(new Error("rpc down"));
    expect(await p).toEqual(job(1));
    expect(s.getCalls).toEqual([1]);
  });

  test("ttlMs 0 (cache off) reads the contract directly, as before", async () => {
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 0, clock: () => 0 });
    expect(await view.getJob(3)).toEqual(job(3));
    expect(s.calls()).toBe(0);
    expect(s.getCalls).toEqual([3]);
  });
});

describe("ChainBoardView.keepWarm", () => {
  afterEach(() => vi.useRealTimers());

  test("loads at once, then reloads in the background before the answer expires; no visitor waits for the reload", async () => {
    vi.useFakeTimers();
    const s = stub();
    let now = 0;
    const view = new ChainBoardView(s.evm, { ttlMs: 1000, clock: () => now });
    const stop = view.keepWarm();
    expect(s.calls()).toBe(1);
    s.pending[0]!.resolve([job(1)]);
    await vi.advanceTimersByTimeAsync(0);
    now = 800;
    await vi.advanceTimersByTimeAsync(800); // the timer fires at 80% of the TTL
    expect(s.calls()).toBe(2); // the reload runs in the background
    now = 900;
    expect(await view.listJobs()).toEqual([job(1)]); // the old answer is still served at once...
    expect(s.calls()).toBe(2); // ...without joining the reload or starting another
    s.pending[1]!.resolve([job(1), job(2)]);
    await vi.advanceTimersByTimeAsync(0);
    now = 1100; // the first answer would have expired by now
    expect(await view.listJobs()).toHaveLength(2); // the reloaded one is served
    expect(s.calls()).toBe(2);
    stop();
  });

  test("a reload that an invalidation overtook is dropped, like any stale load", async () => {
    vi.useFakeTimers();
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 1000, clock: () => 0 });
    const stop = view.keepWarm();
    s.pending[0]!.resolve([job(1)]);
    await vi.advanceTimersByTimeAsync(800);
    expect(s.calls()).toBe(2);
    view.invalidate(); // the indexer ingested an event while the reload was in flight
    s.pending[1]!.resolve([job(1)]); // the reload finishes with the older picture
    await vi.advanceTimersByTimeAsync(0);
    const fresh = view.listJobs();
    expect(s.calls()).toBe(3); // a new load, not the stale reload
    s.pending[2]!.resolve([job(1), job(2)]);
    expect(await fresh).toHaveLength(2);
    stop();
  });

  test("a failed reload keeps the old answer and raises nothing", async () => {
    vi.useFakeTimers();
    const s = stub();
    let now = 0;
    const view = new ChainBoardView(s.evm, { ttlMs: 1000, clock: () => now });
    const stop = view.keepWarm();
    s.pending[0]!.resolve([job(1)]);
    await vi.advanceTimersByTimeAsync(800);
    s.pending[1]!.reject(new Error("429"));
    await vi.advanceTimersByTimeAsync(0);
    now = 900;
    expect(await view.listJobs()).toEqual([job(1)]);
    expect(s.calls()).toBe(2);
    stop();
  });

  test("the stop function ends the reloads, and a disabled cache starts none", async () => {
    vi.useFakeTimers();
    const s = stub();
    const view = new ChainBoardView(s.evm, { ttlMs: 1000, clock: () => 0 });
    const stop = view.keepWarm();
    s.pending[0]!.resolve([job(1)]);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.calls()).toBe(1);
    const off = stub();
    new ChainBoardView(off.evm, { ttlMs: 0, clock: () => 0 }).keepWarm()();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(off.calls()).toBe(0);
  });
});
