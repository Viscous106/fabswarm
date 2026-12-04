// The GET /jobs cache of chain mode (ChainBoardView): a short TTL, invalidated by the indexer, never caching a failure and
// never letting a load that started before an invalidation repopulate the cache. Pure unit tests with a stub board; the
// counting-RPC test against a real chain is in chain.test.ts.
import type { EvmJobBoard } from "@fabswarm/adapter-evm";
import type { JobView } from "@fabswarm/core";
import { describe, expect, test } from "vitest";
import { ChainBoardView, DEFAULT_JOBS_CACHE_MS } from "../src/chain/mode.ts";

const job = (jobId: number): JobView => ({ jobId }) as JobView;

function stub() {
  const pending: { resolve: (j: JobView[]) => void; reject: (e: unknown) => void }[] = [];
  let calls = 0;
  const evm = {
    listJobs: () => {
      calls++;
      return new Promise<JobView[]>((resolve, reject) => pending.push({ resolve, reject }));
    },
  } as unknown as EvmJobBoard;
  return { evm, calls: () => calls, pending };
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
