// NOT EXERCISED AGAINST A LIVE MIRROR NODE. The sandbox these tests were written in cannot reach
// testnet.mirrornode.hedera.com, so MirrorNodeEventSource is tested only against a fake fetch that serves the
// documented response shape of GET /api/v1/contracts/{id}/results/logs. Re-check field meanings (especially
// `index` and `transaction_index`) against the live API before relying on it.
import { RemoteError } from "@fabswarm/core";
import { encodeAbiParameters, encodeEventTopics, pad, toHex, type Hex } from "viem";
import { describe, expect, test } from "vitest";
import { jobBoardAbi } from "../src/abi.ts";
import { MirrorNodeEventSource } from "../src/mirrorNode.ts";
import { EvmJobBoard } from "../src/jobBoard.ts";
import { SEQ_PER_BLOCK } from "../src/events.ts";

const DAY = 86_400;
const START = 1_700_000_000;
const BASE = "https://mirror.example";
const CONTRACT = "0.0.4242";

interface MirrorLog {
  address: string;
  block_number: number;
  transaction_index: number;
  index: number;
  timestamp: string;
  transaction_hash: string;
  topics: string[];
  data: string;
}

const committed = (jobId: number, designer: Hex, block: number, ts: number, txIndex = 0, index = 0): MirrorLog => ({
  address: "0x00000000000000000000000000000000000010a2",
  block_number: block,
  transaction_index: txIndex,
  index,
  timestamp: `${ts}.000123456`,
  transaction_hash: pad(toHex(block * 100 + txIndex), { size: 32 }),
  topics: encodeEventTopics({ abi: jobBoardAbi, eventName: "Committed", args: { jobId: BigInt(jobId), designer } }) as string[],
  data: encodeAbiParameters([{ type: "bytes32" }], [pad("0xff", { size: 32 })]),
});

// A fake mirror node: serves `logs` filtered by timestamp window and topic1, two per page, ascending.
function fakeMirror(logs: MirrorLog[]) {
  const calls: URL[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    if (!url.pathname.startsWith(`/api/v1/contracts/${CONTRACT}/results/logs`)) return new Response("{}", { status: 404 });
    let gte = -Infinity;
    let lt = Infinity;
    let after = -Infinity;
    for (const t of url.searchParams.getAll("timestamp")) {
      const [op, v] = t.split(":");
      if (op === "gte") gte = Number(v);
      if (op === "lt") lt = Number(v);
      if (op === "gt") after = Number(v);
    }
    const topic1 = url.searchParams.get("topic1");
    const limit = Number(url.searchParams.get("limit") ?? 25);
    const rows = logs
      .filter((l) => Number(l.timestamp) >= gte && Number(l.timestamp) < lt && Number(l.timestamp) > after)
      .filter((l) => !topic1 || l.topics[1] === topic1)
      .sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
    const page = rows.slice(0, limit);
    const more = rows.length > limit;
    const next = new URL(url.href);
    next.searchParams.delete("timestamp");
    if (gte !== -Infinity) next.searchParams.append("timestamp", `gte:${gte}`);
    if (lt !== Infinity) next.searchParams.append("timestamp", `lt:${lt}`);
    if (more) next.searchParams.append("timestamp", `gt:${page.at(-1)!.timestamp}`);
    return Response.json({ logs: page, links: { next: more ? next.pathname + next.search : null } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const D1 = "0x00000000000000000000000000000000000000d1" as Hex;

describe("MirrorNodeEventSource (fake fetch only; not exercised against a live mirror node)", () => {
  test("queries in windows of at most 7 days, ascending, and follows links.next", async () => {
    const logs = [committed(1, D1, 10, START + 5), committed(1, D1, 11, START + 6), committed(2, D1, 12, START + 8 * DAY), committed(2, D1, 13, START + 15 * DAY)];
    const { fetchImpl, calls } = fakeMirror(logs);
    const src = new MirrorNodeEventSource({ baseUrl: BASE, contract: CONTRACT, startTimestamp: START, now: () => START + 16 * DAY, fetch: fetchImpl, limit: 1 });
    const got = await src.logs({ since: 0 });
    expect(got.map((l) => l.seq)).toEqual([10, 11, 12, 13].map((b) => b * SEQ_PER_BLOCK));
    for (const u of calls) {
      expect(u.searchParams.get("order")).toBe("asc");
      const gte = Number(u.searchParams.getAll("timestamp").find((t) => t.startsWith("gte:"))!.slice(4));
      const lt = Number(u.searchParams.getAll("timestamp").find((t) => t.startsWith("lt:"))!.slice(3));
      expect(lt - gte).toBeLessThanOrEqual(7 * DAY);
    }
    expect(calls.some((u) => u.searchParams.getAll("timestamp").some((t) => t.startsWith("gt:")))).toBe(true); // paged
  });

  test("maps a mirror log to a cursor (block, tx index, log index), whole-second time and the tx hash", async () => {
    const l = committed(3, D1, 77, START + 9, 4, 1);
    const { fetchImpl } = fakeMirror([l]);
    const src = new MirrorNodeEventSource({ baseUrl: BASE, contract: CONTRACT, startTimestamp: START, now: () => START + DAY, fetch: fetchImpl });
    const [got] = await src.logs({ since: 0 });
    expect(got).toEqual({ seq: 77 * SEQ_PER_BLOCK + 4 * 1000 + 1, ts: START + 9, txRef: l.transaction_hash, topics: l.topics, data: l.data });
  });

  test("a job filter becomes a topic1 filter; only newer cursors are returned", async () => {
    const logs = [committed(1, D1, 10, START + 1), committed(2, D1, 11, START + 2), committed(1, D1, 12, START + 3)];
    const { fetchImpl, calls } = fakeMirror(logs);
    const src = new MirrorNodeEventSource({ baseUrl: BASE, contract: CONTRACT, startTimestamp: START, now: () => START + DAY, fetch: fetchImpl });
    const got = await src.logs({ since: 10 * SEQ_PER_BLOCK, jobId: 1 });
    expect(got.map((l) => l.seq)).toEqual([12 * SEQ_PER_BLOCK]);
    expect(calls.every((u) => u.searchParams.get("topic1") === pad(toHex(1), { size: 32 }))).toBe(true);
  });

  test("after a read, the next read starts at the last seen timestamp instead of the deployment", async () => {
    const logs = [committed(1, D1, 10, START + 1), committed(1, D1, 20, START + 20 * DAY)];
    const { fetchImpl, calls } = fakeMirror(logs);
    const src = new MirrorNodeEventSource({ baseUrl: BASE, contract: CONTRACT, startTimestamp: START, now: () => START + 21 * DAY, fetch: fetchImpl });
    const all = await src.logs({ since: 0 });
    calls.length = 0;
    expect(await src.logs({ since: all.at(-1)!.seq })).toEqual([]);
    expect(calls.length).toBe(1); // one window from START + 20 days, not three from START
  });

  test("an HTTP error is a RemoteError, not an empty result", async () => {
    const src = new MirrorNodeEventSource({ baseUrl: BASE, contract: CONTRACT, startTimestamp: START, now: () => START + 1, fetch: (async () => new Response("rate limited", { status: 429 })) as typeof fetch });
    await expect(src.logs({ since: 0 })).rejects.toBeInstanceOf(RemoteError);
    await expect(src.logs({ since: 0 })).rejects.toMatchObject({ code: "MIRROR_ERROR", status: 429 });
  });

  test("EvmJobBoard.events decodes mirror logs into the same BoardEvents as the JSON-RPC source", async () => {
    const { fetchImpl } = fakeMirror([committed(5, D1, 10, START + 1)]);
    const events = new MirrorNodeEventSource({ baseUrl: BASE, contract: CONTRACT, startTimestamp: START, now: () => START + DAY, fetch: fetchImpl });
    // No RPC is touched by events(): the URL is never dialled.
    const board = new EvmJobBoard({ rpcUrl: "http://127.0.0.1:9", chainId: 296, contractAddress: "0x00000000000000000000000000000000000010a2", events });
    expect(await board.events(0)).toEqual([
      { seq: 10 * SEQ_PER_BLOCK, type: "Committed", jobId: 5, ts: START + 1, data: { designer: D1, commitment: pad("0xff", { size: 32 }), txRef: pad(toHex(1000), { size: 32 }) } },
    ]);
  });
});
