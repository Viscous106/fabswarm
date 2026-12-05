// The opt-in Permit2 posting path of TachiJobBoard, end to end on a local anvil: the committed Tachi artifacts
// (FabToken, the vendored Permit2 SignatureTransfer, JobBoardTokenViews, JobBoardToken) are deployed, the client signs
// one Permit2 transfer with viem, and a relayer submits it. No Tachi daemon and no funds are involved.
import { ANVIL_KEYS, startAnvil, testClients, type Anvil } from "@fabswarm/adapter-evm/testing";
import { encodeDeployData, http, zeroAddress, type Abi, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { fabTokenAbi, fabTokenBytecode, jobBoardTokenAbi, jobBoardTokenBytecode, jobBoardTokenViewsAbi, jobBoardTokenViewsBytecode, signatureTransferAbi, signatureTransferBytecode, tokenBoardAbi } from "../src/artifacts.ts";
import { TachiJobBoard, type TachiBoardConfig } from "../src/board.ts";
import { postJobPermit2TypedData, randomPermit2Nonce } from "../src/permit2.ts";

const deployer = privateKeyToAccount(ANVIL_KEYS[0]!);
const client = privateKeyToAccount(ANVIL_KEYS[1]!);
const relayer = privateKeyToAccount(ANVIL_KEYS[2]!);
const lower = (a: string) => a.toLowerCase() as Address;
const DRAFT = `0x${"aa".repeat(32)}` as Hex;
const RULES = `0x${"bb".repeat(32)}` as Hex;
const BOUNTY = 300_000_000;

let anvil: Anvil;
let c: ReturnType<typeof testClients>;
let token: Address;
let permit2: Address;
let views: Address;

async function deploy(abi: Abi, bytecode: Hex, args: readonly unknown[] = []): Promise<{ address: Address; block: bigint }> {
  const hash = await c.wallet.sendTransaction({ account: deployer, chain: c.wallet.chain, data: encodeDeployData({ abi, bytecode, args } as never) });
  const r = await c.public.waitForTransactionReceipt({ hash });
  if (r.status !== "success" || !r.contractAddress) throw new Error(`deploy failed: ${hash}`);
  return { address: r.contractAddress, block: r.blockNumber };
}

async function balance(who: Address): Promise<bigint> {
  return (await c.public.readContract({ address: token, abi: fabTokenAbi, functionName: "balanceOf", args: [who] })) as bigint;
}

async function allowance(owner: Address, spender: Address): Promise<bigint> {
  return (await c.public.readContract({ address: token, abi: fabTokenAbi, functionName: "allowance", args: [owner, spender] })) as bigint;
}

async function deadlines() {
  const now = Number((await c.public.getBlock()).timestamp);
  return { now, commitDl: now + 600, revealDl: now + 1200, scoreDl: now + 1800 };
}

// A fresh board (so jobs and allowances from one test do not leak into another), with or without Permit2.
async function newBoard(withPermit2: boolean, extra: Partial<TachiBoardConfig> = {}) {
  const b = await deploy(jobBoardTokenAbi as Abi, jobBoardTokenBytecode, [deployer.address, token, views, withPermit2 ? permit2 : zeroAddress]);
  const board = new TachiJobBoard({
    transport: http(anvil.rpcUrl), rpcUrl: anvil.rpcUrl, chainId: c.public.chain!.id,
    board: b.address, token, actors: [lower(client.address), lower(relayer.address)], fromBlock: b.block, ...extra,
  });
  return { address: b.address, board };
}

beforeAll(async () => {
  anvil = await startAnvil();
  c = testClients(anvil.rpcUrl);
  token = (await deploy(fabTokenAbi as Abi, fabTokenBytecode)).address;
  permit2 = (await deploy(signatureTransferAbi as Abi, signatureTransferBytecode)).address;
  views = (await deploy(jobBoardTokenViewsAbi as Abi, jobBoardTokenViewsBytecode)).address;
  const hash = await c.wallet.writeContract({ address: token, abi: fabTokenAbi, functionName: "mint", args: [client.address, 10n * BigInt(BOUNTY)], account: deployer, chain: c.wallet.chain });
  await c.public.waitForTransactionReceipt({ hash });
}, 60_000);

afterAll(async () => anvil?.stop());

describe("TachiJobBoard with permit2 (opt-in)", () => {
  test("a relayer posts the client's job with one Permit2 signature; the board is never approved", async () => {
    const { address, board: tb } = await newBoard(true, { permit2: { address: permit2, signer: client, relayer: lower(relayer.address) } });
    const before = await balance(client.address);
    const d = await deadlines();
    const { jobId, txRef } = await tb.postJob({ client: lower(client.address), draftHash: DRAFT, rulesHash: RULES, bounty: BOUNTY, commitDl: d.commitDl, revealDl: d.revealDl, scoreDl: d.scoreDl });

    expect(jobId).toBe(1);
    const tx = await c.public.getTransaction({ hash: txRef as Hex });
    expect(lower(tx.from)).toBe(lower(relayer.address)); // the relayer sent (and paid for) the post
    expect(await balance(client.address)).toBe(before - BigInt(BOUNTY));
    expect(await balance(address)).toBe(BigInt(BOUNTY));
    expect(await allowance(client.address, address)).toBe(0n); // no approve to the board
    const job = await tb.getJob(jobId);
    expect(lower(job.client)).toBe(lower(client.address)); // the signer is the client, not the relayer
    expect(job.bounty).toBe(BOUNTY);
    expect(job.draftHash).toBe(DRAFT);
  });

  test("the typed data is the one the board checks: tampered terms or a reused nonce are refused by name", async () => {
    const { address } = await newBoard(true);
    const ap = await c.wallet.writeContract({ address: token, abi: fabTokenAbi, functionName: "approve", args: [permit2, 2n ** 256n - 1n], account: client, chain: c.wallet.chain });
    await c.public.waitForTransactionReceipt({ hash: ap });
    const d = await deadlines();
    const permit = { permitted: { token, amount: BigInt(BOUNTY) }, nonce: randomPermit2Nonce(), deadline: BigInt(d.now + 600) };
    const terms = { draftHash: DRAFT, rulesHash: RULES, commitDl: BigInt(d.commitDl), revealDl: BigInt(d.revealDl), scoreDl: BigInt(d.scoreDl), bounty: BigInt(BOUNTY) };
    const signature = await client.signTypedData(postJobPermit2TypedData({ permit2, chainId: c.public.chain!.id, board: address, permit, terms }));
    const abi = [...tokenBoardAbi, ...signatureTransferAbi.filter((x) => x.type === "error")] as Abi;
    const submit = (t: typeof terms) =>
      c.public.simulateContract({ address, abi, functionName: "postJobWithPermit2", args: [client.address, t.draftHash, t.rulesHash, t.commitDl, t.revealDl, t.scoreDl, t.bounty, permit, signature], account: relayer.address });
    const errorName = async (t: typeof terms) => {
      try {
        await submit(t);
        return "accepted";
      } catch (e) {
        return String((e as { walk: (f: (x: unknown) => boolean) => { data?: { errorName?: string } } | null }).walk((x) => !!(x as { data?: { errorName?: string } }).data?.errorName)?.data?.errorName);
      }
    };

    expect(await errorName({ ...terms, rulesHash: DRAFT })).toBe("InvalidSigner");
    expect(await errorName({ ...terms, scoreDl: terms.scoreDl + 1n })).toBe("InvalidSigner");
    expect(await errorName({ ...terms, bounty: terms.bounty - 1n })).toBe("InvalidSigner");

    const { request } = await submit(terms);
    const hash = await c.wallet.writeContract({ ...request, account: relayer, chain: c.wallet.chain } as never);
    expect((await c.public.waitForTransactionReceipt({ hash })).status).toBe("success");
    expect(await errorName(terms)).toBe("InvalidNonce");
  });

  test("postJob refuses a client the Permit2 signer is not", async () => {
    const { board: tb } = await newBoard(true, { permit2: { address: permit2, signer: relayer } });
    const d = await deadlines();
    await expect(tb.postJob({ client: lower(client.address), draftHash: DRAFT, rulesHash: RULES, bounty: BOUNTY, commitDl: d.commitDl, revealDl: d.revealDl, scoreDl: d.scoreDl })).rejects.toThrow(/NOT_SIGNER/);
  });

  test("without the permit2 option nothing changes: the client approves the board and calls postJob", async () => {
    const { address, board } = await newBoard(false);
    const d = await deadlines();
    const before = await balance(client.address);
    const { jobId, txRef } = await board.postJob({ client: lower(client.address), draftHash: DRAFT, rulesHash: RULES, bounty: BOUNTY, commitDl: d.commitDl, revealDl: d.revealDl, scoreDl: d.scoreDl });
    expect(jobId).toBe(1);
    const tx = await c.public.getTransaction({ hash: txRef as Hex });
    expect(lower(tx.from)).toBe(lower(client.address));
    expect(await allowance(client.address, address)).toBeGreaterThan(0n); // the old approve path ran
    expect(await balance(client.address)).toBe(before - BigInt(BOUNTY));
    expect(lower((await board.getJob(jobId)).client)).toBe(lower(client.address));
  });
});
