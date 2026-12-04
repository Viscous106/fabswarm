// The kit's MCP server (src/main.ts) in chain mode: PCBX_CHAIN_RPC_URL + PCBX_JOBBOARD_ADDRESS make its board and payments the
// chain's, signed with PCBX_AGENT_KEY. Only one of the two is refused; the key and the RPC URL never reach the output.
// Runs the real main.ts over stdio against a throwaway anvil, the way `claude mcp add` runs it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ANVIL_KEYS, deployJobBoard, startAnvil, type Anvil } from "@fabswarm/adapter-evm/testing";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const KEY = ANVIL_KEYS[1]!;
let anvil: Anvil;
let contract: string;
let home: string;
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "fabswarm-kit-chain-"));
  anvil = await startAnvil();
  contract = (await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: privateKeyToAccount(ANVIL_KEYS[0]!), verifier: privateKeyToAccount(ANVIL_KEYS[3]!).address })).address;
});
afterAll(async () => {
  await anvil?.stop();
  rmSync(home, { recursive: true, force: true });
});

const baseEnv = (over: Record<string, string> = {}): Record<string, string> => ({
  PATH: process.env.PATH ?? "", ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), TMPDIR: tmpdir(), PCBX_AGENT_KEY: KEY, PCBX_KIT_HOME: home, PCBX_API_URL: "http://127.0.0.1:1", ...over,
});
type ToolResult = { isError?: boolean; content: { text: string }[] };

describe("kit main.ts chain mode", () => {
  test("both variables: job_status reads the CHAIN (an unknown job is NO_JOB, not an unreachable API), doctor does not look for a ledger balance, and nothing secret is printed", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath, args: [main], env: baseEnv({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: contract }), stderr: "pipe",
    });
    let stderr = "";
    transport.stderr?.on("data", (d: Buffer) => (stderr += d));
    const client = new Client({ name: "chain-main-test", version: "0" });
    await client.connect(transport);
    try {
      const st = (await client.callTool({ name: "job_status", arguments: { jobId: 1 } })) as ToolResult;
      expect(st.isError).toBe(true);
      expect(st.content[0]!.text).toMatch(/NO_JOB/);
      expect(st.content[0]!.text).not.toMatch(/fetch failed|ECONNREFUSED/);
      const doc = (await client.callTool({ name: "doctor", arguments: {} })) as ToolResult;
      expect(doc.content[0]!.text).toMatch(/not checked \(chain mode\)/);
    } finally {
      await client.close();
    }
    expect(stderr).toContain("chain mode: chain:31337");
    expect(stderr).toContain(contract.toLowerCase());
    for (const secret of [KEY.slice(2), anvil.rpcUrl]) expect(stderr).not.toContain(secret);
  }, 40_000);

  test("only the RPC URL: refused (exit 1) naming the missing variable", () => {
    const r = spawnSync(process.execPath, [main], { env: baseEnv({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl }), encoding: "utf8", timeout: 20_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/PCBX_JOBBOARD_ADDRESS.*is required/);
  });

  test("only the contract address: refused naming the missing variable", () => {
    const r = spawnSync(process.execPath, [main], { env: baseEnv({ PCBX_JOBBOARD_ADDRESS: contract }), encoding: "utf8", timeout: 20_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/PCBX_CHAIN_RPC_URL.*is required/);
  });

  test("a node that does not answer: refused naming the RPC variable; neither the URL path nor the key is printed", () => {
    const r = spawnSync(process.execPath, [main], { env: baseEnv({ PCBX_CHAIN_RPC_URL: "http://127.0.0.1:1/SECRETPATH", PCBX_JOBBOARD_ADDRESS: contract }), encoding: "utf8", timeout: 20_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("PCBX_CHAIN_RPC_URL");
    expect(r.stderr + r.stdout).not.toContain("SECRETPATH");
    expect(r.stderr + r.stdout).not.toContain(KEY.slice(2));
  });
});
