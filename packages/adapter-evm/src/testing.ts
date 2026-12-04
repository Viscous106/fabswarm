// Test support: a throwaway anvil per test file, the compiled JobBoard artifact, and a deployer. Each anvil is
// spawned by the test process itself (a server started elsewhere would not be reachable in a sandbox) on a free
// port, and killed when the file is done.
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { createPublicClient, createTestClient, createWalletClient, http, type Abi, type Account, type Address, type Hex } from "viem";
import { chainFor } from "./clients.ts";

export const ANVIL_CHAIN_ID = 31337;

// anvil's default mnemonic ("test test ... junk"), accounts 0..3. Public, well-known test keys: never fund on a real network.
export const ANVIL_KEYS: readonly Hex[] = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
];

export const ARTIFACT_PATH = fileURLToPath(new URL("../../../contracts/out/JobBoard.sol/JobBoard.json", import.meta.url));

export function loadJobBoardArtifact(): { abi: Abi; bytecode: Hex } {
  let raw: string;
  try {
    raw = readFileSync(ARTIFACT_PATH, "utf8");
  } catch {
    throw new Error(`JobBoard artifact missing at ${ARTIFACT_PATH}: run \`forge build\` in contracts/ (see contracts/README.md)`);
  }
  const j = JSON.parse(raw) as { abi: Abi; bytecode: { object: Hex } };
  return { abi: j.abi, bytecode: j.bytecode.object };
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const a = srv.address();
      const port = typeof a === "object" && a ? a.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export interface Anvil {
  rpcUrl: string;
  stop(): Promise<void>;
}

export async function startAnvil(extraArgs: string[] = []): Promise<Anvil> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = await freePort();
    const rpcUrl = `http://127.0.0.1:${port}`;
    let child: ChildProcess;
    try {
      child = spawn("anvil", ["--port", String(port), "--host", "127.0.0.1", "--chain-id", String(ANVIL_CHAIN_ID), "--silent", ...extraArgs], {
        stdio: ["ignore", "ignore", "pipe"],
      });
    } catch (e) {
      throw new Error(`could not start anvil (is Foundry installed?): ${String(e)}`);
    }
    let stderr = "";
    child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
    const spawnError = new Promise<never>((_, reject) => child.once("error", (e) => reject(new Error(`could not start anvil (is Foundry installed?): ${e.message}`))));
    const ready = (async () => {
      for (let i = 0; i < 200; i++) {
        if (child.exitCode !== null) return false;
        try {
          const r = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' });
          if (r.ok) return true;
        } catch {
          /* not listening yet */
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    })();
    if (await Promise.race([ready, spawnError])) {
      return {
        rpcUrl,
        stop: () =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null) return resolve();
            child.once("exit", () => resolve());
            child.kill("SIGTERM");
          }),
      };
    }
    child.kill("SIGKILL");
    if (attempt === 2) throw new Error(`anvil did not become ready on ${rpcUrl}: ${stderr}`);
  }
  throw new Error("unreachable");
}

export function testClients(rpcUrl: string) {
  const chain = chainFor(ANVIL_CHAIN_ID, rpcUrl);
  const transport = http(rpcUrl);
  return {
    public: createPublicClient({ chain, transport, cacheTime: 0 }),
    test: createTestClient({ chain, transport, mode: "anvil" }),
    wallet: createWalletClient({ chain, transport }),
  };
}

// Deploy a fresh JobBoard from the forge artifact. Returns its address and deployment block (the first block
// an event source needs to scan).
export async function deployJobBoard(p: { rpcUrl: string; deployer: Account | Address; verifier: Address }): Promise<{ address: Address; blockNumber: bigint }> {
  const { abi, bytecode } = loadJobBoardArtifact();
  const c = testClients(p.rpcUrl);
  const hash = await c.wallet.deployContract({ abi, bytecode, args: [p.verifier], account: p.deployer, chain: c.wallet.chain });
  const r = await c.public.waitForTransactionReceipt({ hash });
  if (r.status !== "success" || !r.contractAddress) throw new Error(`JobBoard deployment failed: ${hash}`);
  return { address: r.contractAddress, blockNumber: r.blockNumber };
}
