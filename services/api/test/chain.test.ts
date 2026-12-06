// Chain mode (PCBX_CHAIN_RPC_URL + PCBX_JOBBOARD_ADDRESS): the API indexes the JobBoard contract on a spawned anvil
// into its own event log (board events plus derived Payment events, in chain order, once), reads jobs from the
// chain, and refuses every job-board and ledger write with 409 CHAIN_MODE.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChainPayments, EvmJobBoard, jobBoardAbi, paymentMemo, type Units } from "@fabswarm/adapter-evm";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "@fabswarm/adapter-evm/testing";
import { commitment, hashJson, quoteLogDigest, type Address, type BoardEvent, type Hex, type PaymentRequirements } from "@fabswarm/core";
import { custom, stringToHex, toFunctionSelector, type Transport } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createChainMode, type ChainModeOptions } from "../src/chain/mode.ts";
import { openDb, type Db } from "../src/db.ts";
import { LocalLedger } from "../src/ledger.ts";
import { LocalRegistry } from "../src/registry.ts";
import { OPERATOR } from "../src/testing.ts";

// 1 port unit (tinybar) = 10^10 wei both in a transaction's value and inside the contract, as in the chain e2e: a
// missing conversion anywhere shows up as a wrong amount.
const UNITS: Units = Object.freeze({ rpcPerUnit: 10n ** 10n, contractPerUnit: 10n ** 10n });
const [owner, client, designer, verifier] = ANVIL_KEYS.map((k) => privateKeyToAccount(k));
const mfrKey = generatePrivateKey();
const mfr = privateKeyToAccount(mfrKey);
const H = (b: string) => `0x${b.repeat(32)}` as Hex;
const lower = (a: string) => a.toLowerCase() as Address;

const dirs: string[] = [];
let anvil: Anvil;
let c: ReturnType<typeof testClients>;

beforeAll(async () => {
  anvil = await startAnvil(); // the contract is compiled once for the suite by test/globalSetup.ts
  c = testClients(anvil.rpcUrl);
  await c.test.setBlockTimestampInterval({ interval: 1 });
  await c.test.setBalance({ address: mfr.address, value: 10n ** 21n });
}, 120_000);
afterAll(async () => {
  await anvil?.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// A fresh contract with the four actors' boards and payments (each signs with its own key).
async function market() {
  const d = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner!, verifier: verifier!.address });
  const chain = { rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, units: UNITS, pollingInterval: 20 };
  const board = new EvmJobBoard({ ...chain, contractAddress: d.address, fromBlock: d.blockNumber, accounts: [client!, designer!, verifier!, mfr] });
  const pay = new ChainPayments({ ...chain, privateKey: ANVIL_KEYS[1]! });
  const t0 = Number((await c.public.getBlock()).timestamp);
  const setTime = async (t: number) => {
    await c.test.setNextBlockTimestamp({ timestamp: BigInt(t) });
    await c.test.mine({ blocks: 1 });
  };
  return { ...d, board, pay, t0, setTime };
}

// The API in chain mode on its own database, with an injectable transport (lagging or failing relays). Its registry lists
// the manufacturer `mill.fabswarm.eth` (account: `mfr`, or `payee`; null: nobody is registered) and the verifier's account:
// the payees a memo transfer may be labelled a quote payment for.
function chainApi(m: { address: Address; blockNumber: bigint }, o: Partial<ChainModeOptions> & { db?: Db; payee?: Address | null } = {}) {
  const { payee = mfr.address, ...modeOptions } = o;
  const root = o.names?.root ?? "fabswarm.eth";
  const verifierName = o.names?.verifier ?? `verifier.${root}`;
  const db = o.db ?? openDb(":memory:");
  const lines: string[] = [];
  const mode = createChainMode({
    db, rpcUrl: anvil.rpcUrl, contract: m.address, chainId: ANVIL_CHAIN_ID, units: UNITS, startBlock: m.blockNumber, log: (l) => lines.push(l), ...modeOptions,
  });
  const registry = new LocalRegistry(db);
  if (payee) {
    registry.setText(root, "eth.fabswarm.manufacturers", JSON.stringify([`mill.${root}`]));
    registry.setText(`mill.${root}`, "eth.fabswarm.hedera-account", payee);
    registry.setText(verifierName, "eth.fabswarm.hedera-account", verifier!.address);
  }
  const app = createApp({ db, ledger: new LocalLedger(db), registry, board: mode.board, faucet: true, operatorToken: OPERATOR, chain: mode });
  const json = (path: string, body: unknown, method = "POST", headers: Record<string, string> = {}) =>
    app.request(path, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const events = async (): Promise<BoardEvent[]> => (await (await app.request("/events?since=0")).json()) as BoardEvent[];
  return { db, mode, app, json, events, lines, registry };
}

const quote = (jobId: number, amount: string, payTo: Address = mfr.address): PaymentRequirements => ({
  scheme: "exact", network: `chain:${ANVIL_CHAIN_ID}`, asset: "ETH", amount, payTo, maxTimeoutSeconds: 60, extra: { jobId },
});

// One whole job on the chain: post, commit, reveal, score, a quote paid with the memo, finalize, print, done. Noise
// in between that must NOT become a Payment: a plain transfer, calldata that is not a canonical memo, and a memo
// transaction that reverted.
async function lifecycle(m: Awaited<ReturnType<typeof market>>, bounty = 500_000_000) {
  const { board, pay, t0, setTime } = m;
  const posted = await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty, commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300 });
  const { jobId } = posted;
  const committed = await board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });
  const send = async (p: { to: Address; value: bigint; data?: Hex; gas?: bigint }) => {
    const hash = await c.wallet.sendTransaction({ account: client!, chain: c.wallet.chain, ...p });
    return c.public.waitForTransactionReceipt({ hash });
  };
  await send({ to: mfr.address, value: 7n * UNITS.rpcPerUnit }); // no calldata
  await send({ to: mfr.address, value: 7n * UNITS.rpcPerUnit, data: stringToHex(`{"jobId":${jobId},"quoteHash":"0x12"}`) }); // not a memo
  await send({ to: mfr.address, value: 7n * UNITS.rpcPerUnit, data: stringToHex(`{ "quoteHash": "${H("cd")}", "jobId": ${jobId} }`) }); // not canonical
  const reverted = await send({ to: m.address, value: 7n * UNITS.rpcPerUnit, data: paymentMemo(quote(jobId, "7")), gas: 100_000n }); // the contract refuses value
  expect(reverted.status).toBe("reverted");
  await setTime(t0 + 150);
  const revealed = await board.reveal({ jobId, designer: designer!.address, layoutHash: H("11"), salt: H("01") });
  const scored = await board.postScore({ jobId, designer: designer!.address, pass: true, areaMm2: 812, reportHash: H("33"), verifier: verifier!.address });
  const req = quote(jobId, "12345678");
  const { paymentRef } = await pay.pay(req, client!.address);
  await setTime(t0 + 300);
  const fin = await board.finalize({ jobId, caller: client!.address });
  const printing = await board.markPrinting({ jobId, manufacturer: mfr.address, paymentRef });
  const done = await board.markDone({ jobId, manufacturer: mfr.address, photoHash: H("44") });
  return { jobId, bounty, req, paymentRef, tx: { posted: posted.txRef, committed: committed.txRef, revealed: revealed.txRef, scored: scored.txRef, fin: fin.txRef, printing: printing.txRef, done: done.txRef } };
}

describe("the indexer ingests a job's whole life from the chain", () => {
  test("board events in the local board's shapes, each with its txRef, plus Payment events derived from the chain, in chain order", async () => {
    const m = await market();
    const job = await lifecycle(m);
    const api = chainApi(m);
    expect(await api.mode.indexer.sync()).toBe(10);
    const events = await api.events();
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(events.map((e) => (e.type === "Payment" ? `Payment:${e.data.reason}` : e.type))).toEqual([
      "JobPosted", "Payment:bounty", "Committed", "Revealed", "Scored", "Payment:402-payment", "Finalized", "Payment:award", "PrintStarted", "PrintDone",
    ]);
    expect(events.every((e) => e.jobId === job.jobId)).toBe(true);
    const contract = lower(m.address);
    const { t0 } = m;
    expect(events.map((e) => e.data)).toEqual([
      { client: lower(client!.address), bounty: job.bounty, draftHash: H("aa"), rulesHash: H("bb"), commitDl: t0 + 100, revealDl: t0 + 200, scoreDl: t0 + 300, txRef: job.tx.posted },
      { txId: job.tx.posted, txRef: job.tx.posted, from: lower(client!.address), to: contract, amount: job.bounty, reason: "bounty", memo: { jobId: job.jobId } },
      { designer: lower(designer!.address), commitment: commitment(job.jobId, designer!.address, H("11"), H("01")), txRef: job.tx.committed },
      { designer: lower(designer!.address), layoutHash: H("11"), order: 1, txRef: job.tx.revealed },
      { designer: lower(designer!.address), pass: true, areaMm2: 812, reportHash: H("33"), txRef: job.tx.scored },
      {
        txId: job.paymentRef, txRef: job.paymentRef, from: lower(client!.address), to: lower(mfr.address), amount: 12_345_678, reason: "402-payment",
        memo: { jobId: job.jobId, quoteHash: hashJson(job.req) },
      },
      { winner: lower(designer!.address), bounty: job.bounty, caller: lower(client!.address), txRef: job.tx.fin },
      { txId: job.tx.fin, txRef: job.tx.fin, from: contract, to: lower(designer!.address), amount: job.bounty, reason: "award", memo: { jobId: job.jobId } },
      { manufacturer: lower(mfr.address), paymentRef: job.paymentRef, txRef: job.tx.printing },
      { manufacturer: lower(mfr.address), photoHash: H("44"), txRef: job.tx.done },
    ]);
    // ts is the block's timestamp, not the time the indexer ran.
    const blockTs = async (hash: Hex) => Number((await c.public.getBlock({ blockNumber: (await c.public.getTransactionReceipt({ hash })).blockNumber })).timestamp);
    expect(events[0]!.ts).toBe(await blockTs(job.tx.posted));
    expect(events[5]!.ts).toBe(await blockTs(job.paymentRef as Hex));
    expect(events[7]!.ts).toBe(await blockTs(job.tx.fin));
  });

  test("a job nobody won derives a refund Payment from the contract back to the client", async () => {
    const m = await market();
    const { jobId, txRef } = await m.board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 300, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });
    await m.setTime(m.t0 + 300);
    const r = await m.board.refund({ jobId, caller: designer!.address });
    const api = chainApi(m);
    await api.mode.indexer.sync();
    const events = await api.events();
    expect(events.map((e) => (e.type === "Payment" ? `Payment:${e.data.reason}` : e.type))).toEqual(["JobPosted", "Payment:bounty", "Refunded", "Payment:refund"]);
    expect(events[0]!.data.txRef).toBe(txRef);
    expect(events[2]!.data).toEqual({ client: lower(client!.address), bounty: 300, caller: lower(designer!.address), txRef: r.txRef });
    expect(events[3]!.data).toEqual({ txId: r.txRef, txRef: r.txRef, from: lower(m.address), to: lower(client!.address), amount: 300, reason: "refund", memo: { jobId } });
  });

  test("a payout the winner refused is surfaced as a deferred Payment (held by the contract), and the later withdrawal as the Payment that reaches it", async () => {
    // The winner's address gets code that rejects plain value just before finalize, so the contract's push fails and
    // it credits `owed`; with the code removed again, the winner pulls it with withdraw().
    const m = await market();
    const winner = privateKeyToAccount(generatePrivateKey());
    const w = lower(winner.address);
    await c.test.setBalance({ address: winner.address, value: 10n ** 20n });
    const board = new EvmJobBoard({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, units: UNITS, contractAddress: m.address, fromBlock: m.blockNumber, accounts: [client!, verifier!, winner], pollingInterval: 20 });
    const { jobId } = await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 900, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });
    await board.commit({ jobId, designer: winner.address, commitment: commitment(jobId, winner.address, H("11"), H("01")) });
    await m.setTime(m.t0 + 150);
    await board.reveal({ jobId, designer: winner.address, layoutHash: H("11"), salt: H("01") });
    await board.postScore({ jobId, designer: winner.address, pass: true, areaMm2: 5, reportHash: H("33"), verifier: verifier!.address });
    await m.setTime(m.t0 + 300);
    await c.test.setCode({ address: winner.address, bytecode: "0x60006000fd" }); // PUSH1 0 PUSH1 0 REVERT
    const fin = await board.finalize({ jobId, caller: client!.address });
    await c.test.setCode({ address: winner.address, bytecode: "0x" });
    const wHash = await c.wallet.writeContract({ address: m.address, abi: jobBoardAbi, functionName: "withdraw", account: winner, chain: c.wallet.chain });
    expect((await c.public.waitForTransactionReceipt({ hash: wHash })).status).toBe("success");

    const api = chainApi(m);
    await api.mode.indexer.sync();
    const events = await api.events();
    const kinds = events.map((e) => (e.type === "Payment" ? `Payment:${e.data.reason}` : e.type));
    expect(kinds.slice(-3)).toEqual(["Finalized", "Payment:payout-deferred", "Payment:withdrawal"]);
    expect(kinds).not.toContain("Payment:award"); // nothing reached the winner at finalize
    const contract = lower(m.address);
    expect(events.at(-2)).toMatchObject({ jobId, data: { txId: fin.txRef, txRef: fin.txRef, from: contract, to: contract, amount: 900, reason: "payout-deferred", memo: { jobId, owedTo: w } } });
    expect(events.at(-1)).toMatchObject({ jobId: 0, data: { txId: wHash, txRef: wHash, from: contract, to: w, amount: 900, reason: "withdrawal", memo: null } });
  });
});

describe("with x402 payments (memoTransfers: false) no block is scanned for memo transfers", () => {
  // x402 payments are CryptoTransfers the facilitator submits, never a memo transfer: scanning every block for one costs a
  // request per block and got the API rate-limited by the public Hedera relay on a catch-up (Cloudflare 1015).
  test("only the blocks holding a contract log are read (for their timestamps); the board events are the same, no memo transfer is labelled", async () => {
    const m = await market();
    const job = await lifecycle(m);
    const full = chainApi(m);
    await full.mode.indexer.sync();
    const blocks: bigint[] = [];
    const spy: Transport = custom({
      async request({ method, params }) {
        if (method === "eth_getBlockByNumber") blocks.push(BigInt((params as [Hex])[0]));
        return rpc(method, params);
      },
    });
    const x402 = chainApi(m, { transport: spy, memoTransfers: false });
    expect(await x402.mode.indexer.sync()).toBe(9);
    const strip = (es: BoardEvent[]) => es.map(({ seq: _seq, ...e }) => e);
    expect(strip(await x402.events())).toEqual(strip((await full.events()).filter((e) => !(e.type === "Payment" && e.data.reason === "402-payment"))));
    const logBlocks = new Set((await c.public.getLogs({ address: m.address, fromBlock: m.blockNumber })).map((l) => l.blockNumber));
    expect(logBlocks.size).toBeGreaterThanOrEqual(Object.keys(job.tx).length); // the job's seven board calls, each in its own block
    expect(new Set(blocks)).toEqual(logBlocks);
    expect(blocks.length).toBe(logBlocks.size);
  });

  test("without the scan a poll covers up to 1000 blocks (the relay's eth_getLogs cap), not 200: a catch-up is 5x fewer requests", async () => {
    const m = await market();
    await c.test.mine({ blocks: 450 });
    const ranges: bigint[] = [];
    const spy: Transport = custom({
      async request({ method, params }) {
        if (method === "eth_getLogs") {
          const [f] = params as [{ fromBlock: Hex; toBlock: Hex }];
          ranges.push(BigInt(f.toBlock) - BigInt(f.fromBlock) + 1n);
        }
        return rpc(method, params);
      },
    });
    await chainApi(m, { transport: spy, memoTransfers: false }).mode.indexer.sync();
    expect(ranges).toHaveLength(1);
    expect(ranges[0]!).toBeGreaterThan(450n);
    ranges.length = 0;
    await chainApi(m, { transport: spy }).mode.indexer.sync(); // with the scan: 200 per poll, as before
    expect(ranges.length).toBeGreaterThanOrEqual(3);
    expect(ranges.every((r) => r <= 200n)).toBe(true);
  });
});

describe("ordering", () => {
  test("a memo payment and a board call mined in one block land in transaction order, whichever was found first", async () => {
    const m = await market();
    const { jobId } = await m.board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });
    await c.test.setAutomine(false);
    try {
      // tx 0 of the block: the memo payment (found by the block scan); tx 1: the commit (found by eth_getLogs).
      const payHash = await c.wallet.sendTransaction({ account: client!, chain: c.wallet.chain, to: mfr.address, value: 5n * UNITS.rpcPerUnit, data: paymentMemo(quote(jobId, "5")) });
      const commitHash = await c.wallet.writeContract({
        address: m.address, abi: jobBoardAbi, functionName: "commit", args: [BigInt(jobId), commitment(jobId, designer!.address, H("11"), H("01"))], account: designer!, chain: c.wallet.chain, gas: 200_000n,
      });
      await c.test.mine({ blocks: 1 });
      const [p, k] = await Promise.all([c.public.getTransactionReceipt({ hash: payHash }), c.public.getTransactionReceipt({ hash: commitHash })]);
      expect(p.blockNumber).toBe(k.blockNumber);
      expect(p.transactionIndex).toBeLessThan(k.transactionIndex);
    } finally {
      await c.test.setAutomine(true);
    }
    const api = chainApi(m);
    await api.mode.indexer.sync();
    const kinds = (await api.events()).map((e) => (e.type === "Payment" ? `Payment:${e.data.reason}` : e.type));
    expect(kinds).toEqual(["JobPosted", "Payment:bounty", "Payment:402-payment", "Committed"]);
  });

  test("a log the relay reports late (its block number is ahead of its log index) still lands, in order, with confirmations", async () => {
    const m = await market();
    // A relay that answers eth_getLogs without the newest block's logs, as a node whose log index lags its head.
    const lagging: Transport = custom({
      async request({ method, params }) {
        const out = await rpc(method, params);
        if (method !== "eth_getLogs") return out;
        const head = BigInt((await rpc("eth_blockNumber", [])) as Hex);
        return (out as { blockNumber: Hex }[]).filter((l) => BigInt(l.blockNumber) < head);
      },
    });
    const api = chainApi(m, { transport: lagging, confirmations: 1 });
    const { jobId } = await m.board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });
    await api.mode.indexer.sync();
    expect(await api.events()).toEqual([]); // the head block is not final yet
    await m.board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });
    await api.mode.indexer.sync();
    expect((await api.events()).map((e) => e.type)).toEqual(["JobPosted", "Payment"]);
    await c.test.mine({ blocks: 1 });
    await api.mode.indexer.sync();
    expect((await api.events()).map((e) => e.type)).toEqual(["JobPosted", "Payment", "Committed"]);
  });
});

async function rpc(method: string, params: unknown): Promise<unknown> {
  const r = await fetch(anvil.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = (await r.json()) as { result?: unknown; error?: { message: string } };
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

describe("idempotent and restart-safe", () => {
  test("re-ingesting blocks already indexed adds nothing", async () => {
    const m = await market();
    await lifecycle(m);
    const api = chainApi(m);
    await api.mode.indexer.sync();
    const before = await api.events();
    // Rewind the cursor to before the deployment block: every block is scanned again.
    api.db.prepare("UPDATE chain_cursor SET block = ?").run(Number(m.blockNumber) - 1);
    expect(await api.mode.indexer.sync()).toBe(0);
    expect(await api.events()).toEqual(before);
  });

  test("after a restart the indexer resumes from its persisted cursor: nothing twice, nothing missed, one seq space", async () => {
    const m = await market();
    const dir = mkdtempSync(join(tmpdir(), "fabswarm-chain-api-"));
    dirs.push(dir);
    const file = join(dir, "api.sqlite");
    const { jobId } = await m.board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });

    const db1 = openDb(file);
    const first = chainApi(m, { db: db1 });
    await first.mode.indexer.sync();
    const indexed = first.mode.indexer.indexedBlock();
    expect(indexed).toBe(Number(await c.public.getBlockNumber()));
    db1.close();

    await m.board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });

    // The second process: count the blocks it asks for, to see it starts after the cursor.
    const ranges: { fromBlock: bigint; toBlock: bigint }[] = [];
    const blocks: bigint[] = [];
    const spy: Transport = custom({
      async request({ method, params }) {
        if (method === "eth_getLogs") {
          const [f] = params as [{ fromBlock: Hex; toBlock: Hex }];
          ranges.push({ fromBlock: BigInt(f.fromBlock), toBlock: BigInt(f.toBlock) });
        }
        if (method === "eth_getBlockByNumber") blocks.push(BigInt((params as [Hex])[0]));
        return rpc(method, params);
      },
    });
    const db2 = openDb(file);
    const second = chainApi(m, { db: db2, transport: spy });
    expect(second.mode.indexer.indexedBlock()).toBe(indexed);
    expect(await second.mode.indexer.sync()).toBe(1);
    expect(ranges[0]!.fromBlock).toBe(BigInt(indexed!) + 1n);
    expect(blocks.every((b) => b > BigInt(indexed!))).toBe(true);
    const events = await second.events();
    expect(events.map((e) => [e.seq, e.type])).toEqual([[1, "JobPosted"], [2, "Payment"], [3, "Committed"]]);
    db2.close();
  });

  test("a database indexed for another contract (or one with phase-1 events) is refused", async () => {
    const m = await market();
    const other = await market();
    const db = openDb(":memory:");
    chainApi(m, { db });
    expect(db.prepare("SELECT COUNT(*) AS n FROM chain_cursor").get()?.n).toBe(1); // written when the indexer is created
    expect(() => chainApi(other, { db })).toThrow(/CHAIN_DB_MISMATCH/);
    const phase1 = openDb(":memory:");
    phase1.prepare("INSERT INTO events (type, job_id, data, ts) VALUES ('JobPosted', 1, '{}', 1)").run();
    expect(() => chainApi(m, { db: phase1 })).toThrow(/CHAIN_DB_MISMATCH/);
  });
});

describe("RPC failures", () => {
  test("the polling loop logs a failing RPC, backs off and keeps going; the URL never reaches the log", async () => {
    const m = await market();
    await m.board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });
    let failures = 3;
    const flaky: Transport = custom({
      async request({ method, params }) {
        if (method === "eth_getLogs" && failures > 0) {
          failures--;
          throw new Error(`connection refused by ${anvil.rpcUrl}`);
        }
        return rpc(method, params);
      },
    }, { retryCount: 0 }); // viem would otherwise retry inside one request; this tests the indexer's own retries
    const api = chainApi(m, { transport: flaky, backoffMs: 5 });
    api.mode.indexer.start(5);
    try {
      for (let i = 0; i < 400 && (await api.events()).length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    } finally {
      await api.mode.indexer.stop();
    }
    expect((await api.events()).map((e) => e.type)).toEqual(["JobPosted", "Payment"]);
    expect(failures).toBe(0);
    expect(api.lines.filter((l) => /RPC_ERROR/.test(l)).length).toBeGreaterThanOrEqual(3);
    expect(api.lines.join("\n")).not.toContain(anvil.rpcUrl);
  });
});

describe("a memo transfer is a quote payment only for a registered payee", () => {
  const stranger = privateKeyToAccount(generatePrivateKey()).address;
  const sendMemo = async (jobId: number, to: Address, amount = "5") => {
    const hash = await c.wallet.sendTransaction({ account: client!, chain: c.wallet.chain, to, value: BigInt(amount) * UNITS.rpcPerUnit, data: paymentMemo(quote(jobId, amount, to)) });
    expect((await c.public.waitForTransactionReceipt({ hash })).status).toBe("success");
    return hash;
  };
  const payments = async (api: ReturnType<typeof chainApi>) => (await api.events()).filter((e) => e.type === "Payment" && e.data.reason === "402-payment");
  const ignored = async (api: ReturnType<typeof chainApi>) => ((await (await api.app.request("/health")).json()) as { ignoredMemoTransfers: number }).ignoredMemoTransfers;
  const post = (m: Awaited<ReturnType<typeof market>>) =>
    m.board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });

  test("a spoofed memo to a stranger is not labelled (and is counted on /health); the same memo to the real payee is", async () => {
    const m = await market();
    const { jobId } = await post(m);
    const spoof = await sendMemo(jobId, stranger);
    const real = await sendMemo(jobId, mfr.address, "7");
    const api = chainApi(m);
    await api.mode.indexer.sync();
    const paid = await payments(api);
    expect(paid.map((e) => [e.data.txRef, e.data.to, e.data.amount])).toEqual([[real, lower(mfr.address), 7]]);
    expect(paid.map((e) => e.data.txRef)).not.toContain(spoof);
    expect(await ignored(api)).toBe(1);
    expect(await (await api.app.request("/health")).json()).toMatchObject({ ok: true, ignoredMemoTransfers: 1 });
  });

  test("with a renamed root (PCBX_ROOT_NAME) the payees are read under it: a payment to the manufacturer and to the verifier is labelled, and records left under fabswarm.eth are not read", async () => {
    const m = await market();
    const { jobId } = await post(m);
    const toMill = await sendMemo(jobId, mfr.address, "7");
    const toVerifier = await sendMemo(jobId, verifier!.address, "3");
    const api = chainApi(m, { names: { root: "acme.eth", verifier: "verifier.acme.eth" } });
    await api.mode.indexer.sync();
    expect((await payments(api)).map((e) => e.data.txRef).sort()).toEqual([toMill, toVerifier].sort());
    // the same records under the default root, but the mode told to read acme.eth: nothing is a payee
    const other = chainApi(m, { db: openDb(":memory:"), names: { root: "acme.eth", verifier: "verifier.acme.eth" }, payee: null });
    other.registry.setText("fabswarm.eth", "eth.fabswarm.manufacturers", JSON.stringify(["mill.fabswarm.eth"]));
    other.registry.setText("mill.fabswarm.eth", "eth.fabswarm.hedera-account", mfr.address);
    await other.mode.indexer.sync();
    expect(await payments(other)).toEqual([]);
  });

  test("the verifier's account is a payee too (the ② verification fee)", async () => {
    const m = await market();
    const { jobId } = await post(m);
    const fee = await sendMemo(jobId, verifier!.address, "3");
    const api = chainApi(m);
    await api.mode.indexer.sync();
    expect((await payments(api)).map((e) => e.data.txRef)).toEqual([fee]);
    expect(await ignored(api)).toBe(0);
  });

  test("with nobody registered no memo transfer is labelled", async () => {
    const m = await market();
    const { jobId } = await post(m);
    await sendMemo(jobId, mfr.address);
    const api = chainApi(m, { payee: null });
    await api.mode.indexer.sync();
    expect(await payments(api)).toEqual([]);
    expect(await ignored(api)).toBe(1);
  });

  test("a payee changed in the registry is honoured from the next batch: the old account is a stranger, the new one a payee", async () => {
    const m = await market();
    const { jobId } = await post(m);
    const api = chainApi(m);
    const first = await sendMemo(jobId, mfr.address, "1");
    await api.mode.indexer.sync();
    expect((await payments(api)).map((e) => e.data.txRef)).toEqual([first]);

    const next = privateKeyToAccount(generatePrivateKey()).address;
    api.registry.setText("mill.fabswarm.eth", "eth.fabswarm.hedera-account", next);
    const toOld = await sendMemo(jobId, mfr.address, "2");
    const toNew = await sendMemo(jobId, next, "4");
    await api.mode.indexer.sync();
    expect((await payments(api)).map((e) => e.data.txRef)).toEqual([first, toNew]);
    expect((await payments(api)).map((e) => e.data.txRef)).not.toContain(toOld);
    expect(await ignored(api)).toBe(1);
  });

  test("a registry that cannot be read fails the poll (retried) instead of dropping its transfers for good", async () => {
    const m = await market();
    const { jobId } = await post(m);
    const real = await sendMemo(jobId, mfr.address);
    let broken = true;
    const flaky = { getText: async (n: string, k: string) => { if (broken) throw new Error("registry down"); return api.registry.getText(n, k); } };
    const api = chainApi(m, { registry: flaky });
    await expect(api.mode.indexer.sync()).rejects.toBeTruthy();
    expect(await api.events()).toEqual([]);
    broken = false;
    await api.mode.indexer.sync();
    expect((await payments(api)).map((e) => e.data.txRef)).toEqual([real]);
  });
});

// A transport that counts what reaches the node: log scans, and list loads (one jobCount() read per load of the job list).
const JOB_COUNT = toFunctionSelector("jobCount()");
const counting = () => {
  const calls: string[] = [];
  const transport: Transport = custom({
    async request({ method, params }) {
      const data = method === "eth_call" ? String((params as [{ data?: string; input?: string }])[0]?.data ?? (params as [{ input?: string }])[0]?.input ?? "") : "";
      calls.push(data.startsWith(JOB_COUNT) ? "jobCount" : method);
      return rpc(method, params);
    },
  });
  const count = (m: string) => calls.filter((x) => x === m).length;
  return { transport, calls, logScans: () => count("eth_getLogs"), listLoads: () => count("jobCount") };
};

describe("GET /jobs read-through cache", () => {
  const post = (m: Awaited<ReturnType<typeof market>>) =>
    m.board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });

  test("repeated GET /jobs within the TTL load the list once, and scan no log", async () => {
    const m = await market();
    await post(m);
    const rpcs = counting();
    const api = chainApi(m, { transport: rpcs.transport, jobsCacheMs: 60_000 });
    await api.mode.indexer.sync();
    const [loads, scans] = [rpcs.listLoads(), rpcs.logScans()];
    const answers = await Promise.all([1, 2, 3].map(async () => (await api.app.request("/jobs")).json()));
    answers.push(await (await api.app.request("/jobs")).json());
    expect(rpcs.listLoads() - loads).toBe(1);
    expect(rpcs.logScans() - scans).toBe(0);
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect((answers[0] as unknown[]).length).toBe(1);
  });

  test("an ingested batch invalidates the cache (the new event shows at once); a sync that adds nothing does not", async () => {
    const m = await market();
    const { jobId } = await post(m);
    const rpcs = counting();
    const api = chainApi(m, { transport: rpcs.transport, jobsCacheMs: 60_000 });
    await api.mode.indexer.sync();
    const jobs = async () => (await (await api.app.request("/jobs")).json()) as { commits: string[] }[];
    const scansOf = async (f: () => Promise<unknown>) => {
      const [before, scans] = [rpcs.listLoads(), rpcs.logScans()];
      await f();
      expect(rpcs.logScans() - scans, "GET /jobs scans no log").toBe(0);
      return rpcs.listLoads() - before;
    };
    expect(await scansOf(jobs)).toBe(1);
    expect(await scansOf(jobs)).toBe(0);
    await m.board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });
    expect(await api.mode.indexer.sync()).toBe(1);
    let list: { commits: string[] }[] = [];
    expect(await scansOf(async () => (list = await jobs()))).toBe(1); // reloaded after the ingest, not after the TTL
    expect(list[0]!.commits).toEqual([lower(designer!.address)]);
    expect(await api.mode.indexer.sync()).toBe(0); // nothing new: the cache stays
    expect(await scansOf(jobs)).toBe(0);
  });

  test("the TTL defaults to 2 s and PCBX_CHAIN_JOBS_CACHE_MS / jobsCacheMs sets it", async () => {
    const m = await market();
    await post(m);
    let now = 1_000_000;
    const rpcs = counting();
    const api = chainApi(m, { transport: rpcs.transport, clock: () => now });
    const scans = async () => {
      const before = rpcs.listLoads();
      await api.app.request("/jobs");
      return rpcs.listLoads() - before;
    };
    expect(await scans()).toBe(1);
    now += 1999;
    expect(await scans()).toBe(0);
    now += 1;
    expect(await scans()).toBe(1);
    const slow = chainApi(m, { transport: rpcs.transport, clock: () => now, jobsCacheMs: 10_000, db: openDb(":memory:") });
    const slowScans = async () => {
      const before = rpcs.listLoads();
      await slow.app.request("/jobs");
      return rpcs.listLoads() - before;
    };
    expect(await slowScans()).toBe(1);
    now += 9999;
    expect(await slowScans()).toBe(0);
    now += 1;
    expect(await slowScans()).toBe(1);
  });
});

// The first visitor after an API start (or after any ingest, which drops the cache) used to wait for a scan of the whole log from the
// deployment block: 35 s cold on Hedera testnet on 6 Dec, so the website (8 s) showed "the API did not answer in time". A view is now
// the contract's stored job plus the events the API has already indexed.
describe("GET /jobs/:id on a cold API reads the indexed events, not the log", () => {
  test("a restarted API answers a finished job with no eth_getLogs, exactly as the contract-plus-log view says", async () => {
    const m = await market();
    const job = await lifecycle(m);
    const db = openDb(":memory:");
    await chainApi(m, { db }).mode.indexer.sync(); // the API that indexed the job, before the restart
    const rpcs = counting();
    const cold = chainApi(m, { db, transport: rpcs.transport, jobsCacheMs: 60_000 }); // a new process on the same database: no cache yet
    const res = await cold.app.request(`/jobs/${job.jobId}`);
    expect(res.status).toBe(200);
    const view = (await res.json()) as { prints: { type: string }[] };
    expect(rpcs.logScans(), "no log scan on the cold path").toBe(0);
    expect(view).toEqual(await m.board.getJob(job.jobId)); // the adapter's own view, which does scan the log
    expect(view).toMatchObject({ state: "Done", winner: lower(designer!.address), commits: [lower(designer!.address)] });
    expect(view.prints.map((p) => p.type)).toEqual(["PrintStarted", "PrintDone"]);
    const list = await (await cold.app.request("/jobs")).json();
    expect(list).toEqual(await m.board.listJobs());
    expect(rpcs.logScans()).toBe(0);
  });

  test("an event not indexed yet is missing until the indexer ingests it; the contract's own fields are live; an unknown id is 404", async () => {
    const m = await market();
    const { jobId } = await m.board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });
    const api = chainApi(m, { jobsCacheMs: 0 });
    await api.mode.indexer.sync();
    await m.board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });
    const get = async () => (await (await api.app.request(`/jobs/${jobId}`)).json()) as { commits: string[]; bounty: number; commitDl: number };
    expect(await get()).toMatchObject({ commits: [], bounty: 1000, commitDl: m.t0 + 100 });
    expect(await api.mode.indexer.sync()).toBe(1);
    expect((await get()).commits).toEqual([lower(designer!.address)]);
    expect((await api.app.request(`/jobs/${jobId + 7}`)).status).toBe(404);
  });
});

describe("the HTTP surface in chain mode", () => {
  test("GET /jobs and /jobs/:id read the contract and the indexed events; an unknown job is 404 NO_JOB", async () => {
    const m = await market();
    const job = await lifecycle(m);
    const api = chainApi(m);
    await api.mode.indexer.sync(); // the prints are events: a view shows them once they are indexed
    const one = await api.app.request(`/jobs/${job.jobId}`);
    expect(one.status).toBe(200);
    expect(await one.json()).toMatchObject({ jobId: job.jobId, bounty: job.bounty, client: lower(client!.address), state: "Done", winner: lower(designer!.address) });
    const list = (await (await api.app.request("/jobs")).json()) as { jobId: number }[];
    expect(list.map((j) => j.jobId)).toEqual([job.jobId]);
    const missing = await api.app.request("/jobs/99");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ code: "NO_JOB" });
  });

  test("GET /health reports the chain, the contract, the indexed block and the head", async () => {
    const m = await market();
    const api = chainApi(m);
    await api.mode.indexer.sync();
    const res = await api.app.request("/health");
    expect(res.status).toBe(200);
    const head = Number(await c.public.getBlockNumber());
    expect(await res.json()).toEqual({ ok: true, mode: "chain", chainId: ANVIL_CHAIN_ID, contract: lower(m.address), indexedBlock: head, head, lagging: null, ignoredMemoTransfers: 0, units: "scaled" });
  });

  test("GET /health is 503 ok:false with the reason while the indexer is more than maxLag blocks behind, and ok again once it caught up", async () => {
    const m = await market();
    const api = chainApi(m, { maxLag: 3 });
    await api.mode.indexer.sync();
    await c.test.mine({ blocks: 3 });
    expect((await api.app.request("/health")).status).toBe(200); // exactly maxLag behind: still fine
    await c.test.mine({ blocks: 1 });
    const res = await api.app.request("/health");
    expect(res.status).toBe(503);
    const body = (await res.json()) as { ok: boolean; lagging: string; head: number; indexedBlock: number };
    expect(body.ok).toBe(false);
    expect(body.head - body.indexedBlock).toBe(4);
    expect(body.lagging).toMatch(/4 blocks behind/);
    await api.mode.indexer.sync();
    expect(await (await api.app.request("/health")).json()).toMatchObject({ ok: true, lagging: null });
  });

  test("GET /health with the node down: 503, head null, and the reason says the node did not answer (the indexed block is still reported)", async () => {
    const m = await market();
    let down = false;
    const flaky: Transport = custom({
      async request({ method, params }) {
        if (down && method === "eth_blockNumber") throw new Error("connection refused");
        return rpc(method, params);
      },
    }, { retryCount: 0 });
    const api = chainApi(m, { transport: flaky });
    await api.mode.indexer.sync();
    const indexedBlock = api.mode.indexer.indexedBlock();
    down = true;
    const res = await api.app.request("/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false, mode: "chain", chainId: ANVIL_CHAIN_ID, contract: lower(m.address), indexedBlock, head: null, lagging: "the node did not answer (RPC_ERROR)", ignoredMemoTransfers: 0, units: "scaled",
    });
    down = false;
    expect(await (await api.app.request("/health")).json()).toMatchObject({ ok: true, head: indexedBlock, lagging: null });
  });

  test("GET /health measures the lag from the confirmed head: with confirmations the indexer always sits that many blocks below the head", async () => {
    const m = await market();
    const api = chainApi(m, { confirmations: 2, maxLag: 1 });
    await c.test.mine({ blocks: 5 });
    await api.mode.indexer.sync();
    const health = async () => (await api.app.request("/health")).json() as Promise<{ ok: boolean; head: number; indexedBlock: number; lagging: string | null }>;
    const first = await health();
    expect(first.head - first.indexedBlock).toBe(2); // 2 blocks below the head is not lag...
    expect(first).toMatchObject({ ok: true, lagging: null });
    await c.test.mine({ blocks: 1 });
    expect(await health()).toMatchObject({ ok: true }); // ...one block behind the confirmed head is exactly maxLag...
    await c.test.mine({ blocks: 1 });
    const res = await api.app.request("/health");
    expect(res.status).toBe(503); // ...two is not
    const late = (await res.json()) as { head: number; indexedBlock: number; lagging: string };
    expect(late.head - late.indexedBlock).toBe(4);
    expect(late.lagging).toMatch(/the indexer is 2 blocks behind the head \(more than 1\)/);
  });

  test("GET /health is 503 ok:false while polls keep failing (even with the head reachable), and recovers after a good poll", async () => {
    const m = await market();
    let broken = true;
    const flaky: Transport = custom({
      async request({ method, params }) {
        if (method === "eth_getLogs" && broken) throw new Error("relay rate limit");
        return rpc(method, params);
      },
    }, { retryCount: 0 });
    const api = chainApi(m, { transport: flaky });
    for (let i = 0; i < 2; i++) await expect(api.mode.indexer.sync()).rejects.toBeTruthy();
    expect((await api.app.request("/health")).status).toBe(200); // two failures in a row: a hiccup
    await expect(api.mode.indexer.sync()).rejects.toBeTruthy();
    const res = await api.app.request("/health");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, lagging: expect.stringMatching(/3 polls in a row failed \(RPC_ERROR/) });
    broken = false;
    await api.mode.indexer.sync();
    expect(await (await api.app.request("/health")).json()).toMatchObject({ ok: true, lagging: null });
  });

  test("every job-board and ledger write answers 409 CHAIN_MODE, whatever the body, and nothing moves", async () => {
    const m = await market();
    const api = chainApi(m);
    const writes = ["/jobs", "/jobs/1/commit", "/jobs/1/reveal", "/jobs/1/score", "/jobs/1/finalize", "/jobs/1/refund", "/jobs/1/printing", "/jobs/1/done", "/ledger/transfer", "/ledger/faucet"];
    for (const path of writes) {
      for (const body of [{}, "not json"]) {
        const res = await api.app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
        expect([path, res.status]).toEqual([path, 409]);
        expect(await res.json()).toEqual({ code: "CHAIN_MODE" });
      }
    }
    // Well-formed requests too: a funded-looking transfer, a faucet call and a valid job post.
    const a = lower(client!.address);
    expect((await api.json("/ledger/faucet", { address: a, amount: 5 })).status).toBe(409);
    expect((await api.json("/ledger/transfer", { from: a, to: lower(designer!.address), amount: 1, reason: "x" })).status).toBe(409);
    expect((await api.json("/jobs", { client: a, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 })).status).toBe(409);
    expect(await (await api.app.request("/ledger/balances")).json()).toEqual([]);
    expect(await api.events()).toEqual([]);
    // Behind the routes, the chain board itself refuses to write too.
    await expect(api.mode.board.postJob({ client: a, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1, commitDl: 1, revealDl: 2, scoreDl: 3 })).rejects.toMatchObject({ status: 409, code: "CHAIN_MODE" });
    await expect(api.mode.board.finalize({ jobId: 1, caller: a })).rejects.toMatchObject({ status: 409, code: "CHAIN_MODE" });
  });

  test("files, the registry and the ledger reads keep working", async () => {
    const m = await market();
    const api = chainApi(m);
    const put = await api.app.request("/files", { method: "POST", headers: { "content-type": "text/plain" }, body: "hello" });
    expect(put.status).toBe(200);
    const { hash } = (await put.json()) as { hash: string };
    expect(await (await api.app.request(`/files/${hash}`)).text()).toBe("hello");
    const reg = await api.json("/registry/mill.fabswarm.eth/text/addr", { value: lower(mfr.address) }, "PUT", { authorization: `Bearer ${OPERATOR}` });
    expect(reg.status).toBe(200);
    expect(await (await api.app.request("/registry/mill.fabswarm.eth/text/addr")).json()).toMatchObject({ value: lower(mfr.address) });
    expect((await api.app.request("/ledger/balances")).status).toBe(200);
  });

  test("a signed quote log is accepted for a job that exists on the chain (404 NO_JOB otherwise) and shares the seq space with chain events", async () => {
    const m = await market();
    const { jobId } = await m.board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });
    const api = chainApi(m);
    await api.mode.indexer.sync();
    const agent = privateKeyToAccount(generatePrivateKey());
    const entry = { jobId, manufacturer: "sim.fabswarm.eth", ok: false, amount: "54348000", expected: 38820000, reasons: ["AMOUNT"], signer: lower(agent.address), ts: 1700000000 };
    const signature = await agent.signMessage({ message: { raw: quoteLogDigest(entry) } });
    const res = await api.json("/logs/quote", { ...entry, signature });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ txRef: "E-3" });
    const nope = { ...entry, jobId: jobId + 1 };
    const res404 = await api.json("/logs/quote", { ...nope, signature: await agent.signMessage({ message: { raw: quoteLogDigest(nope) } }) });
    expect(res404.status).toBe(404);
    expect(await res404.json()).toEqual({ code: "NO_JOB" });
    // Later chain events continue the same numbering.
    await m.board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) });
    await api.mode.indexer.sync();
    expect((await api.events()).map((e) => [e.seq, e.type])).toEqual([[1, "JobPosted"], [2, "Payment"], [3, "QuoteLog"], [4, "Committed"]]);
  });

  test("the SSE stream pushes events the indexer ingests", async () => {
    const m = await market();
    const api = chainApi(m);
    const res = await api.app.request("/events/stream");
    const reader = res.body!.getReader();
    await m.board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: m.t0 + 100, revealDl: m.t0 + 200, scoreDl: m.t0 + 300 });
    await api.mode.indexer.sync();
    let text = "";
    const dec = new TextDecoder();
    while ((text.match(/^id: /gm) ?? []).length < 2) text += dec.decode((await reader.read()).value);
    await reader.cancel();
    expect(text).toMatch(/^event: JobPosted\ndata: \{"seq":1,.*\nid: 1$/m);
    expect(text).toMatch(/^event: Payment\ndata: \{"seq":2,.*\nid: 2$/m);
  });
});
