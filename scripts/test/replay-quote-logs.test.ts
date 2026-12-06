// replay-quote-logs against a real in-process API that is read-only except with a write token (as the box runs): the signed
// entries land once, a second replay finds them already there, a changed entry is refused by the target's own signature check,
// nothing is sent without --send, and other jobs / non-verdict events are skipped.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeApi } from "@fabswarm/api/testing";
import { quoteLogDigest, type QuoteLogEntry } from "@fabswarm/core";
import { DatabaseSync } from "node:sqlite";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, describe, expect, test } from "vitest";
import { eventsFromDb, replay, signedLogsOf } from "../src/replay-quote-logs.ts";

const TOKEN = "replay-test-token-0123456789";
const client = privateKeyToAccount(`0x${"42".repeat(32)}`);
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

async function target() {
  const api = makeApi({ readOnly: true, writeToken: TOKEN });
  // a job to attach the logs to (the read-only API refuses writes, so the board is used directly)
  api.ledger.faucet(client.address, 1_000_000_000);
  await api.board.postJob({ client: client.address.toLowerCase() as `0x${string}`, draftHash: `0x${"aa".repeat(32)}`, rulesHash: `0x${"bb".repeat(32)}`, bounty: 100, commitDl: 2000, revealDl: 3000, scoreDl: 4000 });
  const f = ((input: string | URL | Request, init?: RequestInit) => api.app.request(String(input).replace("http://box.test", ""), init)) as typeof fetch;
  return { api, f };
}
const entry = (o: Partial<QuoteLogEntry> = {}): QuoteLogEntry => ({
  jobId: 1, manufacturer: "sim.fabswarm.eth", ok: false, amount: "56000000", expected: 40000000, reasons: ["AMOUNT"], signer: client.address.toLowerCase() as `0x${string}`, ts: 1700000000, ...o,
});
const signed = async (e: QuoteLogEntry) => ({ type: "QuoteLog", jobId: e.jobId, data: { ...e, signature: await client.signMessage({ message: { raw: quoteLogDigest(e) } }) } });

describe("replay-quote-logs", () => {
  test("sends each signed verdict once into a read-only target with the write token; a second run finds them all already there", async () => {
    const { api, f } = await target();
    const events = [await signed(entry()), await signed(entry({ manufacturer: "mill.fabswarm.eth", ok: true, amount: "69638000", expected: 69638000, reasons: [] })), { type: "PrintDone", jobId: 1, data: {} }, await signed(entry({ jobId: 2 }))];
    const logs = signedLogsOf(events, new Set([1]));
    expect(logs).toHaveLength(2); // job 2 and the non-verdict event are skipped
    const first = await replay(logs, { to: "http://box.test", send: true, token: TOKEN, fetch: f });
    expect(first.map((r) => r.result)).toEqual(["sent", "sent"]);
    const stored = ((await (await api.app.request("/events?since=0")).json()) as { type: string; data: { manufacturer?: string } }[]).filter((e) => e.type === "QuoteLog");
    expect(stored.map((e) => e.data.manufacturer)).toEqual(["sim.fabswarm.eth", "mill.fabswarm.eth"]);
    expect((await replay(logs, { to: "http://box.test", send: true, token: TOKEN, fetch: f })).map((r) => r.result)).toEqual(["already-there", "already-there"]);
  });

  test("without the token the read-only target refuses; without --send nothing is sent at all", async () => {
    const { f } = await target();
    const logs = signedLogsOf([await signed(entry())]);
    expect((await replay(logs, { to: "http://box.test", send: true, fetch: f }))[0]).toMatchObject({ result: "refused", detail: expect.stringMatching(/^405/) });
    let calls = 0;
    const counting = (() => (calls++, Promise.resolve(new Response("{}")))) as unknown as typeof fetch;
    expect((await replay(logs, { to: "http://box.test", send: false, token: TOKEN, fetch: counting }))[0]!.result).toBe("dry-run");
    expect(calls).toBe(0);
  });

  test("an entry changed after signing is refused by the target's own signature check (nothing can be forged)", async () => {
    const { f } = await target();
    const ev = await signed(entry());
    (ev.data as { amount: string }).amount = "40000000"; // the cheater's quote, rewritten as honest
    const [r] = await replay(signedLogsOf([ev]), { to: "http://box.test", send: true, token: TOKEN, fetch: f });
    expect(r).toMatchObject({ result: "refused", detail: "401 BAD_SIGNATURE" });
  });

  test("reads QuoteLog rows straight from an API database file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "replay-db-"));
    dirs.push(dir);
    const file = join(dir, "api.sqlite");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY, type TEXT, job_id INTEGER, data TEXT, ts INTEGER)");
    const ev = await signed(entry({ jobId: 11 }));
    db.prepare("INSERT INTO events (type, job_id, data, ts) VALUES (?, ?, ?, ?)").run("QuoteLog", 11, JSON.stringify(ev.data), 1);
    db.prepare("INSERT INTO events (type, job_id, data, ts) VALUES (?, ?, ?, ?)").run("Committed", 11, "{}", 2);
    db.close();
    const logs = signedLogsOf(eventsFromDb(file), new Set([11]));
    expect(logs).toHaveLength(1);
    expect(logs[0]!.entry).toMatchObject({ jobId: 11, manufacturer: "sim.fabswarm.eth" });
  });
});
