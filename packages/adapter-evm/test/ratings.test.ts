// EvmRatings against the real Ratings contract (deployed from the generated artifact) next to a real JobBoard on anvil.
import { commitment, type Address, type Hex } from "@fabswarm/core";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { makeClients } from "../src/clients.ts";
import { EvmJobBoard } from "../src/jobBoard.ts";
import { EvmRatings, ratingsDeployData } from "../src/ratings.ts";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "../src/testing.ts";

const [owner, client, designer, verifier] = ANVIL_KEYS.map((k) => privateKeyToAccount(k));
const mill = { address: "0x00000000000000000000000000000000000000a1" as Address };
const H = (b: string) => `0x${b.repeat(32)}` as Hex;
const lower = (a: Address) => a.toLowerCase() as Address;

let anvil: Anvil;
let c: ReturnType<typeof testClients>;
beforeAll(async () => {
  anvil = await startAnvil();
  c = testClients(anvil.rpcUrl);
  await c.test.setBlockTimestampInterval({ interval: 1 });
});
afterAll(async () => anvil?.stop());

async function setup() {
  const d = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner!, verifier: verifier!.address });
  const board = new EvmJobBoard({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, contractAddress: d.address, fromBlock: d.blockNumber, accounts: [client!, designer!, verifier!] });
  const hash = await c.wallet.sendTransaction({ account: owner!, data: ratingsDeployData(d.address), chain: c.wallet.chain });
  const r = await c.public.waitForTransactionReceipt({ hash });
  const ratings = new EvmRatings({ clients: makeClients({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, accounts: [client!, designer!] }), address: r.contractAddress! });
  const t0 = Number((await c.public.getBlock()).timestamp);
  const setTime = async (t: number) => {
    await c.test.setNextBlockTimestamp({ timestamp: BigInt(t) });
    await c.test.mine({ blocks: 1 });
  };
  const { jobId } = await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300 });
  await board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });
  await setTime(t0 + 150);
  await board.reveal({ jobId, designer: designer!.address, layoutHash: H("11"), salt: H("01") });
  await board.postScore({ jobId, designer: designer!.address, pass: true, areaMm2: 812, reportHash: H("33"), verifier: verifier!.address });
  return { board, ratings, jobId, finalize: async () => { await setTime(t0 + 300); await board.finalize({ jobId, caller: client!.address }); } };
}

describe("EvmRatings", () => {
  test("refuses before finalize (nothing sent), then the client rates the winner and the mill; scores read back", async () => {
    const { ratings, jobId, finalize } = await setup();
    await expect(ratings.rate({ from: client!.address, jobId, subject: designer!.address, role: "designer", score: 5 })).rejects.toMatchObject({ code: "NOT_FINALIZED" });
    await finalize();
    const tx = await ratings.rate({ from: client!.address, jobId, subject: designer!.address, role: "designer", score: 5 });
    expect(tx).toMatch(/^0x[0-9a-f]{64}$/);
    await ratings.rate({ from: client!.address, jobId, subject: mill.address, role: "manufacturer", score: 4 });
    expect(await ratings.scoreOf(designer!.address, "designer")).toEqual({ count: 1, sum: 5, weight: 1000n, weightedSum: 5000n });
    expect(await ratings.scoreOf(mill.address, "manufacturer")).toEqual({ count: 1, sum: 4, weight: 1000n, weightedSum: 4000n });
    expect(await ratings.ratedSubject(jobId, "manufacturer")).toBe(lower(mill.address));
    await expect(ratings.rate({ from: client!.address, jobId, subject: mill.address, role: "manufacturer", score: 1 })).rejects.toMatchObject({ code: "ALREADY_RATED" });
  });

  test("only the client may rate: the designer rating itself is NOT_CLIENT; a bad score never reaches the chain", async () => {
    const { ratings, jobId, finalize } = await setup();
    await finalize();
    await expect(ratings.rate({ from: designer!.address, jobId, subject: designer!.address, role: "designer", score: 5 })).rejects.toMatchObject({ code: "NOT_CLIENT" });
    await expect(ratings.rate({ from: client!.address, jobId, subject: mill.address, role: "manufacturer", score: 9 })).rejects.toMatchObject({ code: "BAD_SCORE" });
    expect((await ratings.scoreOf(designer!.address, "designer")).count).toBe(0);
  });
});
