// The verifier's state file: run counts per (job, designer) and consumed payment references survive a restart.
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeHeader, encodeHeader, hashJson, HEADERS, type PaymentRequirements } from "@fabswarm/core";
import { requirePayment, type PaidEnv, type StoredResponse } from "@fabswarm/core/server";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openVerifierState, StateFileError } from "../src/state.ts";
import { D1, setup } from "./harness.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fabswarm-state-test-"));
});
afterEach(async () => {
  await chmod(dir, 0o700).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const DAY = 86_400;
const stored = (quoteHash: string, body = '{"ok":true}'): StoredResponse => ({ quoteHash, status: 200, contentType: "application/json", body });
const open = (file: string, now = 10_000, retentionSeconds?: number) => openVerifierState(file, { now: () => now, ...(retentionSeconds !== undefined ? { retentionSeconds } : {}) });

describe("run counts", () => {
  test("start at 0, count per (job, designer), and survive a restart", async () => {
    const file = join(dir, "state.json");
    const a = await open(file);
    expect(a.runs.get(1, D1)).toBe(0);
    await a.runs.bump(1, D1, 20_000);
    await a.runs.bump(1, D1, 20_000);
    await a.runs.bump(2, D1, 20_000);
    expect([a.runs.get(1, D1), a.runs.get(2, D1), a.runs.get(1, "0x00000000000000000000000000000000000000d2")]).toEqual([2, 1, 0]);
    const b = await open(file); // the process restarted
    expect([b.runs.get(1, D1), b.runs.get(2, D1)]).toEqual([2, 1]);
    await b.runs.bump(1, D1, 20_000);
    expect((await open(file)).runs.get(1, D1)).toBe(3);
  });

  test("the count is on disk before bump resolves", async () => {
    const file = join(dir, "state.json");
    const a = await open(file);
    await a.runs.bump(7, D1, 20_000);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ v: 1, runs: { [`7:${D1}`]: { runs: 1, scoreDl: 20_000 } } });
  });

  test("entries for a job whose score window ended more than the retention ago are pruned, newer ones kept", async () => {
    const file = join(dir, "state.json");
    const a = await open(file, 1000, 100);
    await a.runs.bump(1, D1, 500); // ended 500 s ago
    await a.runs.bump(2, D1, 900); // ended 100 s ago: exactly the retention, kept
    await a.runs.bump(3, D1, 5000); // still open
    const b = await open(file, 1001, 100); // 1 s later: job 2 is now beyond the retention
    expect([b.runs.get(1, D1), b.runs.get(2, D1), b.runs.get(3, D1)]).toEqual([0, 0, 1]);
    expect(Object.keys(JSON.parse(await readFile(file, "utf8")).runs)).toEqual([`3:${D1}`]); // written back, not just ignored
  });

  test("pruning also happens while running, on the next write", async () => {
    let now = 1000;
    const file = join(dir, "state.json");
    const a = await openVerifierState(file, { now: () => now, retentionSeconds: 100 });
    await a.runs.bump(1, D1, 1050);
    now = 1200;
    await a.runs.bump(2, D1, 1300);
    expect([a.runs.get(1, D1), a.runs.get(2, D1)]).toEqual([0, 1]);
  });

  test("the default retention is a week", async () => {
    const file = join(dir, "state.json");
    const a = await open(file, 1_000_000);
    await a.runs.bump(1, D1, 1_000_000 - 7 * DAY); // ended exactly a week ago
    await a.runs.bump(2, D1, 1_000_000 - 7 * DAY - 1);
    const b = await open(file, 1_000_000);
    expect([b.runs.get(1, D1), b.runs.get(2, D1)]).toEqual([1, 0]);
  });
});

describe("the state file", () => {
  test("is created at open (a bad path fails at start, not at the first fee) with the parent directories", async () => {
    const file = join(dir, "deep", "er", "state.json");
    await open(file);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ v: 1, runs: {}, claims: {} });
  });

  test("a file that is not valid state refuses to start and is left untouched, never reset", async () => {
    const cases: [string, string][] = [
      ["garbage", "not json {"],
      ["empty", ""],
      ["wrong type", "[]"],
      ["unknown version", JSON.stringify({ v: 2, runs: {}, claims: {} })],
      ["missing claims", JSON.stringify({ v: 1, runs: {} })],
      ["bad run entry", JSON.stringify({ v: 1, runs: { "1:0xabc": { runs: "three", scoreDl: 1 } }, claims: {} })],
      ["bad claim entry", JSON.stringify({ v: 1, runs: {}, claims: { r: { quoteHash: "h" } } })],
      ["zero count", JSON.stringify({ v: 1, runs: { "1:0xabc": { runs: 0, scoreDl: 1 } }, claims: {} })],
    ];
    for (const [name, text] of cases) {
      const file = join(dir, `${name.replaceAll(" ", "-")}.json`);
      await writeFile(file, text);
      const err = await open(file).then(() => null, (e: unknown) => e);
      expect(err, name).toBeInstanceOf(StateFileError);
      expect((err as Error).message, name).toContain(file);
      expect((err as Error).message, name).toMatch(/refusing to start/);
      expect(await readFile(file, "utf8"), name).toBe(text);
    }
  });

  test("an unreadable path (a directory) is an error too, not an empty state", async () => {
    await expect(open(dir)).rejects.toBeInstanceOf(StateFileError);
  });

  test("writes leave no temporary files behind", async () => {
    const file = join(dir, "state.json");
    const a = await open(file);
    for (let i = 1; i <= 5; i++) await a.runs.bump(i, D1, 20_000);
    expect(await readdir(dir)).toEqual(["state.json"]);
  });

  // The failure is made by chmod 0o500 on the directory; Windows ignores directory permission bits (chmod only toggles read-only on files), so the write would succeed there.
  test.skipIf(process.platform === "win32")("a failed write rejects, leaves the previous file intact and no temporary file", async () => {
    const file = join(dir, "state.json");
    const a = await open(file);
    await a.runs.bump(1, D1, 20_000);
    const before = await readFile(file, "utf8");
    await chmod(dir, 0o500); // cannot create the temporary file
    await expect(a.runs.bump(2, D1, 20_000)).rejects.toThrow();
    await chmod(dir, 0o700);
    expect(await readFile(file, "utf8")).toBe(before);
    expect(await readdir(dir)).toEqual(["state.json"]);
    await a.runs.bump(3, D1, 20_000); // and it recovers; the count it could not write is on disk now too
    expect((await open(file)).runs.get(2, D1)).toBe(1);
  });

  test("every write is fsynced: the data file and its directory, before the rename is relied on", async () => {
    const file = join(dir, "state.json");
    const a = await open(file);
    const { open: fopen } = await import("node:fs/promises");
    const probe = await fopen(file);
    const proto = Object.getPrototypeOf(probe) as { sync: () => Promise<void> };
    await probe.close();
    const sync = vi.spyOn(proto, "sync");
    try {
      await a.runs.bump(1, D1, 20_000);
      expect(sync).toHaveBeenCalledTimes(process.platform === "win32" ? 1 : 2); // the data file, and the directory on POSIX (Windows cannot fsync a directory)
    } finally {
      sync.mockRestore();
    }
  });

  test("simultaneous updates all land (writes are serialised, the last write has everything)", async () => {
    const file = join(dir, "state.json");
    const a = await open(file);
    await Promise.all(Array.from({ length: 20 }, (_, i) => a.runs.bump(i + 1, D1, 20_000)));
    const b = await open(file);
    expect(Array.from({ length: 20 }, (_, i) => b.runs.get(i + 1, D1))).toEqual(Array(20).fill(1));
  });
});

describe("claims", () => {
  test("claim / complete / replay, with MemoryClaims' semantics", async () => {
    const a = await open(join(dir, "state.json"));
    expect(await a.claims.claim("ref")).toBe("fresh");
    expect(await a.claims.claim("ref")).toBe("pending");
    await a.claims.complete("ref", stored("q"));
    expect(await a.claims.claim("ref")).toEqual(stored("q"));
    await a.claims.release("ref"); // a completed claim cannot be released
    expect(await a.claims.claim("ref")).toEqual(stored("q"));
    expect(await a.claims.claim("other")).toBe("fresh");
    await a.claims.release("other");
    expect(await a.claims.claim("other")).toBe("fresh");
  });

  test("of two simultaneous claims on one reference exactly one is fresh", async () => {
    const a = await open(join(dir, "state.json"));
    const r = await Promise.all([a.claims.claim("ref"), a.claims.claim("ref")]);
    expect(r.filter((x) => x === "fresh")).toHaveLength(1);
    expect(r.filter((x) => x === "pending")).toHaveLength(1);
  });

  test("a completed claim survives a restart, and is on disk before complete resolves", async () => {
    const file = join(dir, "state.json");
    const a = await open(file);
    expect(await a.claims.claim("ref")).toBe("fresh");
    await a.claims.complete("ref", stored("q"));
    expect(JSON.parse(await readFile(file, "utf8")).claims.ref).toMatchObject(stored("q"));
    const b = await open(file);
    expect(await b.claims.claim("ref")).toEqual(stored("q"));
  });

  test("a claim still pending when the process died is released: the reference is fresh again after the restart", async () => {
    const file = join(dir, "state.json");
    const a = await open(file);
    expect(await a.claims.claim("ref")).toBe("fresh");
    await a.runs.bump(1, D1, 20_000); // any later write must not persist a pending claim either
    const b = await open(file);
    expect(await b.claims.claim("ref")).toBe("fresh");
  });

  test("a completed claim older than the retention is pruned at open; a recent one is kept", async () => {
    const file = join(dir, "state.json");
    let now = 1000;
    const a = await openVerifierState(file, { now: () => now, retentionSeconds: 100 });
    await a.claims.claim("old");
    await a.claims.complete("old", stored("q"));
    now = 1100;
    await a.claims.claim("new");
    await a.claims.complete("new", stored("q")); // completed at 1100; "old" is exactly 100 s old: kept
    now = 1101;
    const b = await openVerifierState(file, { now: () => now, retentionSeconds: 100 });
    expect(await b.claims.claim("old")).toBe("fresh");
    expect(await b.claims.claim("new")).toEqual(stored("q"));
    expect(Object.keys(JSON.parse(await readFile(file, "utf8")).claims)).toEqual(["new"]);
  });

  test.skipIf(process.platform === "win32")("when the write fails complete rejects but this process still replays the response (the retry is not run twice)", async () => {
    const file = join(dir, "state.json");
    const a = await open(file);
    await a.claims.claim("ref");
    await chmod(dir, 0o500);
    await expect(a.claims.complete("ref", stored("q"))).rejects.toThrow();
    await chmod(dir, 0o700);
    expect(await a.claims.claim("ref")).toEqual(stored("q"));
  });

  describe("behind requirePayment", () => {
    const reqA: PaymentRequirements = { scheme: "exact", network: "local", asset: "HBAR", amount: "5", payTo: "0xfa", maxTimeoutSeconds: 120, extra: { jobId: 1 } };
    const reqB: PaymentRequirements = { ...reqA, extra: { jobId: 2 } };
    function service(claims: Awaited<ReturnType<typeof open>>["claims"], handled: string[]) {
      const app = new Hono<PaidEnv>();
      app.post("/x/:which", requirePayment({
        claims,
        verifier: { verify: async () => ({ ok: true }) },
        getRequirements: async (c) => (c.req.param("which") === "a" ? reqA : reqB),
      }), (c) => {
        handled.push(c.req.param("which"));
        return c.json({ bought: c.req.param("which") });
      });
      const pay = (which: string, ref: string) => app.request(`/x/${which}`, { method: "POST", headers: { [HEADERS.signature]: encodeHeader({ paymentRef: ref }) } });
      return { pay };
    }

    test("after a restart the same reference gets the stored response for the same quote, without running the handler again", async () => {
      const file = join(dir, "state.json");
      const handled1: string[] = [];
      const first = await service((await open(file)).claims, handled1).pay("a", "ref-1");
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ bought: "a" });

      const handled2: string[] = [];
      const again = await service((await open(file)).claims, handled2).pay("a", "ref-1");
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ bought: "a" });
      expect(again.headers.get(HEADERS.response)).toBeTruthy();
      expect(handled2).toEqual([]);
    });

    test("after a restart the same reference for a DIFFERENT quote is a fresh 402 (PAYMENT_USED), never the stored response", async () => {
      const file = join(dir, "state.json");
      await service((await open(file)).claims, []).pay("a", "ref-1");
      const handled: string[] = [];
      const other = await service((await open(file)).claims, handled).pay("b", "ref-1");
      expect(other.status).toBe(402);
      expect(decodeHeader<{ error?: string }>(other.headers.get(HEADERS.required)!).error).toBe("PAYMENT_USED");
      expect(handled).toEqual([]);
      expect(hashJson(reqA)).not.toBe(hashJson(reqB));
    });

    test("a reference whose handler never finished (crash) can be used again after the restart", async () => {
      const file = join(dir, "state.json");
      const first = await open(file);
      expect(await first.claims.claim("ref-1")).toBe("fresh"); // the handler started, then the process died
      const handled: string[] = [];
      const res = await service((await open(file)).claims, handled).pay("a", "ref-1");
      expect(res.status).toBe(200);
      expect(handled).toEqual(["a"]);
    });
  });
});

describe("the verifier app on a state file", () => {
  test("one fee still buys at most 3 runs after a restart: the 4th gets TOO_MANY_RUNS and no pipeline run", async () => {
    const file = join(dir, "state.json");
    const s = await setup({ runCounts: (await open(file)).runs });
    await s.reveal(D1);
    s.state.exit = 2; // every run crashes, so the payment is never consumed
    const first = await s.verifyPaid(D1);
    expect(first.second.status).toBe(502);
    const body = JSON.stringify({ jobId: s.jobId, designer: D1 });
    const sig = { "content-type": "application/json", [HEADERS.signature]: encodeHeader({ paymentRef: first.paymentRef }) };
    await first.post(sig);
    await first.post(sig); // 3 runs now
    expect(s.calls).toHaveLength(3);

    const restarted = s.restart({ runCounts: (await open(file)).runs, claims: (await open(file)).claims });
    const again = await restarted.request("/verify", { method: "POST", headers: sig, body });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ code: "TOO_MANY_RUNS" });
    const unpaid = await restarted.request("/verify", { method: "POST", headers: { "content-type": "application/json" }, body });
    expect(await unpaid.json()).toEqual({ code: "TOO_MANY_RUNS" });
    expect(s.calls).toHaveLength(3);
  });

  test("control: without the state file a restart forgets the runs (the hole this closes)", async () => {
    const s = await setup();
    await s.reveal(D1);
    s.state.exit = 2;
    const first = await s.verifyPaid(D1);
    const sig = { "content-type": "application/json", [HEADERS.signature]: encodeHeader({ paymentRef: first.paymentRef }) };
    await first.post(sig);
    await first.post(sig);
    const restarted = s.restart();
    const again = await restarted.request("/verify", { method: "POST", headers: sig, body: JSON.stringify({ jobId: s.jobId, designer: D1 }) });
    expect(again.status).toBe(502); // ran a 4th time
  });

  test("the run is recorded with the job's score deadline, before the pipeline starts", async () => {
    const file = join(dir, "state.json");
    let seen: unknown;
    const s = await setup({
      runCounts: (await open(file)).runs,
      runPipeline: async () => {
        seen = JSON.parse(await readFile(file, "utf8")).runs;
        return { code: 2, stdout: new Uint8Array(), stderr: "", timedOut: false };
      },
    });
    await s.reveal(D1);
    await s.verifyPaid(D1);
    expect(seen).toEqual({ [`${s.jobId}:${D1}`]: { runs: 1, scoreDl: 1300 } });
  });

  test.skipIf(process.platform === "win32")("when the count cannot be written no run starts, the fee stays usable (500, not 2xx)", async () => {
    const file = join(dir, "state.json");
    const state = await open(file);
    const s = await setup({ runCounts: state.runs });
    await s.reveal(D1);
    const first = await s.verifyPaid(D1);
    expect(first.second.status).toBe(200); // baseline works
    const s2 = await setup({ runCounts: state.runs });
    await s2.reveal(D1);
    await chmod(dir, 0o500);
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const r = await s2.verifyPaid(D1);
      expect(r.second.status).toBe(500);
      expect(s2.calls).toHaveLength(0);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
