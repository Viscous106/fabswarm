// main.ts in chain mode: with PCBX_CHAIN_RPC_URL + PCBX_JOBBOARD_ADDRESS the manufacturer builds its board and payment
// verifier from the chain; with only one of them it refuses; the key never reaches the logs. Runs the real main.ts as a
// child process against a throwaway anvil.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { ANVIL_KEYS, deployJobBoard, startAnvil, type Anvil } from "@fabswarm/adapter-evm/testing";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const KEY = ANVIL_KEYS[2]!;
let anvil: Anvil;
let contract: string;
beforeAll(async () => {
  anvil = await startAnvil();
  contract = (await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: privateKeyToAccount(ANVIL_KEYS[0]!), verifier: privateKeyToAccount(ANVIL_KEYS[3]!).address })).address;
});
afterAll(async () => anvil?.stop());

const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
const ARGS = ["--name", "mill.fabswarm.eth", "--simulate"];
const baseEnv = (over: Record<string, string | undefined>) => ({ PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot, PCBX_AGENT_KEY: KEY, PCBX_API_URL: "http://127.0.0.1:1", ...over }) as Record<string, string>;

async function runUntilListening(env: Record<string, string>): Promise<{ out: string; health: number; port: number; stop(): Promise<void> }> {
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, [main, ...ARGS, "--port", String(port)], { env: { ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout!.on("data", (d: Buffer) => (out += d));
  child.stderr!.on("data", (d: Buffer) => (out += d));
  const stop = () => new Promise<void>((r) => { if (child.exitCode !== null) return r(); child.once("exit", () => r()); child.kill("SIGTERM"); });
  for (let i = 0; i < 200 && !/listening/.test(out) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
  const health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.status).catch(() => 0);
  return { out, health, port, stop };
}

describe("manufacturer main.ts chain mode", () => {
  test("both variables: starts, says it is in chain mode on chain:31337 with the contract, and never prints the key", async () => {
    const r = await runUntilListening(baseEnv({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: contract }));
    try {
      expect(r.out).toMatch(/listening/);
      expect(r.out).toContain("chain mode: chain:31337");
      expect(r.out).toContain(contract.toLowerCase());
      expect(r.health).toBe(200);
      expect(r.out).not.toContain(KEY.slice(2));
      expect(r.out).not.toContain(anvil.rpcUrl);
    } finally {
      await r.stop();
    }
  }, 30_000);

  test("its board is the chain's: an unknown job is a 404 NO_JOB read from the contract (the API at :1 is unreachable)", async () => {
    const r = await runUntilListening(baseEnv({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: contract }));
    try {
      const res = await fetch(`http://127.0.0.1:${r.port}/print`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: 1 }) });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ code: "NO_JOB" });
    } finally {
      await r.stop();
    }
  }, 30_000);

  test("neither variable: phase 1, no chain mention", async () => {
    const r = await runUntilListening(baseEnv({}));
    try {
      expect(r.out).toMatch(/listening/);
      expect(r.out).not.toMatch(/chain mode/);
    } finally {
      await r.stop();
    }
  }, 30_000);

  test("only the RPC URL: refused (exit 1), names the missing variable, does not start", () => {
    const r = spawnSync(process.execPath, [main, ...ARGS], { env: baseEnv({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl }), encoding: "utf8", timeout: 20_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/PCBX_JOBBOARD_ADDRESS.*is required/);
    expect(r.stdout).not.toMatch(/listening/);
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
