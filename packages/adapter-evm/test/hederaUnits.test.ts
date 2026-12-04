// EvmJobBoard's and toBoardEvent's amount decoding with Hedera's ASYMMETRIC units (rpc 10^10, contract 1), on mocked chain
// answers. Anvil cannot model the split, so a swapped conversion (fromRpcValue where the contract's amount is meant) passes
// every anvil run and breaks only on Hedera. The mocked contract says 300,000,000 (tinybars); a swap would read it as 0.03.
import { custom, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, type Address, type Hex } from "viem";
import { describe, expect, test } from "vitest";
import { jobBoardAbi } from "../src/abi.ts";
import { toBoardEvent, type RawLog } from "../src/events.ts";
import { EvmJobBoard } from "../src/jobBoard.ts";
import { HEDERA_UNITS } from "../src/units.ts";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3" as Address;
const CLIENT = "0x00000000000000000000000000000000000000c1" as Address;
const WINNER = "0x00000000000000000000000000000000000000d3" as Address;
const H = (b: string) => `0x${b.repeat(32)}` as Hex;
const BOUNTY = 300_000_000n; // tinybars, as the contract stores and emits it

function raw(eventName: "JobPosted" | "Finalized", args: Record<string, unknown>, seq: number): RawLog {
  const item = jobBoardAbi.find((x) => x.type === "event" && x.name === eventName) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const nonIndexed = item.inputs.filter((i) => !i.indexed);
  return {
    seq, ts: 1000, txRef: H("aa"),
    topics: encodeEventTopics({ abi: jobBoardAbi, eventName, args } as never) as Hex[],
    data: encodeAbiParameters(nonIndexed as never, nonIndexed.map((i) => args[i.name]) as never),
  };
}
const posted = raw("JobPosted", { jobId: 1n, client: CLIENT, bounty: BOUNTY, draftHash: H("d1"), rulesHash: H("d2"), commitDl: 1n, revealDl: 2n, scoreDl: 3n }, 1);
const finalized = raw("Finalized", { jobId: 1n, winner: WINNER, bounty: BOUNTY, caller: CLIENT }, 2);

describe("toBoardEvent with Hedera units", () => {
  test("contract amounts in events are tinybars", () => {
    expect(toBoardEvent(posted, HEDERA_UNITS)?.data.bounty).toBe(300_000_000);
    expect(toBoardEvent(finalized, HEDERA_UNITS)?.data.bounty).toBe(300_000_000);
  });
});

describe("EvmJobBoard.getJob with Hedera units on a mocked node", () => {
  const stored = {
    client: CLIENT, commitDl: 1n, revealDl: 2n, scoreDl: 3n, revealCount: 0, bestArea: 0, bestOrder: 0, best: "0x0000000000000000000000000000000000000000" as Address,
    settled: 0, bounty: BOUNTY, draftHash: H("d1"), rulesHash: H("d2"),
  };
  const transport = custom({
    async request({ method }) {
      if (method === "eth_call") return encodeFunctionResult({ abi: jobBoardAbi, functionName: "getJob", result: stored } as never);
      if (method === "eth_chainId") return "0x128";
      throw new Error(`unexpected ${method}`);
    },
  }, { retryCount: 0 });
  const board = new EvmJobBoard({
    rpcUrl: "http://127.0.0.1:1", chainId: 296, transport, units: HEDERA_UNITS, contractAddress: CONTRACT, now: () => 0,
    events: { logs: async () => [posted] },
  });

  test("the stored bounty (tinybars inside the contract) comes back as 300,000,000 port units, and so does the JobPosted event", async () => {
    const job = await board.getJob(1);
    expect(job.bounty).toBe(300_000_000);
    const evs = await board.events(0);
    expect(evs[0]?.data.bounty).toBe(300_000_000);
  });
});
