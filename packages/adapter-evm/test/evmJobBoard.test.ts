// EvmJobBoard behaviour that only exists on a chain: locally signed transactions (the production path), signer
// selection, the on-chain commitment, event cursors and log paging.
import { commitment, RemoteError, type Address, type Hex } from "@fabswarm/core";
import { keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { jobBoardAbi } from "../src/abi.ts";
import { JsonRpcEventSource, SEQ_PER_BLOCK } from "../src/events.ts";
import { EvmJobBoard } from "../src/jobBoard.ts";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "../src/testing.ts";

const [owner, client, designer, verifier] = ANVIL_KEYS.map((k) => privateKeyToAccount(k));
const H = (b: string) => `0x${b.repeat(32)}` as Hex;

let anvil: Anvil;
let c: ReturnType<typeof testClients>;
beforeAll(async () => {
  anvil = await startAnvil();
  c = testClients(anvil.rpcUrl);
  await c.test.setBlockTimestampInterval({ interval: 1 });
});
afterAll(async () => anvil?.stop());

async function fresh(extra: Partial<ConstructorParameters<typeof EvmJobBoard>[0]> = {}) {
  const d = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner!, verifier: verifier!.address });
  const board = new EvmJobBoard({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, contractAddress: d.address, fromBlock: d.blockNumber, accounts: [client!, designer!, verifier!], ...extra });
  const t0 = Number((await c.public.getBlock()).timestamp);
  const setTime = async (t: number) => {
    await c.test.setNextBlockTimestamp({ timestamp: BigInt(t) });
    await c.test.mine({ blocks: 1 });
  };
  return { board, t0, setTime, ...d };
}

const lower = (a: Address) => a.toLowerCase() as Address;

describe("EvmJobBoard with locally signed transactions (private keys, eth_sendRawTransaction)", () => {
  test("a full cycle pays the winner exactly the bounty (native units: 1 port unit = 1 wei on chain 31337)", async () => {
    const { board, t0, setTime, address } = await fresh();
    const bounty = 123_456_789;
    const { jobId } = await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty, commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300 });
    expect(await c.public.getBalance({ address })).toBe(BigInt(bounty));
    await board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });
    await setTime(t0 + 150);
    await board.reveal({ jobId, designer: designer!.address, layoutHash: H("11"), salt: H("01") });
    await board.postScore({ jobId, designer: designer!.address, pass: true, areaMm2: 812, reportHash: H("33"), verifier: verifier!.address });
    await setTime(t0 + 300);
    const before = await c.public.getBalance({ address: designer!.address });
    const { winner, txRef } = await board.finalize({ jobId, caller: client!.address });
    expect(winner).toBe(lower(designer!.address)); // addresses come back lower-case, like LocalJobBoard's
    expect(txRef).toMatch(/^0x[0-9a-f]{64}$/);
    expect((await c.public.getBalance({ address: designer!.address })) - before).toBe(BigInt(bounty));
    expect(await c.public.getBalance({ address })).toBe(0n);
    expect(await board.getJob(jobId)).toMatchObject({ jobId, bounty, client: lower(client!.address), state: "Finalized", winner: lower(designer!.address) });
  });

  test("acting as an address with no configured key is NO_SIGNER, and nothing is sent", async () => {
    const { board, t0 } = await fresh();
    const stranger = "0x00000000000000000000000000000000000000c7" as Address;
    const head = await c.public.getBlockNumber();
    const err = await board.postJob({ client: stranger, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1, commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RemoteError);
    expect(err).toMatchObject({ code: "NO_SIGNER", status: 400 });
    expect(await c.public.getBlockNumber()).toBe(head);
  });

  test("a single privateKey config signs as that key", async () => {
    const d = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner!, verifier: verifier!.address });
    const board = new EvmJobBoard({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, contractAddress: d.address, fromBlock: d.blockNumber, privateKey: ANVIL_KEYS[1]! });
    const t0 = Number((await c.public.getBlock()).timestamp);
    const { jobId } = await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 5, commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300 });
    expect((await board.getJob(jobId)).client).toBe(lower(client!.address));
  });
});

describe("a transaction that passes simulation but reverts when mined", () => {
  test("two callers finalizing in the same block: one wins, the other gets SETTLED with its tx hash", async () => {
    const { t0, setTime, address, blockNumber } = await fresh();
    const board = new EvmJobBoard({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, contractAddress: address, fromBlock: blockNumber, accounts: [client!, designer!, verifier!], pollingInterval: 50 });
    const { jobId } = await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 9, commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300 });
    await board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });
    await setTime(t0 + 150);
    await board.reveal({ jobId, designer: designer!.address, layoutHash: H("11"), salt: H("01") });
    await board.postScore({ jobId, designer: designer!.address, pass: true, areaMm2: 1, reportHash: H("33"), verifier: verifier!.address });
    await setTime(t0 + 300);
    await c.test.setAutomine(false);
    try {
      const a = board.finalize({ jobId, caller: client!.address }).then((r) => ({ ok: r }), (e: unknown) => ({ err: e }));
      const b = board.finalize({ jobId, caller: designer!.address }).then((r) => ({ ok: r }), (e: unknown) => ({ err: e }));
      while ((await c.test.getTxpoolStatus()).pending < 2) await new Promise((r) => setTimeout(r, 20));
      await c.test.mine({ blocks: 1 });
      const results = await Promise.all([a, b]);
      const oks = results.filter((r) => "ok" in r);
      const errs = results.flatMap((r) => ("err" in r ? [r.err] : []));
      expect(oks).toHaveLength(1);
      expect(errs).toHaveLength(1);
      expect(errs[0]).toBeInstanceOf(RemoteError);
      expect(errs[0]).toMatchObject({ code: "SETTLED", status: 409, txHash: expect.stringMatching(/^0x[0-9a-f]{64}$/) });
    } finally {
      await c.test.setAutomine(true);
    }
    expect(await c.public.getBalance({ address })).toBe(0n);
  });
});

describe("the contract's commitment equals packages/core commitment()", () => {
  test("for the shared vector and for random inputs", async () => {
    const { address } = await fresh();
    const read = (j: number, d: Address, l: Hex, s: Hex) => c.public.readContract({ address, abi: jobBoardAbi, functionName: "commitmentOf", args: [BigInt(j), d, l, s] });
    const dead = "0x000000000000000000000000000000000000dEaD" as Address;
    expect(await read(7, dead, H("11"), H("22"))).toBe("0x36e8b463f35d59dfcd8f408e4eae9a37564665f1180035dfb0f7b04d2b37fe64");
    for (let i = 0; i < 8; i++) {
      const r = (k: string) => keccak256(toHex(`${k}${i}`));
      const d = `0x${r("d").slice(2, 42)}` as Address;
      const jobId = 1 + i * 997_123;
      expect(await read(jobId, d, r("l"), r("s"))).toBe(commitment(jobId, d, r("l"), r("s")));
    }
  });
});

describe("events from eth_getLogs", () => {
  test("seq is block * 10^7 + log index, increasing; ts is the block time; paging by block range changes nothing", async () => {
    const { board, t0, address, blockNumber } = await fresh();
    for (let i = 0; i < 3; i++) {
      await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1 + i, commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300 });
    }
    const all = await board.events(0);
    expect(all.map((e) => e.jobId)).toEqual([1, 2, 3]);
    for (const e of all) {
      const tx = await c.public.getTransactionReceipt({ hash: e.data.txRef as Hex });
      const log = tx.logs[0]!;
      expect(e.seq).toBe(Number(log.blockNumber) * SEQ_PER_BLOCK + log.logIndex);
      expect(e.ts).toBe(Number((await c.public.getBlock({ blockNumber: log.blockNumber })).timestamp));
    }
    const paged = new EvmJobBoard({
      rpcUrl: anvil.rpcUrl,
      chainId: ANVIL_CHAIN_ID,
      contractAddress: address,
      events: new JsonRpcEventSource({ client: c.public, address, fromBlock: blockNumber, maxBlockRange: 1n }),
    });
    expect(await paged.events(0)).toEqual(all);
    expect(await paged.events(all[0]!.seq)).toEqual(all.slice(1));
  });

  test("getJob keeps only its own job's events even from a source that ignores the job filter", async () => {
    const { board, t0, address, blockNumber } = await fresh();
    for (let i = 0; i < 2; i++) {
      const { jobId } = await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1, commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300 });
      await board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });
    }
    const inner = new JsonRpcEventSource({ client: c.public, address, fromBlock: blockNumber });
    const sloppy = new EvmJobBoard({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, contractAddress: address, events: { logs: (q) => inner.logs({ since: q.since }) } });
    expect((await sloppy.getJob(1)).commits).toEqual([lower(designer!.address)]);
    expect((await sloppy.getJob(2)).commits).toEqual([lower(designer!.address)]);
  });

  test("listJobs is newest first", async () => {
    const { board, t0 } = await fresh();
    for (let i = 0; i < 3; i++) {
      await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1 + i, commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300 });
    }
    expect((await board.listJobs()).map((j) => [j.jobId, j.bounty])).toEqual([[3, 3], [2, 2], [1, 1]]);
  });
});
