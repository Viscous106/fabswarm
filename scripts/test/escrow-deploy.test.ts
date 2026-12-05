// escrow-deploy: PrintEscrow next to a JobBoard on a throwaway anvil; then chainPortsFromEnv with PCBX_ESCROW_ADDRESS
// switches the print payment to locks (and keeps fees as plain transfers).
import { ANVIL_KEYS, deployJobBoard, startAnvil, type Anvil } from "@fabswarm/adapter-evm/testing";
import { chainPortsFromEnv, EscrowPayments } from "@fabswarm/adapter-evm";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { deployEscrow } from "../src/escrow-deploy.ts";

let anvil: Anvil;
beforeAll(async () => {
  anvil = await startAnvil();
});
afterAll(async () => anvil?.stop());

describe("escrow-deploy", () => {
  test("deploys PrintEscrow linked to the board; chain ports then lock prints", async () => {
    const owner = privateKeyToAccount(ANVIL_KEYS[0]!);
    const b = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner, verifier: privateKeyToAccount(ANVIL_KEYS[3]!).address });
    const r = await deployEscrow({ rpcUrl: anvil.rpcUrl, board: b.address, key: ANVIL_KEYS[1]! });
    expect(r.address).toMatch(/^0x[0-9a-f]{40}$/);
    expect(r.chainId).toBe(31337);
    const env = { PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: b.address, PCBX_CHAIN_UNITS: "native", PCBX_ESCROW_ADDRESS: r.address };
    const ports = await chainPortsFromEnv(env, { key: ANVIL_KEYS[1]! });
    expect(ports.escrow?.cfg.escrow).toBe(r.address);
    expect(ports.payments).toBeInstanceOf(EscrowPayments);
    await expect(chainPortsFromEnv({ ...env, PCBX_ESCROW_ADDRESS: b.address.replace(/.$/, "0") }, { key: ANVIL_KEYS[1]! })).rejects.toThrow(/PCBX_ESCROW_ADDRESS/);
  }, 60_000);

  test("refuses a board address with no code", async () => {
    await expect(deployEscrow({ rpcUrl: anvil.rpcUrl, board: "0x00000000000000000000000000000000000000b0", key: ANVIL_KEYS[1]! })).rejects.toThrow(/no JobBoard code/);
  });
});
