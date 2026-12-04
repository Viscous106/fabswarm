// The claim store requireX402Payment keys on the Hedera transaction id. States: fresh -> busy (in flight, this process
// only) -> running (durable, before the handler) -> settling (durable) -> done | failed (durable).
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { MemoryX402Claims, openX402FileClaims, type X402Claims, type X402Record } from "../src/claims.ts";

const AT = Date.now();
const rec = (over: Partial<X402Record> = {}): X402Record => ({ issued: { amount: "1" }, txHash: "h", expiresAt: AT + 100_000, status: 200, contentType: "application/json", body: '{"ok":true}', at: AT, ...over });
const ID = "0.0.9000@1796212666.136764620";

function semantics(make: () => Promise<X402Claims>) {
  test("fresh claims lock; a second claim while in flight is busy; release of a fresh claim forgets it", async () => {
    const c = await make();
    expect(await c.claim(ID)).toEqual({ state: "fresh" });
    expect(await c.claim(ID)).toEqual({ state: "busy" });
    await c.release(ID);
    expect(await c.claim(ID)).toEqual({ state: "fresh" });
  });

  test("running then abandoned (handler failed): the payment is fresh again", async () => {
    const c = await make();
    await c.claim(ID);
    await c.start(ID, rec({ status: 0, body: "" }));
    expect(await c.claim(ID)).toEqual({ state: "busy" });
    await c.abandon(ID);
    await c.release(ID);
    expect(await c.claim(ID)).toEqual({ state: "fresh" });
  });

  test("an unlocked running entry (its request died) reads as failed 'interrupted': the handler never runs twice", async () => {
    const c = await make();
    await c.claim(ID);
    await c.start(ID, rec({ status: 0, body: "" }));
    await c.release(ID);
    expect(await c.claim(ID)).toEqual({ state: "failed", record: rec({ status: 0, body: "", reason: "interrupted" }) });
  });

  test("settling survives release (only the lock goes); claiming it again locks it", async () => {
    const c = await make();
    await c.claim(ID);
    await c.settling(ID, rec());
    await c.release(ID);
    expect(await c.claim(ID)).toEqual({ state: "settling", record: rec() });
    expect(await c.claim(ID)).toEqual({ state: "busy" });
    await c.release(ID);
    expect(await c.claim(ID)).toEqual({ state: "settling", record: rec() });
  });

  test("done and failed are final, never locked, and release does not touch them", async () => {
    const c = await make();
    await c.claim(ID);
    await c.settling(ID, rec());
    await c.complete(ID, rec({ receipt: "r" }));
    await c.release(ID);
    expect(await c.claim(ID)).toEqual({ state: "done", record: rec({ receipt: "r" }) });
    expect(await c.claim(ID)).toEqual({ state: "done", record: rec({ receipt: "r" }) });
    const other = "0.0.9000@1796212666.000000001";
    await c.claim(other);
    await c.fail(other, rec({ reason: "insufficient_balance" }));
    await c.release(other);
    expect(await c.claim(other)).toEqual({ state: "failed", record: rec({ reason: "insufficient_balance" }) });
  });
}

describe("MemoryX402Claims", () => {
  semantics(async () => new MemoryX402Claims());

  test("finished entries expire after the retention period; settling entries after their transaction expired + retention", async () => {
    let now = AT;
    const c = new MemoryX402Claims({ now: () => now, retentionSeconds: 60 });
    await c.claim("d");
    await c.complete("d", rec({ at: now }));
    await c.claim("s");
    await c.settling("s", rec({ expiresAt: now + 100_000 }));
    await c.release("s");
    now += 61_000;
    expect(await c.claim("d")).toEqual({ state: "fresh" });
    await c.release("d");
    expect((await c.claim("s")).state).toBe("settling"); // its transaction has not even expired yet
    await c.release("s");
    now += 100_000;
    expect(await c.claim("s")).toEqual({ state: "fresh" }); // expired 61 s ago, retention 60 s
  });

  test("the table is capped: finished first, then long-expired settling, never a settling payment that can still land", async () => {
    let now = AT;
    const c = new MemoryX402Claims({ now: () => now, maxEntries: 3 });
    for (const id of ["live1", "live2"]) {
      await c.claim(id);
      await c.settling(id, rec({ expiresAt: now + 100_000 }));
    }
    await c.claim("old");
    await c.settling("old", rec({ expiresAt: now - 10_000 }));
    await c.release("old");
    for (const id of ["d1", "d2", "d3"]) {
      await c.claim(id);
      await c.complete(id, rec({ at: now }));
    }
    expect(c.size()).toBe(3);
    await c.claim("live3");
    await c.settling("live3", rec({ expiresAt: now + 100_000 }));
    expect(c.size()).toBe(3);
    expect(await c.claim("old")).toEqual({ state: "fresh" }); // the long-expired one went
    for (const id of ["live1", "live2"]) {
      await c.release(id);
      expect((await c.claim(id)).state).toBe("settling");
    }
  });

  test("a failed persist leaves memory unchanged (memory and disk agree)", async () => {
    class Flaky extends MemoryX402Claims {
      fail_ = false;
      protected override async persist(): Promise<void> {
        if (this.fail_) throw new Error("disk full");
      }
    }
    const c = new Flaky();
    await c.claim(ID);
    await c.settling(ID, rec());
    c.fail_ = true;
    await expect(c.complete(ID, rec({ receipt: "r" }))).rejects.toThrow(/disk full/);
    await c.release(ID);
    expect(await c.claim(ID)).toEqual({ state: "settling", record: rec() });
    const other = "0.0.9000@1796212666.000000002";
    await c.claim(other);
    await expect(c.settling(other, rec())).rejects.toThrow(/disk full/);
    await c.release(other);
    expect(await c.claim(other)).toEqual({ state: "fresh" });
  });
});

describe("openX402FileClaims (durable)", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = "";
  });
  const file = async () => {
    dir = await mkdtemp(join(tmpdir(), "x402-claims-"));
    return join(dir, "claims.json");
  };

  let base = "";
  let n = 0;
  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "x402-claims-sem-"));
  });
  afterAll(async () => rm(base, { recursive: true, force: true }));
  semantics(async () => openX402FileClaims(join(base, `s${n++}.json`)));

  test("running, settling, done and failed survive a restart; an in-flight lock does not; a running entry comes back as interrupted", async () => {
    const path = await file();
    const a = await openX402FileClaims(path);
    await a.claim("r");
    await a.start("r", rec({ status: 0, body: "" }));
    await a.claim("s");
    await a.settling("s", rec());
    await a.claim("d");
    await a.complete("d", rec({ receipt: "r" }));
    await a.claim("f");
    await a.fail("f", rec({ reason: "x" }));
    await a.claim("p"); // in flight, nothing written yet, when the process dies
    const b = await openX402FileClaims(path);
    expect(await b.claim("r")).toEqual({ state: "failed", record: rec({ status: 0, body: "", reason: "interrupted" }) });
    expect(await b.claim("s")).toEqual({ state: "settling", record: rec() });
    expect(await b.claim("d")).toEqual({ state: "done", record: rec({ receipt: "r" }) });
    expect(await b.claim("f")).toEqual({ state: "failed", record: rec({ reason: "x" }) });
    expect(await b.claim("p")).toEqual({ state: "fresh" });
  });

  test("writes are atomic (no temp files left) and parallel updates all land", async () => {
    const path = await file();
    const c = await openX402FileClaims(path);
    await Promise.all(["1", "2", "3", "4", "5"].map(async (id) => (await c.claim(id), c.complete(id, rec()))));
    expect((await readdir(dir)).sort()).toEqual(["claims.json"]);
    const saved = JSON.parse(await readFile(path, "utf8")) as { v: number; entries: Record<string, unknown> };
    expect(saved.v).toBe(2);
    expect(Object.keys(saved.entries).sort()).toEqual(["1", "2", "3", "4", "5"]);
  });

  test("a failed write removes its temp file and leaves the store as it was", async () => {
    const path = await file();
    const c = await openX402FileClaims(path);
    await c.claim(ID);
    await c.settling(ID, rec());
    await rm(path);
    await mkdir(join(path, "blocker"), { recursive: true }); // the target is now a non-empty directory: rename fails
    await expect(c.complete(ID, rec({ receipt: "r" }))).rejects.toThrow();
    expect((await readdir(dir)).sort()).toEqual(["claims.json"]);
    await c.release(ID);
    expect((await c.claim(ID)).state).toBe("settling");
  });

  test("a corrupt file is refused at open, naming the file", async () => {
    const path = await file();
    await writeFile(path, '{"v":2,"entries":{"x":{"state":"done"}}}');
    await expect(openX402FileClaims(path)).rejects.toThrow(/claims\.json/);
  });
});
