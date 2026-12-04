// The wait that demo.sh does for the API's /health in chain mode: keep waiting while the indexer makes progress, report
// where it is, give up only after a long stretch with no progress. All against a fake fetch and a fake clock.
import { describe, expect, test } from "vitest";
import { parseHealth, stallSeconds, waitForIndexer } from "../src/wait-health.ts";

const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const lag = (indexedBlock: number, head: number | null) => ({ ok: false, mode: "chain", indexedBlock, head, lagging: "behind" });

// A clock that only moves when the code sleeps.
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), at: () => t };
}

describe("parseHealth", () => {
  test("reads the indexed block and the head from the chain-mode body, whatever the status", () => {
    expect(parseHealth(503, JSON.stringify(lag(5, 100)))).toMatchObject({ status: 503, indexedBlock: 5, head: 100, lagging: "behind" });
    expect(parseHealth(200, JSON.stringify({ ok: true, mode: "chain", indexedBlock: 100, head: 100, lagging: null }))).toMatchObject({ status: 200, indexedBlock: 100 });
  });

  test("a body that is not JSON, or has no block numbers, is a sample without progress data", () => {
    expect(parseHealth(503, "<html>bad gateway</html>")).toEqual({ status: 503 });
    expect(parseHealth(200, JSON.stringify({ ok: true }))).toEqual({ status: 200 });
    expect(parseHealth(503, JSON.stringify({ indexedBlock: "x", head: null }))).toEqual({ status: 503, head: null });
  });
});

describe("stallSeconds", () => {
  test("a positive integer from the environment, else the default", () => {
    expect(stallSeconds({}, 300)).toBe(300);
    expect(stallSeconds({ PCBX_WAIT_STALL_SECONDS: "45" }, 300)).toBe(45);
    expect(stallSeconds({ PCBX_WAIT_STALL_SECONDS: "0" }, 300)).toBe(300);
    expect(stallSeconds({ PCBX_WAIT_STALL_SECONDS: "soon" }, 300)).toBe(300);
  });
});

describe("waitForIndexer", () => {
  test("returns at the first 200", async () => {
    const c = clock();
    const r = await waitForIndexer({ url: "http://x/health", fetch: json(200, { ok: true, indexedBlock: 9, head: 9, lagging: null }), stallMs: 60_000, pollMs: 1000, now: c.now, sleep: c.sleep, log: () => {} });
    expect(r).toEqual({ ok: true });
  });

  test("keeps waiting far past the old two minutes while the indexed block moves, and says where it is", async () => {
    const c = clock();
    const lines: string[] = [];
    let indexed = 1000;
    // 1 block per second of the fake clock for 20 minutes, then caught up
    const fetchFn = async () => {
      indexed = 1000 + Math.floor(c.at() / 1000);
      return indexed >= 2200 ? new Response(JSON.stringify({ ok: true, indexedBlock: indexed, head: 2300, lagging: null }), { status: 200 }) : new Response(JSON.stringify(lag(indexed, 2300)), { status: 503 });
    };
    const r = await waitForIndexer({ url: "http://x/health", fetch: fetchFn, stallMs: 60_000, pollMs: 1000, reportMs: 30_000, now: c.now, sleep: c.sleep, log: (l) => lines.push(l) });
    expect(r).toEqual({ ok: true });
    expect(c.at()).toBeGreaterThan(1_000_000); // well over the old 120 s
    expect(lines.length).toBeGreaterThan(10);
    expect(lines[0]).toMatch(/indexing: \d+\/2300 \(\d+ blocks behind\)/);
    expect(lines.join("\n")).not.toMatch(/http/); // the URL (an RPC one could carry a key) is not echoed
  });

  test("gives up only after the stall timeout with no progress, naming the reason", async () => {
    const c = clock();
    const r = await waitForIndexer({ url: "http://x/health", fetch: json(503, lag(500, 9000)), stallMs: 90_000, pollMs: 1000, now: c.now, sleep: c.sleep, log: () => {} });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/no progress for 90 s/);
    expect(r.reason).toMatch(/500\/9000/);
    expect(c.at()).toBeGreaterThanOrEqual(90_000);
    expect(c.at()).toBeLessThan(95_000);
  });

  test("progress resets the stall timer, a standstill after it counts again", async () => {
    const c = clock();
    // moves for 100 s, then freezes
    const fetchFn = async () => new Response(JSON.stringify(lag(Math.min(100, Math.floor(c.at() / 1000)), 5000)), { status: 503 });
    const r = await waitForIndexer({ url: "http://x/health", fetch: fetchFn, stallMs: 50_000, pollMs: 1000, now: c.now, sleep: c.sleep, log: () => {} });
    expect(r.ok).toBe(false);
    expect(c.at()).toBeGreaterThanOrEqual(150_000);
    expect(c.at()).toBeLessThan(155_000);
  });

  test("an API that does not answer at all counts as no progress; a dead process ends the wait at once", async () => {
    const c = clock();
    const down = async () => {
      throw new Error("ECONNREFUSED");
    };
    expect((await waitForIndexer({ url: "http://x/health", fetch: down, stallMs: 20_000, pollMs: 1000, now: c.now, sleep: c.sleep, log: () => {} })).reason).toMatch(/no progress for 20 s/);
    const c2 = clock();
    const r = await waitForIndexer({ url: "http://x/health", fetch: down, stallMs: 600_000, pollMs: 1000, now: c2.now, sleep: c2.sleep, log: () => {}, alive: () => false });
    expect(r).toEqual({ ok: false, reason: "the API process is gone (see its log)" });
    expect(c2.at()).toBe(0);
  });

  test("a 503 that carries no block numbers (the node does not answer) is waited out like any other standstill", async () => {
    const c = clock();
    const r = await waitForIndexer({ url: "http://x/health", fetch: json(503, { ok: false, lagging: "the node did not answer (RPC_ERROR)", head: null, indexedBlock: 7 }), stallMs: 10_000, pollMs: 1000, now: c.now, sleep: c.sleep, log: () => {} });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/the node did not answer/);
  });
});
