// Hedera's REAL unit split is asymmetric: the JSON-RPC relay speaks weibars (10^10 per tinybar) in a transaction's value, the
// contract sees tinybars (1 per unit) in events and storage. Anvil cannot model that (every anvil run is symmetric), so a
// swapped conversion (fromRpcValue on a contract amount, or the reverse) passes every anvil test and breaks only on Hedera,
// after real HBAR is in the contract. These tests decode MOCKED asymmetric values with HEDERA_UNITS.
import { HEDERA_UNITS, jobBoardAbi } from "@fabswarm/adapter-evm";
import { canonicalBytes } from "@fabswarm/core";
import { encodeAbiParameters, encodeEventTopics, toHex, type Address, type Hex } from "viem";
import { describe, expect, test } from "vitest";
import { deriveItems, type ChainLog, type MemoTransfer } from "../src/chain/derive.ts";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3" as Address;
const CLIENT = "0x00000000000000000000000000000000000000c1" as Address;
const WINNER = "0x00000000000000000000000000000000000000d3" as Address;
const MILL = "0x00000000000000000000000000000000000000a1" as Address;
const H = (b: string) => `0x${b.repeat(32)}` as Hex;
const BOUNTY = 300_000_000n; // 3 HBAR in tinybars: what the CONTRACT holds and emits
const PRINT = 54_420_000; // 0.5442 HBAR in tinybars
const WEI = 10n ** 10n; // weibars per tinybar: what the RELAY puts in a transaction's value

function eventLog(eventName: "JobPosted" | "Finalized" | "PayoutDeferred" | "Withdrawn", args: Record<string, unknown>, logIndex: number): ChainLog {
  const item = jobBoardAbi.find((x) => x.type === "event" && x.name === eventName) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const topics = encodeEventTopics({ abi: jobBoardAbi, eventName, args } as never) as Hex[];
  const data = encodeAbiParameters(item.inputs.filter((i) => !i.indexed) as never, item.inputs.filter((i) => !i.indexed).map((i) => args[i.name]) as never);
  return { blockNumber: 10n, transactionIndex: 0, logIndex, transactionHash: H("aa"), topics, data };
}

const logs: ChainLog[] = [
  eventLog("JobPosted", { jobId: 1n, client: CLIENT, bounty: BOUNTY, draftHash: H("d1"), rulesHash: H("d2"), commitDl: 1n, revealDl: 2n, scoreDl: 3n }, 0),
  eventLog("Finalized", { jobId: 1n, winner: WINNER, bounty: BOUNTY, caller: CLIENT }, 1),
  eventLog("PayoutDeferred", { jobId: 2n, to: WINNER, amount: BOUNTY }, 2),
  eventLog("Withdrawn", { to: WINNER, amount: BOUNTY }, 3),
];
const memoInput = toHex(canonicalBytes({ jobId: 1, quoteHash: H("ab") }));
const transfers: MemoTransfer[] = [{ blockNumber: 10n, transactionIndex: 1, hash: H("bb"), from: CLIENT, to: MILL, value: BigInt(PRINT) * WEI, input: memoInput }];

describe("the indexer's derivation with Hedera's asymmetric units (rpc 10^10, contract 1)", () => {
  const items = () => deriveItems({ contract: CONTRACT, units: HEDERA_UNITS, logs, transfers, payees: new Set([MILL]), blockTs: () => 1000 });
  const payment = (reason: string) => items().find((i) => i.type === "Payment" && i.data.reason === reason);

  test("contract event amounts are tinybars (bounty, award, deferred payout, withdrawal)", () => {
    expect(payment("bounty")?.data.amount).toBe(300_000_000);
    expect(payment("award")?.data.amount).toBe(300_000_000);
    expect(payment("payout-deferred")?.data.amount).toBe(300_000_000);
    expect(payment("withdrawal")?.data.amount).toBe(300_000_000);
    expect(items().find((i) => i.type === "JobPosted")?.data.bounty).toBe(300_000_000);
  });

  test("a memo transfer's tx.value is weibars: 54,420,000 tinybars arrive as 54,420,000 * 10^10", () => {
    expect(payment("402-payment")?.data.amount).toBe(PRINT);
  });

  test("a transfer whose value is a contract-sized number (not a multiple of 10^10 weibars) is skipped, not mis-priced", () => {
    const warned: string[] = [];
    const bad = deriveItems({ contract: CONTRACT, units: HEDERA_UNITS, logs: [], transfers: [{ ...transfers[0]!, value: BigInt(PRINT) }], payees: new Set([MILL]), blockTs: () => 1000, warn: (l) => warned.push(l) });
    expect(bad).toEqual([]);
    expect(warned).toHaveLength(1);
  });
});
