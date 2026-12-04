// main.ts in chain mode: with PCBX_CHAIN_RPC_URL + PCBX_JOBBOARD_ADDRESS the designer builds its kit ports (board and
// payments) from the chain; with only one of them it refuses; the key never reaches the logs. Runs the real main.ts as a
// child process against a throwaway anvil.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ANVIL_KEYS, deployJobBoard, startAnvil, type Anvil } from "@fabswarm/adapter-evm/testing";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const KEY = ANVIL_KEYS[1]!;
let anvil: Anvil;
let contract: string;
beforeAll(async () => {
  anvil = await startAnvil();
  contract = (await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: privateKeyToAccount(ANVIL_KEYS[0]!), verifier: privateKeyToAccount(ANVIL_KEYS[3]!).address })).address;
});
afterAll(async () => {
  await anvil?.stop();
  rmSync(KIT_HOME, { recursive: true, force: true });
});

const KIT_HOME = mkdtempSync(join(tmpdir(), "fabswarm-designer-chain-"));
const ARGS = ["--strategy", "greedy"];
const baseEnv = (over: Record<string, string | undefined>) => ({ PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot, TMPDIR: tmpdir(), PCBX_AGENT_KEY: KEY, PCBX_API_URL: "http://127.0.0.1:1", PCBX_POLL_SECONDS: "0.2", PCBX_KIT_HOME: KIT_HOME, ...over }) as Record<string, string>;

async function runFor(env: Record<string, string>, ms = 1500): Promise<{ out: string; stop(): Promise<void> }> {
  const child: ChildProcess = spawn(process.execPath, [main, ...ARGS], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout!.on("data", (d: Buffer) => (out += d));
  child.stderr!.on("data", (d: Buffer) => (out += d));
  const stop = () => new Promise<void>((r) => { if (child.exitCode !== null) return r(); child.once("exit", () => r()); child.kill("SIGTERM"); });
  for (let i = 0; i < 200 && !/polling/.test(out) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, ms)); // let it poll a few times
  return { out, stop };
}

describe("designer main.ts chain mode", () => {
  test("both variables: polls the CHAIN's board (no 'poll failed' although the API at :1 is unreachable), says it is in chain mode, never prints the key", async () => {
    const r = await runFor(baseEnv({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: contract }));
    try {
      expect(r.out).toMatch(/polling/);
      expect(r.out).toContain("chain mode: chain:31337");
      expect(r.out).toContain(contract.toLowerCase());
      expect(r.out).not.toMatch(/poll failed/);
      expect(r.out).not.toContain(KEY.slice(2));
      expect(r.out).not.toContain(anvil.rpcUrl);
    } finally {
      await r.stop();
    }
  }, 30_000);

  test("neither variable: phase 1 polls the API (here unreachable, so 'poll failed'), no chain mention", async () => {
    const r = await runFor(baseEnv({}));
    try {
      expect(r.out).toMatch(/poll failed/);
      expect(r.out).not.toMatch(/chain mode/);
    } finally {
      await r.stop();
    }
  }, 30_000);

  test("only the RPC URL: refused (exit 1), names the missing variable, does not start", () => {
    const r = spawnSync(process.execPath, [main, ...ARGS], { env: baseEnv({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl }), encoding: "utf8", timeout: 20_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/PCBX_JOBBOARD_ADDRESS.*is required/);
    expect(r.stdout).not.toMatch(/polling/);
  });

  test("only the contract address: refused, names the missing variable", () => {
    const r = spawnSync(process.execPath, [main, ...ARGS], { env: baseEnv({ PCBX_JOBBOARD_ADDRESS: contract }), encoding: "utf8", timeout: 20_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/PCBX_CHAIN_RPC_URL.*is required/);
  });

  test("a node that does not answer: refused, names the RPC variable, neither the URL nor the key is printed", () => {
    const url = "http://127.0.0.1:1/SECRETPATH";
    const r = spawnSync(process.execPath, [main, ...ARGS], { env: baseEnv({ PCBX_CHAIN_RPC_URL: url, PCBX_JOBBOARD_ADDRESS: contract }), encoding: "utf8", timeout: 20_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("PCBX_CHAIN_RPC_URL");
    expect(r.stderr + r.stdout).not.toContain("SECRETPATH");
    expect(r.stderr + r.stdout).not.toContain(KEY.slice(2));
  });
});
