// JsonRpcEventSource.logs keeps what it has read: blocks more than `uncachedBlocks` below the head are fetched once, so a
// board read on a contract that is days old (about 43,000 blocks a day on Hedera) does not re-read the chain from the
// deployment block on every getJob / listJobs, which got a public relay to ban the agents' IP. The last blocks below the head
// are re-read on every call, so a log the relay reports late is still picked up. Against a scripted node.
import type { Address, Hex, PublicClient } from "viem";
import { describe, expect, test } from "vitest";
import { BOARD_TOPICS, JsonRpcEventSource, jobTopic, SEQ_PER_BLOCK } from "../src/events.ts";

const CONTRACT: Address = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const hex = (n: number | bigint): Hex => `0x${n.toString(16)}`;

interface Fake {
  block: number;
  logIndex: number;
  jobId: number;
}

function node(o: { head: number; logs: Fake[] }) {
  const requests: { fromBlock: number; toBlock: number }[] = [];
  const client = {
    async getBlockNumber() {
      return BigInt(o.head);
    },
    async request({ method, params }: { method: string; params: [{ fromBlock: Hex; toBlock: Hex; topics?: (Hex | Hex[] | null)[] }] }) {
      if (method !== "eth_getLogs") throw new Error(`unexpected ${method}`);
      const [f] = params;
      const from = Number(BigInt(f.fromBlock));
      const to = Number(BigInt(f.toBlock));
      requests.push({ fromBlock: from, toBlock: to });
      const job = f.topics?.[1];
      return o.logs
        .filter((l) => l.block >= from && l.block <= to && (job == null || job === jobTopic(l.jobId)))
        .map((l) => ({
          address: CONTRACT, blockNumber: hex(l.block), blockTimestamp: hex(1_000 + l.block), transactionIndex: "0x0", logIndex: hex(l.logIndex),
          transactionHash: `0x${String(l.block).padStart(64, "0")}` as Hex, topics: [BOARD_TOPICS[0]!, jobTopic(l.jobId)], data: "0x",
        }));
    },
  } as unknown as PublicClient;
  return { client, requests };
}

const seqs = (logs: { seq: number }[]) => logs.map((l) => Math.floor(l.seq / SEQ_PER_BLOCK)); // the block of each log

describe("JsonRpcEventSource.logs caches the settled part of the chain", () => {
  test("a second read fetches only the blocks it has not settled yet, and returns the same logs plus the new ones", async () => {
    const chain = { head: 100, logs: [{ block: 5, logIndex: 0, jobId: 1 }, { block: 50, logIndex: 0, jobId: 1 }, { block: 95, logIndex: 0, jobId: 2 }] };
    const { client, requests } = node(chain);
    const src = new JsonRpcEventSource({ client, address: CONTRACT, fromBlock: 1n, maxBlockRange: 10n, uncachedBlocks: 20n });
    expect(seqs(await src.logs({ since: 0 }))).toEqual([5, 50, 95]);
    expect(Math.min(...requests.map((r) => r.fromBlock))).toBe(1);
    expect(Math.max(...requests.map((r) => r.toBlock))).toBe(100);

    requests.length = 0;
    chain.head = 110;
    chain.logs.push({ block: 105, logIndex: 0, jobId: 2 });
    expect(seqs(await src.logs({ since: 0 }))).toEqual([5, 50, 95, 105]);
    expect(requests.every((r) => r.fromBlock > 80)).toBe(true); // blocks 1..80 were settled by the first read
    expect(requests.length).toBeLessThanOrEqual(4);
  });

  test("the job filter and the cursor apply to the cached logs as to fresh ones", async () => {
    const { client } = node({ head: 100, logs: [{ block: 5, logIndex: 0, jobId: 1 }, { block: 6, logIndex: 1, jobId: 2 }, { block: 95, logIndex: 0, jobId: 2 }, { block: 96, logIndex: 0, jobId: 1 }] });
    const src = new JsonRpcEventSource({ client, address: CONTRACT, fromBlock: 1n, maxBlockRange: 10n, uncachedBlocks: 20n });
    await src.logs({ since: 0 }); // fills the cache
    expect(seqs(await src.logs({ since: 0, jobId: 2 }))).toEqual([6, 95]);
    expect(seqs(await src.logs({ since: 0, jobId: 1 }))).toEqual([5, 96]);
    expect(seqs(await src.logs({ since: 6 * SEQ_PER_BLOCK + 1 }))).toEqual([95, 96]);
  });

  test("a log the relay reports late, within the uncached blocks below the head, is still returned on a later read", async () => {
    const chain = { head: 100, logs: [{ block: 5, logIndex: 0, jobId: 1 }] };
    const { client } = node(chain);
    const src = new JsonRpcEventSource({ client, address: CONTRACT, fromBlock: 1n, maxBlockRange: 10n, uncachedBlocks: 20n });
    expect(seqs(await src.logs({ since: 0 }))).toEqual([5]);
    chain.logs.push({ block: 90, logIndex: 0, jobId: 1 }); // mined before the first read, indexed by the relay only now
    expect(seqs(await src.logs({ since: 0 }))).toEqual([5, 90]);
  });

  test("concurrent reads share one fill of the cache", async () => {
    const { client, requests } = node({ head: 100, logs: [{ block: 5, logIndex: 0, jobId: 1 }] });
    const src = new JsonRpcEventSource({ client, address: CONTRACT, fromBlock: 1n, maxBlockRange: 10n, uncachedBlocks: 20n });
    const [a, b] = await Promise.all([src.logs({ since: 0 }), src.logs({ since: 0, jobId: 1 })]);
    expect(seqs(a)).toEqual([5]);
    expect(seqs(b)).toEqual([5]);
    const settled = requests.filter((r) => r.toBlock <= 80);
    expect(settled).toHaveLength(8); // blocks 1..80 in chunks of 10, once
  });
});
