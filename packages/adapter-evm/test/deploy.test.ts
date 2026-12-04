// contracts/script/deploy.sh against a local anvil: the same script that deploys to Hedera testnet later.
// The key is read from the environment only; it must not appear in output or in anything written to disk.
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getAddress, type Address } from "viem";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { jobBoardAbi } from "../src/abi.ts";
import { ANVIL_KEYS, startAnvil, testClients, type Anvil } from "../src/testing.ts";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("../../../contracts/script/deploy.sh", import.meta.url));
const CONTRACTS = fileURLToPath(new URL("../../../contracts/", import.meta.url));
const VERIFIER = "0x00000000000000000000000000000000000000fe";

let anvil: Anvil;
beforeAll(async () => {
  anvil = await startAnvil();
});
afterAll(async () => anvil?.stop());

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? filesUnder(p) : [p];
  });
}

describe("contracts/script/deploy.sh", () => {
  test("deploys JobBoard with the verifier from env and never prints or writes the key", async () => {
    const key = ANVIL_KEYS[3]!;
    const out = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "fabswarm-deploy-"));
    const { stdout, stderr } = await run("bash", [SCRIPT], {
      env: { ...process.env, RPC_URL: anvil.rpcUrl, DEPLOYER_PRIVATE_KEY: key, VERIFIER_ADDRESS: VERIFIER, FOUNDRY_BROADCAST: join(out, "broadcast") },
      cwd: CONTRACTS,
    });
    const m = /JOBBOARD_ADDRESS=(0x[0-9a-fA-F]{40})/.exec(stdout);
    expect(m, stdout).not.toBeNull();
    const address = getAddress(m![1]!) as Address;
    const c = testClients(anvil.rpcUrl);
    expect(await c.public.getCode({ address })).toMatch(/^0x[0-9a-f]{100,}$/);
    expect(await c.public.readContract({ address, abi: jobBoardAbi, functionName: "verifier" })).toBe(getAddress(VERIFIER));
    expect(await c.public.readContract({ address, abi: jobBoardAbi, functionName: "owner" })).toBe("0x90F79bf6EB2c4f870365E785982E1f101E93b906");

    const bare = key.slice(2).toLowerCase();
    expect((stdout + stderr).toLowerCase()).not.toContain(bare);
    const written = filesUnder(out);
    expect(written.length).toBeGreaterThan(0); // forge's broadcast record
    for (const f of written) expect(readFileSync(f, "utf8").toLowerCase()).not.toContain(bare);
    for (const f of filesUnder(join(CONTRACTS, "cache")).filter((f) => f.endsWith(".json"))) {
      expect(readFileSync(f, "utf8").toLowerCase()).not.toContain(bare);
    }
  });

  test("refuses to run without RPC_URL, DEPLOYER_PRIVATE_KEY and VERIFIER_ADDRESS", async () => {
    const env = { ...process.env };
    delete env.RPC_URL;
    delete env.DEPLOYER_PRIVATE_KEY;
    delete env.VERIFIER_ADDRESS;
    await expect(run("bash", [SCRIPT], { env, cwd: CONTRACTS })).rejects.toMatchObject({ code: 1 });
  });
});
