// ratings-deploy against a throwaway anvil: it deploys Ratings next to a real JobBoard, prints what the stack needs and never
// the key; it refuses a mainnet chain id, a board without code and a missing key before sending anything.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { deployJobBoard, startAnvil, ANVIL_KEYS, type Anvil } from "@fabswarm/adapter-evm/testing";
import { EvmRatings, makeClients } from "@fabswarm/adapter-evm";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { deployRatings, explorerLinks } from "../src/ratings-deploy.ts";

let anvil: Anvil;
let board: string;
beforeAll(async () => {
  anvil = await startAnvil();
  board = (await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: privateKeyToAccount(ANVIL_KEYS[0]!), verifier: privateKeyToAccount(ANVIL_KEYS[3]!).address })).address;
});
afterAll(async () => anvil?.stop());

const KEY = ANVIL_KEYS[1]!;
const quiet = () => {};

describe("deployRatings", () => {
  test("deploys next to the board with the client key by default; the contract reads that board and answers scoreOf", async () => {
    const d = await deployRatings({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: board, PCBX_KEY_CLIENT: KEY }, quiet);
    expect(d.chainId).toBe(31337);
    expect(d.deployer).toBe(privateKeyToAccount(KEY).address.toLowerCase());
    expect(d.block).toBeGreaterThan(0n);
    const r = new EvmRatings({ clients: makeClients({ rpcUrl: anvil.rpcUrl, chainId: 31337 }), address: d.address });
    expect(await r.scoreOf("0x00000000000000000000000000000000000000a1", "manufacturer")).toMatchObject({ count: 0 });
  });

  test("RATINGS_DEPLOYER_KEY_VAR names another variable", async () => {
    const d = await deployRatings({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: board, RATINGS_DEPLOYER_KEY_VAR: "OTHER_KEY", OTHER_KEY: ANVIL_KEYS[2]! }, quiet);
    expect(d.deployer).toBe(privateKeyToAccount(ANVIL_KEYS[2]!).address.toLowerCase());
  });

  test("refused before sending: no key, a malformed key (not echoed), a board with no code, a missing board", async () => {
    const base = { PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: board };
    await expect(deployRatings(base, quiet)).rejects.toThrow(/PCBX_KEY_CLIENT/);
    const bad = `0x${"zz".repeat(32)}`;
    const e = (await deployRatings({ ...base, PCBX_KEY_CLIENT: bad }, quiet).catch((x: Error) => x)) as Error;
    expect(e.message).not.toContain("zz".repeat(32));
    await expect(deployRatings({ ...base, PCBX_KEY_CLIENT: KEY, PCBX_JOBBOARD_ADDRESS: "0x00000000000000000000000000000000000000a1" }, quiet)).rejects.toThrow(/no contract code/);
    await expect(deployRatings({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_KEY_CLIENT: KEY }, quiet)).rejects.toThrow(/PCBX_JOBBOARD_ADDRESS/);
  });

  test("HashScan links on Hedera testnet, none elsewhere", () => {
    expect(explorerLinks(296, "0xab", "0xcd")).toEqual({ tx: "https://hashscan.io/testnet/transaction/0xab", contract: "https://hashscan.io/testnet/contract/0xcd" });
    expect(explorerLinks(31337, "0xab", "0xcd")).toBeNull();
  });

  test("as a command: stdout is exactly the two variables, and the key is in neither stream", () => {
    const script = fileURLToPath(new URL("../src/ratings-deploy.ts", import.meta.url));
    const r = spawnSync(process.execPath, [script], {
      env: { ...process.env, PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: board, PCBX_KEY_CLIENT: KEY }, encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim().split("\n")).toEqual([expect.stringMatching(/^PCBX_RATINGS_ADDRESS=0x[0-9a-f]{40}$/), expect.stringMatching(/^PCBX_RATINGS_DEPLOY_BLOCK=\d+$/)]);
    expect(r.stdout + r.stderr).not.toContain(KEY.slice(2));
  });
});

describe("mainnet", () => {
  test("chain 295 is refused unless PCBX_ALLOW_MAINNET=1 (checked against a node that says it is 295)", async () => {
    const { createServer } = await import("node:http");
    const srv = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const { id } = JSON.parse(body) as { id: number };
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", id, result: "0x127" })); // 295
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    try {
      await expect(deployRatings({ PCBX_CHAIN_RPC_URL: url, PCBX_JOBBOARD_ADDRESS: board, PCBX_KEY_CLIENT: KEY }, quiet)).rejects.toThrow(/PCBX_ALLOW_MAINNET/);
    } finally {
      srv.close();
    }
  });
});
