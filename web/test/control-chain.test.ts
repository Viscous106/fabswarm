// The control panel's kit in chain mode: the same ports as the services (chainPortsFromEnv), built lazily because they need
// the node, with the client key kept server-side. Runs against a throwaway anvil.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChainConfigError, printEscrowDeployData, ratingsDeployData } from "@fabswarm/adapter-evm";
import { createPublicClient, createWalletClient, http } from "viem";
import { foundry } from "viem/chains";
import { ANVIL_KEYS, deployJobBoard, startAnvil, type Anvil } from "@fabswarm/adapter-evm/testing";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clientCtx } from "../lib/control/ctx.ts";
import { deferredKit } from "../lib/control/kit.ts";
import { fakeKit } from "./fixtures/fakeKit.ts";

let anvil: Anvil;
let contract: string;
beforeAll(async () => {
  anvil = await startAnvil();
  contract = (await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: privateKeyToAccount(ANVIL_KEYS[0]!), verifier: privateKeyToAccount(ANVIL_KEYS[3]!).address })).address;
});
afterAll(async () => anvil?.stop());
const home = () => mkdtempSync(join(tmpdir(), "fabswarm-web-ctl-test-"));
const KEY = ANVIL_KEYS[1]!;

describe("clientCtx (the control panel's kit context)", () => {
  it("phase 1: local/HBAR with the API's ports", async () => {
    const ctx = await clientCtx({ apiUrl: "http://127.0.0.1:1", env: {}, key: KEY, home: home() });
    expect([ctx.network, ctx.asset]).toEqual(["local", "HBAR"]);
  });
  it("chain variables: chain:31337, the chain's asset, the contract's board", async () => {
    const ctx = await clientCtx({ apiUrl: "http://127.0.0.1:1", env: { PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: contract, PCBX_CHAIN_UNITS: "scaled" }, key: KEY, home: home() });
    expect([ctx.network, ctx.asset]).toEqual(["chain:31337", "HBAR"]);
    await expect(ctx.ports.board.getJob(1)).rejects.toMatchObject({ code: "NO_JOB" });
  });
  it("with PCBX_ESCROW_ADDRESS and PCBX_RATINGS_ADDRESS the kit holds both (release and rate need them); without, neither", async () => {
    const env = { PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: contract, PCBX_CHAIN_UNITS: "scaled" };
    const plain = await clientCtx({ apiUrl: "http://127.0.0.1:1", env, key: KEY, home: home() });
    expect([plain.escrow, plain.ratings]).toEqual([undefined, undefined]);
    const wallet = createWalletClient({ chain: foundry, transport: http(anvil.rpcUrl), account: privateKeyToAccount(ANVIL_KEYS[0]!) });
    const pub = createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) });
    const deploy = async (data: `0x${string}`) => (await pub.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ data }) })).contractAddress!;
    const escrow = await deploy(printEscrowDeployData(contract as `0x${string}`));
    const ratings = await deploy(ratingsDeployData(contract as `0x${string}`));
    const ctx = await clientCtx({ apiUrl: "http://127.0.0.1:1", env: { ...env, PCBX_ESCROW_ADDRESS: escrow, PCBX_RATINGS_ADDRESS: ratings }, key: KEY, home: home() });
    expect(ctx.escrow).toBeDefined();
    expect(await ctx.ratings!.scoreOf("0x00000000000000000000000000000000000000a1", "manufacturer")).toMatchObject({ count: 0 });
  });
  it("one chain variable only is refused", async () => {
    await expect(clientCtx({ apiUrl: "http://127.0.0.1:1", env: { PCBX_CHAIN_RPC_URL: anvil.rpcUrl }, key: KEY, home: home() })).rejects.toBeInstanceOf(ChainConfigError);
  });
});

describe("deferredKit: a Kit whose context is built on first use", () => {
  it("knows the client address at once, builds the real kit once, and passes every call through", async () => {
    let built = 0;
    const inner = fakeKit();
    const kit = deferredKit("0x00000000000000000000000000000000000000c1", async () => (built++, inner));
    expect(kit.clientAddress).toBe("0x00000000000000000000000000000000000000c1");
    expect(built).toBe(0);
    await kit.getJob(7);
    await kit.finalize(7);
    expect(built).toBe(1);
    expect(inner.calls).toEqual(["getJob", "finalize:7"]);
  });
  it("a build that fails (the node is not up yet) is reported on that call and retried on the next", async () => {
    let n = 0;
    const inner = fakeKit();
    const kit = deferredKit("0x00000000000000000000000000000000000000c1", async () => {
      if (++n === 1) throw new Error("PCBX_CHAIN_RPC_URL: the node did not answer eth_chainId");
      return inner;
    });
    await expect(kit.getJob(7)).rejects.toThrow(/did not answer/);
    await expect(kit.getJob(7)).resolves.toBeTruthy();
    expect(n).toBe(2);
  });
});
