// The autopilot's kit context: HTTP ports in phase 1, the chain's ports when PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS are set.
import { deployJobBoard, startAnvil, ANVIL_KEYS, type Anvil } from "@fabswarm/adapter-evm/testing";
import { ChainConfigError, ratingsDeployData } from "@fabswarm/adapter-evm";
import { createWalletClient, createPublicClient, http } from "viem";
import { foundry } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { clientCtx } from "../src/autopilot.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let anvil: Anvil;
let contract: string;
beforeAll(async () => {
  anvil = await startAnvil();
  contract = (await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: privateKeyToAccount(ANVIL_KEYS[0]!), verifier: privateKeyToAccount(ANVIL_KEYS[3]!).address })).address;
});
const homes: string[] = [];
afterAll(async () => {
  await anvil?.stop();
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});
const home = () => {
  const h = mkdtempSync(join(tmpdir(), "fabswarm-autopilot-test-"));
  homes.push(h);
  return h;
};
const KEY = ANVIL_KEYS[1]!;

describe("clientCtx", () => {
  test("no chain variables: phase 1, local/HBAR, the API's board", async () => {
    const ctx = await clientCtx({ PCBX_API_URL: "http://127.0.0.1:1" }, KEY, home());
    expect(ctx.network).toBe("local");
    expect(ctx.asset).toBe("HBAR");
    await expect(ctx.ports.board.getJob(1)).rejects.not.toMatchObject({ code: "NO_JOB" }); // an unreachable API, not a chain
  });

  test("chain variables: the ctx is on chain:31337, the asset follows the units, and the board is the contract's", async () => {
    const env = { PCBX_API_URL: "http://127.0.0.1:1", PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: contract };
    const hedera = await clientCtx({ ...env, PCBX_CHAIN_UNITS: "scaled" }, KEY, home());
    expect(hedera.network).toBe("chain:31337");
    expect(hedera.asset).toBe("HBAR");
    await expect(hedera.ports.board.getJob(1)).rejects.toMatchObject({ code: "NO_JOB" });
    const native = await clientCtx(env, KEY, home());
    expect(native.network).toBe("chain:31337");
    expect(native.asset).toBe("ETH");
  });

  test("PCBX_RATINGS_ADDRESS gives the ctx the Ratings contract (signed with the client key); without it there is none", async () => {
    const env = { PCBX_API_URL: "http://127.0.0.1:1", PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: contract };
    expect((await clientCtx(env, KEY, home())).ratings).toBeUndefined();
    const wallet = createWalletClient({ chain: foundry, transport: http(anvil.rpcUrl), account: privateKeyToAccount(ANVIL_KEYS[0]!) });
    const hash = await wallet.sendTransaction({ data: ratingsDeployData(contract as `0x${string}`) });
    const ratings = (await createPublicClient({ chain: foundry, transport: http(anvil.rpcUrl) }).waitForTransactionReceipt({ hash })).contractAddress!;
    const ctx = await clientCtx({ ...env, PCBX_RATINGS_ADDRESS: ratings }, KEY, home());
    expect(await ctx.ratings!.scoreOf("0x00000000000000000000000000000000000000a1", "manufacturer")).toMatchObject({ count: 0 });
    // the client key signs: a rating of an unknown job reaches the contract and is refused there (simulated, nothing spent)
    await expect(ctx.ratings!.rate({ from: ctx.account.address, jobId: 1, subject: "0x00000000000000000000000000000000000000a1", role: "manufacturer", score: 5 })).rejects.toMatchObject({ code: expect.any(String) });
  });

  test("only one chain variable is refused, never a silent fall back to phase 1", async () => {
    await expect(clientCtx({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl }, KEY, home())).rejects.toBeInstanceOf(ChainConfigError);
    await expect(clientCtx({ PCBX_JOBBOARD_ADDRESS: contract }, KEY, home())).rejects.toBeInstanceOf(ChainConfigError);
  });
});
