// JsonRpcEventSource.logsInRange: every log the contract emitted in a block range, unfiltered by topic (so PayoutDeferred and
// Withdrawn come too), with the transaction index, in chunks the node accepts. Against a scripted node; the indexer in
// services/api exercises it against a real chain.
import type { Address, Hex, PublicClient } from "viem";
import { describe, expect, test } from "vitest";
import { JsonRpcEventSource } from "../src/events.ts";

const CONTRACT: Address = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const OTHER: Address = "0x00000000000000000000000000000000000000ab";
const hex = (n: number): Hex => `0x${n.toString(16)}`;
const H = (b: string) => `0x${b.repeat(32)}` as Hex;

interface Fake {
  address: Address;
  blockNumber: number | null;
  transactionIndex: number | null;
  logIndex: number | null;
  transactionHash: Hex | null;
  topics?: Hex[];
  data?: Hex;
  removed?: boolean;
}

function node(logs: Fake[]) {
  const requests: { fromBlock: bigint; toBlock: bigint; topics: unknown; address: unknown }[] = [];
  const client = {
    async request({ method, params }: { method: string; params: [{ fromBlock: Hex; toBlock: Hex; topics?: unknown; address: unknown }] }) {
      if (method !== "eth_getLogs") throw new Error(`unexpected ${method}`);
      const [f] = params;
      requests.push({ fromBlock: BigInt(f.fromBlock), toBlock: BigInt(f.toBlock), topics: f.topics, address: f.address });
      return logs
        .filter((l) => l.blockNumber !== null && l.blockNumber >= Number(BigInt(f.fromBlock)) && l.blockNumber <= Number(BigInt(f.toBlock)))
        .map((l) => ({
          address: l.address,
          blockNumber: l.blockNumber === null ? null : hex(l.blockNumber),
          transactionIndex: l.transactionIndex === null ? null : hex(l.transactionIndex),
          logIndex: l.logIndex === null ? null : hex(l.logIndex),
          transactionHash: l.transactionHash,
          topics: l.topics ?? [H("01")],
          data: l.data ?? "0x",
          ...(l.removed ? { removed: true } : {}),
        }));
    },
  } as unknown as PublicClient;
  return { client, requests };
}

const log = (blockNumber: number, transactionIndex: number, logIndex: number, extra: Partial<Fake> = {}): Fake => ({
  address: CONTRACT, blockNumber, transactionIndex, logIndex, transactionHash: H(`${blockNumber}${transactionIndex}`.padStart(2, "0").slice(-2)), ...extra,
});

describe("JsonRpcEventSource.logsInRange", () => {
  test("returns the contract's logs of the range with block, transaction index, log index, hash, topics and data, in chain order", async () => {
    const { client } = node([
      log(7, 1, 3, { topics: [H("aa"), H("bb")], data: "0x1234" }),
      log(5, 0, 0),
      log(7, 0, 2),
      log(6, 4, 1),
    ]);
    const src = new JsonRpcEventSource({ client, address: CONTRACT });
    const out = await src.logsInRange(5n, 7n);
    expect(out.map((l) => [l.blockNumber, l.transactionIndex, l.logIndex])).toEqual([[5n, 0, 0], [6n, 4, 1], [7n, 0, 2], [7n, 1, 3]]);
    expect(out[3]).toEqual({ blockNumber: 7n, transactionIndex: 1, logIndex: 3, transactionHash: H("71"), topics: [H("aa"), H("bb")], data: "0x1234" });
  });

  test("asks for the contract's logs with NO topic filter (PayoutDeferred and Withdrawn are not board events)", async () => {
    const { client, requests } = node([]);
    await new JsonRpcEventSource({ client, address: CONTRACT }).logsInRange(1n, 2n);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.address).toBe(CONTRACT);
    expect(requests[0]!.topics).toBeUndefined();
  });

  test("skips removed logs, logs without a position, other addresses (any case) and blocks outside the range", async () => {
    const { client } = node([
      log(5, 0, 0),
      log(5, 0, 1, { removed: true }),
      log(5, 0, 2, { logIndex: null }),
      log(5, 0, 3, { transactionIndex: null }),
      log(5, 0, 4, { transactionHash: null }),
      log(5, 0, 5, { address: OTHER }),
      log(5, 1, 6, { address: CONTRACT.toUpperCase().replace("0X", "0x") as Address }),
      log(9, 0, 0),
    ]);
    const out = await new JsonRpcEventSource({ client, address: CONTRACT }).logsInRange(4n, 6n);
    expect(out.map((l) => l.logIndex)).toEqual([0, 6]);
  });

  test("splits a range wider than maxBlockRange into requests the node accepts", async () => {
    const { client, requests } = node([log(1, 0, 0), log(4, 0, 0), log(10, 0, 0)]);
    const out = await new JsonRpcEventSource({ client, address: CONTRACT, maxBlockRange: 4n }).logsInRange(1n, 10n);
    expect(requests.map((r) => [r.fromBlock, r.toBlock])).toEqual([[1n, 4n], [5n, 8n], [9n, 10n]]);
    expect(out.map((l) => l.blockNumber)).toEqual([1n, 4n, 10n]);
  });

  test("an empty range (from > to) asks nothing and an RPC failure is a RemoteError RPC_ERROR", async () => {
    const { client, requests } = node([]);
    const src = new JsonRpcEventSource({ client, address: CONTRACT });
    expect(await src.logsInRange(5n, 4n)).toEqual([]);
    expect(requests).toEqual([]);
    const broken = { request: async () => { throw new Error("relay down"); } } as unknown as PublicClient;
    await expect(new JsonRpcEventSource({ client: broken, address: CONTRACT }).logsInRange(1n, 2n)).rejects.toMatchObject({ code: "RPC_ERROR" });
  });
});
