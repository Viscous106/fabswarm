// One key, several transactions at once. The kit's MCP server runs tool calls in parallel and the verifier scores up
// to maxConcurrent designers at a time, so one actor's board writes and payments do overlap. Each adapter instance
// used to pick its nonce from eth_getTransactionCount("pending") on its own, so two sends from the same key at the same
// moment got the same nonce: one was refused by the node ("nonce too low") and surfaced as RPC_ERROR (502), which the
// kit must treat as "the payment may have been made" and block on a human.
import { commitment, type Hex, type PaymentRequirements } from "@fabswarm/core";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { oneAtATime } from "../src/clients.ts";
import { EvmJobBoard } from "../src/jobBoard.ts";
import { ChainPayments } from "../src/payments.ts";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "../src/testing.ts";

const [owner, client, designer, verifier] = ANVIL_KEYS.map((k) => privateKeyToAccount(k));
const H = (b: string) => `0x${b.repeat(32)}` as Hex;
const PAYEE = "0x00000000000000000000000000000000000000a1" as const;
const req = (n: number): PaymentRequirements => ({ scheme: "exact", network: "local", asset: "HBAR", amount: String(n), payTo: PAYEE, maxTimeoutSeconds: 120, extra: { jobId: n } });

let anvil: Anvil;
let c: ReturnType<typeof testClients>;
beforeAll(async () => {
  anvil = await startAnvil();
  c = testClients(anvil.rpcUrl);
});
afterAll(async () => anvil?.stop());

describe("several transactions from one key at the same time", () => {
  test("payments through one ChainPayments all land, with consecutive nonces", async () => {
    const pay = new ChainPayments({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, privateKey: ANVIL_KEYS[1]!, pollingInterval: 25 });
    const before = await c.public.getTransactionCount({ address: client!.address });
    const refs = await Promise.all([1, 2, 3, 4].map((n) => pay.pay(req(n), client!.address)));
    expect(new Set(refs.map((r) => r.paymentRef)).size).toBe(4);
    const nonces = await Promise.all(refs.map(async (r) => (await c.public.getTransaction({ hash: r.paymentRef as Hex })).nonce));
    expect(nonces.sort((a, b) => a - b)).toEqual([before, before + 1, before + 2, before + 3]);
  });

  test("a board write and a payment from the same key through DIFFERENT adapter instances both land", async () => {
    const d = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner!, verifier: verifier!.address });
    const t0 = Number((await c.public.getBlock()).timestamp);
    const cfg = { rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, privateKey: ANVIL_KEYS[2]!, pollingInterval: 25 };
    const board = new EvmJobBoard({ ...cfg, contractAddress: d.address, fromBlock: d.blockNumber, accounts: [client!] });
    const pay = new ChainPayments(cfg);
    const { jobId } = await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 7, commitDl: t0 + 1000, revealDl: t0 + 2000, scoreDl: t0 + 3000 });
    const [committed, paid] = await Promise.all([
      board.commit({ jobId, designer: designer!.address, commitment: commitment(jobId, designer!.address, H("11"), H("01")) }),
      pay.pay(req(9), designer!.address),
    ]);
    expect(committed.txRef).toMatch(/^0x[0-9a-f]{64}$/);
    expect(paid.paymentRef).toMatch(/^0x[0-9a-f]{64}$/);
    expect((await board.getJob(jobId)).commits).toEqual([designer!.address.toLowerCase()]);
  });

  test("a send that fails (here: more value than the payer has) does not hold up the next one", async () => {
    // 1 unit = 10^18 wei: 10^6 units is far more than the payer's 10^4 ETH, refused by the node inside the queue.
    const pay = new ChainPayments({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, privateKey: ANVIL_KEYS[3]!, pollingInterval: 25, units: { rpcPerUnit: 10n ** 18n, contractPerUnit: 10n ** 18n } });
    const [a, b] = await Promise.allSettled([pay.pay(req(1_000_000), verifier!.address), pay.pay(req(5), verifier!.address)]);
    expect(a).toMatchObject({ status: "rejected", reason: { code: "INSUFFICIENT_FUNDS" } });
    expect(b.status).toBe("fulfilled");
  });
});

describe("oneAtATime", () => {
  test("runs one fn per key at a time, in call order; a throwing fn releases the key; other keys are independent", async () => {
    const log: string[] = [];
    const step = (k: string, ms: number, fail = false) => async () => {
      log.push(`start ${k}`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`end ${k}`);
      if (fail) throw new Error(k);
      return k;
    };
    const r = await Promise.allSettled([
      oneAtATime("x", step("x1", 30, true)),
      oneAtATime("x", step("x2", 5)),
      oneAtATime("y", step("y1", 10)),
    ]);
    expect(r.map((x) => x.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
    expect(log.indexOf("start x2")).toBeGreaterThan(log.indexOf("end x1"));
    expect(log.indexOf("start y1")).toBeLessThan(log.indexOf("end x1"));
  });
});
