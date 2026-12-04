import { execFileSync } from "node:child_process";
import { createPublicClient, createWalletClient, http, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANVIL_KEYS, startAnvil, type Anvil } from "@fabswarm/adapter-evm/testing";
import { chainBalancesFrom, chainBalancesFromEnv, ChainBalanceError } from "../lib/chainBalances.ts";
import { createLoaders } from "../lib/loaders.ts";
import { fakeApi, fakeData } from "./fixtures/fakeApi.ts";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const CHAIN = { mode: "chain" as const, chainId: 31337, contract: CONTRACT, ok: true, lagging: null, indexedBlock: 12, head: 12 };
const fakeClient = (balances: Record<string, bigint>) => ({
  getBlockNumber: async () => 42n,
  getBalance: async ({ address }: { address: string }) => balances[address.toLowerCase()] ?? 0n,
});

describe("chainBalancesFrom: port units with the services' own units rule", () => {
  const A = "0x00000000000000000000000000000000000000a1";
  it("scaled (anvil demo): 10^10 wei per tinybar; gas dust is rounded down and marked inexact", async () => {
    const read = chainBalancesFrom({ client: fakeClient({ [A]: 3_000_000_000_000_000_000n + 7n }) as never });
    const r = await read([A, A.toUpperCase().replace("0X", "0x")], { ...CHAIN, units: "scaled" });
    expect(r).toEqual({ block: 42, balances: [{ address: A, balance: 300_000_000, exact: false }] }); // 3 "HBAR", deduplicated
  });
  it("hedera: weibars are whole tinybars; native: wei 1:1", async () => {
    const hedera = chainBalancesFrom({ client: fakeClient({ [A]: 5n * 10n ** 18n }) as never });
    expect((await hedera([A], { ...CHAIN, chainId: 296, units: "hedera" })).balances[0]).toEqual({ address: A, balance: 500_000_000, exact: true });
    const native = chainBalancesFrom({ client: fakeClient({ [A]: 123n }) as never });
    expect((await native([A], { ...CHAIN, units: "native" })).balances[0]!.balance).toBe(123);
  });
  it("refuses units that would misprice everything: scaled on a Hedera chain, hedera on anvil, an unknown name", async () => {
    const read = chainBalancesFrom({ client: fakeClient({}) as never });
    await expect(read([A], { ...CHAIN, chainId: 296, units: "scaled" })).rejects.toThrow(ChainBalanceError);
    await expect(read([A], { ...CHAIN, units: "hedera" })).rejects.toThrow(/not allowed on chain 31337/);
    await expect(chainBalancesFrom({ client: fakeClient({}) as never, envUnits: "furlongs" })([A], CHAIN)).rejects.toThrow(/unknown chain units/);
  });
  it("without PCBX_CHAIN_RPC_URL there is no reader (the page keeps pointing at the chain)", () => {
    expect(chainBalancesFromEnv({})).toBeNull();
  });
  it("a failing node gives a generic message that never contains the RPC URL (it may carry an API key)", async () => {
    const read = chainBalancesFromEnv({ PCBX_CHAIN_RPC_URL: "http://127.0.0.1:9/secret-api-key-123", PCBX_CHAIN_UNITS: "scaled" })!;
    const e = await read([A], CHAIN).catch((x: Error) => x);
    expect(e).toBeInstanceOf(ChainBalanceError);
    expect((e as Error).message).not.toMatch(/secret-api-key|127\.0\.0\.1/);
  });
});

describe("loadFlow in chain mode with a balance reader", () => {
  const chainApi = () => ({ ...fakeApi(fakeData(), []), chain: async () => ({ ...CHAIN, units: "scaled" as const }) });
  it("asks for the escrow and every party in the flow, names them, keeps the escrow even when empty, largest first", async () => {
    let asked: string[] = [];
    const page = await createLoaders(chainApi(), {
      publicApiUrl: "http://x", rootName: "fabswarm.eth",
      chainBalances: async (addrs) => {
        asked = addrs;
        return { block: 7, balances: [...new Set(addrs.map((a) => a.toLowerCase()))].map((a, i) => ({ address: a, balance: a === CONTRACT ? 0 : 1000 * (i + 1), exact: true })) };
      },
    }).loadFlow();
    expect(asked[0]).toBe(CONTRACT);
    expect(asked.length).toBeGreaterThan(1);
    expect(page.chainBalances?.block).toBe(7);
    const rows = page.chainBalances!.rows;
    expect(rows.some((r) => r.party.kind === "escrow" && r.balance === 0)).toBe(true);
    expect(rows.map((r) => r.balance)).toEqual([...rows.map((r) => r.balance)].sort((a, b) => b - a));
    expect(page.chainBalancesNote).toBeNull();
  });
  it("a node failure becomes a note on the page, not an error", async () => {
    const page = await createLoaders(chainApi(), { publicApiUrl: "http://x", rootName: "fabswarm.eth", chainBalances: async () => { throw new ChainBalanceError("the chain node did not answer the balance query"); } }).loadFlow();
    expect(page.chainBalances).toBeNull();
    expect(page.chainBalancesNote).toMatch(/did not answer/);
  });
});

// Real RPC calls against a local anvil (needs Foundry), the same calls the website makes in `make demo-chain`.
const hasAnvil = (() => {
  try {
    execFileSync("anvil", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
describe.skipIf(!hasAnvil)("on a real local chain (anvil)", () => {
  let anvil: Anvil;
  beforeAll(async () => {
    anvil = await startAnvil();
  }, 60_000);
  afterAll(async () => {
    await anvil?.stop();
  });
  it("reads real balances, converted with the demo's scaled units", async () => {
    const payer = privateKeyToAccount(ANVIL_KEYS[0]!);
    const payee = "0x00000000000000000000000000000000000000b2";
    const wallet = createWalletClient({ account: payer, chain: foundry, transport: http(anvil.rpcUrl) });
    const pub = createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) });
    const before = await pub.getBalance({ address: payer.address });
    const receipt = await pub.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: payee, value: parseEther("0.75") }) });
    const after = before - parseEther("0.75") - receipt.gasUsed * receipt.effectiveGasPrice; // exactly what the node must report
    const read = chainBalancesFromEnv({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_CHAIN_UNITS: "scaled" })!;
    const r = await read([payee, payer.address], { ...CHAIN, units: "scaled" });
    expect(r.block).toBeGreaterThanOrEqual(1);
    expect(r.balances.find((b) => b.address === payee)).toEqual({ address: payee, balance: 75_000_000, exact: true }); // 0.75 "HBAR"
    // the payer: what it had, minus the 0.75 it sent and the gas, in tinybar-sized units, rounded down only if there is dust
    expect(r.balances.find((b) => b.address === payer.address.toLowerCase())).toEqual({
      address: payer.address.toLowerCase(), balance: Number(after / 10_000_000_000n), exact: after % 10_000_000_000n === 0n,
    });
  });
});
