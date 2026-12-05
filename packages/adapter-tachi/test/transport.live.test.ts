// LIVE, read-only: viem over the real Tachi signet daemon through tachiTransport. No keys, no funds, nothing is sent.
// Runs with PCBX_TACHI_LIVE=1. The fixtures are public signet facts read on 5 Dec 2026: Tachi's own Counter example
// contract, and one committed transaction with one log.
import { createPublicClient, parseAbi, type Hex } from "viem";
import { describe, expect, test } from "vitest";
import { TachiRpc } from "../src/rpc.ts";
import { TACHI_CHAIN_ID, tachiTransport } from "../src/transport.ts";

const live = process.env.PCBX_TACHI_LIVE === "1";
const COUNTER = "0x44569176fb95c275d3f7334327f12c9c795fe850" as Hex;
const TX = "0x780f2d71c5745fe4faba8ab9c86d528cbbef1e76865cee55e4d0e64ee4381135" as Hex;
const TX_CONTRACT = "0xba916475bc1da9e8d27c0c4c4439ded25364c28c" as Hex;
const TX_HEIGHT = 2090050n;

describe.runIf(live)("tachiTransport against the live signet daemon", () => {
  const client = createPublicClient({ transport: tachiTransport({ rpc: new TachiRpc() }) });

  test("chain id, height and block timestamps", async () => {
    expect(await client.getChainId()).toBe(TACHI_CHAIN_ID);
    const head = await client.getBlockNumber();
    expect(head).toBeGreaterThan(TX_HEIGHT);
    const b = await client.getBlock({ blockNumber: TX_HEIGHT });
    expect(b.number).toBe(TX_HEIGHT);
    expect(Number(b.timestamp)).toBeGreaterThan(1_790_000_000);
    expect(b.hash).toMatch(/^0x[0-9a-f]{64}$/);
  });

  test("eth_call and eth_getCode on a deployed contract", async () => {
    const count = await client.readContract({ address: COUNTER, abi: parseAbi(["function count() view returns (uint256)"]), functionName: "count" });
    expect(count).toBeGreaterThanOrEqual(1n);
    expect((await client.getCode({ address: COUNTER }))?.length).toBeGreaterThan(100);
    expect(await client.getCode({ address: `0x${"12".repeat(20)}` })).toBeUndefined();
  });

  test("a receipt, and the same log found again through eth_getLogs with the same position", async () => {
    const r = await client.getTransactionReceipt({ hash: TX });
    expect(r.status).toBe("success");
    expect(r.blockNumber).toBe(TX_HEIGHT);
    expect(r.logs).toHaveLength(1);
    const logs = await client.getLogs({ address: TX_CONTRACT, fromBlock: TX_HEIGHT - 3000n, toBlock: TX_HEIGHT + 10n });
    const same = logs.find((l) => l.transactionHash === TX);
    expect(same).toBeDefined();
    expect(same!.logIndex).toBe(r.logs[0]!.logIndex);
    expect(same!.topics).toEqual(r.logs[0]!.topics);
    // an OR-list on topic0 (filtered by the transport) and a topic that matches nothing
    const t0 = r.logs[0]!.topics[0]!;
    const orList = await client.request({ method: "eth_getLogs", params: [{ address: TX_CONTRACT, fromBlock: `0x${(TX_HEIGHT - 5n).toString(16)}`, toBlock: `0x${(TX_HEIGHT + 5n).toString(16)}`, topics: [[`0x${"ab".repeat(32)}`, t0]] }] });
    expect(orList.map((l) => l.transactionHash)).toContain(TX);
    const none = await client.request({ method: "eth_getLogs", params: [{ address: TX_CONTRACT, fromBlock: `0x${(TX_HEIGHT - 5n).toString(16)}`, toBlock: `0x${(TX_HEIGHT + 5n).toString(16)}`, topics: [`0x${"ab".repeat(32)}`] }] });
    expect(none).toHaveLength(0);
  });

  test("an unknown receipt is null, not an error", async () => {
    expect(await client.request({ method: "eth_getTransactionReceipt", params: [`0x${"ab".repeat(32)}`] })).toBeNull();
  });

  test("a reverting call surfaces as a revert, and value is refused", async () => {
    await expect(client.call({ to: COUNTER, data: "0xdeadbeef" })).rejects.toThrow(/revert/i);
    await expect(client.call({ to: COUNTER, data: "0x06661abd", value: 1n })).rejects.toThrow(/native BTC/);
  });

  test("a deploy can be simulated (the gas oracle the deploy script uses)", async () => {
    const gas = await client.estimateGas({ data: "0x6080604052348015600e575f5ffd5b50603e80601a5f395ff3fe60806040525f5ffdfea164736f6c6343000821000a" });
    expect(gas).toBeGreaterThan(21_000n);
  });
});
