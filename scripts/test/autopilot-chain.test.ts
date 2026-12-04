// The autopilot's kit context: HTTP ports in phase 1, the chain's ports when PCBX_CHAIN_RPC_URL and PCBX_JOBBOARD_ADDRESS are set.
import { deployJobBoard, startAnvil, ANVIL_KEYS, type Anvil } from "@fabswarm/adapter-evm/testing";
import { ChainConfigError } from "@fabswarm/adapter-evm";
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

  test("only one chain variable is refused, never a silent fall back to phase 1", async () => {
    await expect(clientCtx({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl }, KEY, home())).rejects.toBeInstanceOf(ChainConfigError);
    await expect(clientCtx({ PCBX_JOBBOARD_ADDRESS: contract }, KEY, home())).rejects.toBeInstanceOf(ChainConfigError);
  });
});
