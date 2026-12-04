// The API's chain indexer must not read payments before the payees are in the registry: labelling is a snapshot at index
// time, so a fee or print payment indexed first would be counted in ignoredMemoTransfers and never shown (final-review I2).
// startIndexerWhenReady starts the indexer once the verifier's `eth.fabswarm.hedera-account` is registered, or after a bounded
// wait with one warning. Real contract on a spawned anvil, real indexer, real registry.
import { EvmJobBoard, paymentMemo, type Units } from "@fabswarm/adapter-evm";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "@fabswarm/adapter-evm/testing";
import type { Address, BoardEvent, PaymentRequirements } from "@fabswarm/core";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "../src/app.ts";
import { createChainMode } from "../src/chain/mode.ts";
import { WAITING_FOR_PAYEES, startIndexerWhenReady } from "../src/chain/startup.ts";
import { payeeNamesFromEnv, verifierRegistered } from "../src/chain/payees.ts";
import { openDb } from "../src/db.ts";
import { LocalLedger } from "../src/ledger.ts";
import { LocalRegistry } from "../src/registry.ts";
import { OPERATOR } from "../src/testing.ts";

const UNITS: Units = Object.freeze({ rpcPerUnit: 10n ** 10n, contractPerUnit: 10n ** 10n });
const [owner, client, , verifier] = ANVIL_KEYS.map((k) => privateKeyToAccount(k));
const mfr = privateKeyToAccount(generatePrivateKey());
const H = (b: string) => `0x${b.repeat(32)}` as `0x${string}`;
const until = async (f: () => boolean | Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await f()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};

let anvil: Anvil;
let c: ReturnType<typeof testClients>;
const cleanup: (() => Promise<unknown> | unknown)[] = [];
beforeAll(async () => {
  anvil = await startAnvil();
  c = testClients(anvil.rpcUrl);
  await c.test.setBalance({ address: mfr.address, value: 10n ** 21n });
}, 120_000);
afterAll(async () => {
  for (const f of cleanup.splice(0)) await f();
  await anvil?.stop();
});

const seedPayees = (registry: LocalRegistry, root = "fabswarm.eth", verifierName = `verifier.${root}`) => {
  registry.setText(root, "eth.fabswarm.manufacturers", JSON.stringify([`mill.${root}`]));
  registry.setText(`mill.${root}`, "eth.fabswarm.hedera-account", mfr.address);
  registry.setText(verifierName, "eth.fabswarm.hedera-account", verifier!.address);
};

// A fresh contract with a posted job and two memo payments (to the manufacturer and to the verifier) already on the chain.
async function marketWithPayments() {
  const d = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner!, verifier: verifier!.address });
  const t0 = Number((await c.public.getBlock()).timestamp);
  const board = new EvmJobBoard({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, units: UNITS, contractAddress: d.address, fromBlock: d.blockNumber, accounts: [client!] });
  const { jobId } = await board.postJob({ client: client!.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 1000, commitDl: t0 + 1000, revealDl: t0 + 2000, scoreDl: t0 + 3000 });
  const memo = async (to: Address, amount: string) => {
    const q: PaymentRequirements = { scheme: "exact", network: `chain:${ANVIL_CHAIN_ID}`, asset: "HBAR", amount, payTo: to, maxTimeoutSeconds: 60, extra: { jobId } };
    const hash = await c.wallet.sendTransaction({ account: client!, chain: c.wallet.chain, to, value: BigInt(amount) * UNITS.rpcPerUnit, data: paymentMemo(q) });
    await c.public.waitForTransactionReceipt({ hash });
    return hash;
  };
  return { ...d, jobId, memo };
}

function rig(m: { address: Address; blockNumber: bigint }, o: { root?: string } = {}) {
  const db = openDb(":memory:");
  const registry = new LocalRegistry(db);
  const names = payeeNamesFromEnv(o.root ? { PCBX_ROOT_NAME: o.root } : {});
  const lines: string[] = [];
  const mode = createChainMode({ db, rpcUrl: anvil.rpcUrl, contract: m.address, chainId: ANVIL_CHAIN_ID, units: UNITS, startBlock: m.blockNumber, log: (l) => lines.push(l), names });
  cleanup.push(() => mode.indexer.stop());
  const app = createApp({ db, ledger: new LocalLedger(db), registry, board: mode.board, faucet: false, operatorToken: OPERATOR, chain: mode });
  const health = async () => {
    const r = await app.request("/health");
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const payments = async () => ((await (await app.request("/events?since=0")).json()) as BoardEvent[]).filter((e) => e.type === "Payment" && e.data.reason === "402-payment");
  const start = (waitMs: number, extra: { checkMs?: number } = {}) =>
    startIndexerWhenReady({ mode, registry, names, waitMs, checkMs: extra.checkMs ?? 20, indexerPollMs: 20, log: (l) => lines.push(l) });
  return { db, registry, names, lines, mode, app, health, payments, start };
}

describe("verifierRegistered", () => {
  test("true only when the configured verifier name has a parseable eth.fabswarm.hedera-account", async () => {
    const r = new LocalRegistry(openDb(":memory:"));
    const names = payeeNamesFromEnv({ PCBX_ROOT_NAME: "acme.eth" });
    expect(await verifierRegistered(r, names)).toBe(false);
    r.setText("verifier.fabswarm.eth", "eth.fabswarm.hedera-account", verifier!.address); // the old name does not count
    expect(await verifierRegistered(r, names)).toBe(false);
    r.setText("verifier.acme.eth", "eth.fabswarm.hedera-account", "not an account");
    expect(await verifierRegistered(r, names)).toBe(false);
    r.setText("verifier.acme.eth", "eth.fabswarm.hedera-account", "0.0.4660");
    expect(await verifierRegistered(r, names)).toBe(true);
  });
});

describe("startIndexerWhenReady", () => {
  test("an unseeded registry delays the indexer: nothing is indexed, /health is 503 with the waiting reason", async () => {
    const m = await marketWithPayments();
    const x = rig(m);
    const before = x.mode.indexer.indexedBlock();
    const run = x.start(60_000);
    await new Promise((r) => setTimeout(r, 400)); // many checks later
    expect(x.mode.indexer.indexedBlock()).toBe(before);
    const h = await x.health();
    expect(h.status).toBe(503);
    expect(h.body).toMatchObject({ ok: false, lagging: WAITING_FOR_PAYEES, waiting: WAITING_FOR_PAYEES, mode: "chain", indexedBlock: before });
    expect(WAITING_FOR_PAYEES).toBe("waiting for payee records (seed the registry)");
    run.cancel();
    expect(await run.started).toBe("cancelled");
  });

  test("seeding the registry starts the indexer; the waiting state is gone from /health; no warning", async () => {
    const m = await marketWithPayments();
    const x = rig(m);
    const run = x.start(60_000);
    await new Promise((r) => setTimeout(r, 150));
    seedPayees(x.registry);
    expect(await run.started).toBe("seeded");
    expect(await until(async () => (await x.health()).status === 200)).toBe(true);
    expect((await x.health()).body).not.toHaveProperty("waiting");
    expect(x.lines.filter((l) => /without payee records/i.test(l))).toEqual([]);
  });

  test("the timeout starts the indexer anyway, with ONE warning naming what is missing and the consequence", async () => {
    const m = await marketWithPayments();
    const x = rig(m);
    const run = x.start(300);
    expect(await run.started).toBe("timeout");
    expect(await until(async () => (await x.health()).status === 200)).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    const warnings = x.lines.filter((l) => /without payee records/i.test(l));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("verifier.fabswarm.eth");
    expect(warnings[0]).toContain("eth.fabswarm.hedera-account");
    expect(warnings[0]).toMatch(/ignored/);
    expect(warnings[0]).not.toContain(anvil.rpcUrl);
  });

  test("a seeded registry (a restarted API on its persistent database) starts at once: no waiting state, no warning", async () => {
    const m = await marketWithPayments();
    const x = rig(m);
    seedPayees(x.registry);
    const run = x.start(60_000);
    expect(await run.started).toBe("ready");
    expect(await until(async () => (await x.health()).status === 200)).toBe(true);
    expect(x.lines.filter((l) => /without payee records|waiting for payee/i.test(l))).toEqual([]);
  });

  test("a waiting time of 0 does not wait (with the warning when the records are missing)", async () => {
    const m = await marketWithPayments();
    const x = rig(m);
    expect(await x.start(0).started).toBe("timeout");
    expect(x.lines.filter((l) => /without payee records/i.test(l))).toHaveLength(1);
  });

  test("a renamed root: the verifier is looked up under verifier.<root>", async () => {
    const m = await marketWithPayments();
    const x = rig(m, { root: "acme.eth" });
    x.registry.setText("verifier.fabswarm.eth", "eth.fabswarm.hedera-account", verifier!.address); // the old name: not enough
    const run = x.start(60_000);
    await new Promise((r) => setTimeout(r, 150));
    expect((await x.health()).status).toBe(503);
    seedPayees(x.registry, "acme.eth");
    expect(await run.started).toBe("seeded");
  });

  test("THE scenario: fee and print payments made BEFORE the registry is seeded are labelled correctly after the delayed start", async () => {
    const m = await marketWithPayments();
    const toMill = await m.memo(mfr.address, "7");
    const toVerifier = await m.memo(verifier!.address, "3");
    const x = rig(m);
    const run = x.start(60_000);
    await new Promise((r) => setTimeout(r, 200));
    expect(await x.payments()).toEqual([]); // nothing indexed yet, and nothing wrongly skipped
    expect(x.mode.indexer.ignoredMemoTransfers()).toBe(0);
    seedPayees(x.registry); // what `pnpm seed` does over HTTP once the API listens
    expect(await run.started).toBe("seeded");
    expect(await until(async () => (await x.payments()).length === 2)).toBe(true);
    expect((await x.payments()).map((e) => e.data.txRef).sort()).toEqual([toMill, toVerifier].sort());
    expect(x.mode.indexer.ignoredMemoTransfers()).toBe(0);
  });

  test("the control: starting the indexer first (the old behaviour) loses those payments for good", async () => {
    const m = await marketWithPayments();
    await m.memo(mfr.address, "7");
    const x = rig(m);
    await x.mode.indexer.sync(); // what main.ts used to do before the registry was seeded
    seedPayees(x.registry);
    await x.mode.indexer.sync();
    expect(await x.payments()).toEqual([]);
    expect(x.mode.indexer.ignoredMemoTransfers()).toBe(1);
  });
});

