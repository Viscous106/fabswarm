// The phase-2 market wiring for the chain e2e (chain-cycle.test.ts): the job board is the JobBoard contract on a
// LOCAL anvil (EvmJobBoard), money moves as native transfers (ChainPayments / ChainPaymentVerifier), and only the
// files and the registry stay on the in-process local API.
//
//   - every actor talks to the chain with ITS OWN key: the client, each designer, the verifier and each manufacturer
//     get their own EvmJobBoard / ChainPayments; the contract's verifier is the verifier actor's address;
//   - the registry publishes each actor's EVM address (`addr`) and each payee's `eth.fabswarm.hedera-account`;
//   - units: 1 port unit (tinybar) = 10^10 wei, in the transaction value AND inside the contract, so a missing
//     conversion anywhere shows up in the balances (anvil cannot model Hedera's split: weibars over JSON-RPC,
//     tinybars inside contracts);
//   - the clock: deadlines are block.timestamp. anvil mines one block per transaction, each exactly 1 s after the
//     last (setBlockTimestampInterval 1), so chain time moves only when blocks are mined and the test drives it with
//     evm_setNextBlockTimestamp + evm_mine. The kit and the verifier take a synchronous now(); it reads `clock.t`, the
//     latest block's timestamp, re-read before EVERY HTTP hop (the routed fetch syncs it), so whatever an agent
//     decides is decided on the chain's time as of that moment.
//
// Nothing here touches Hedera, x402 or a mirror node. With `ens: true` the registry is ENSv2 on a fork of Sepolia
// (ensFork.ts) instead of the local API: every name, rule, rate card and address is read from ENS.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ChainPayments, ChainPaymentVerifier, EvmJobBoard, type Units } from "@fabswarm/adapter-evm";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "@fabswarm/adapter-evm/testing";
import { createCtx, type KitCtx } from "@fabswarm/agent-kit";
import { makeApi } from "@fabswarm/api/testing";
import seedFile from "@fabswarm/api/seed" with { type: "json" };
import { HttpFiles, HttpRegistry, type Address, type Hex, type RegistryPort } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { createManufacturer } from "@fabswarm/manufacturer";
import type { RunOptions, RunResult } from "@fabswarm/pipeline-client";
import { generateEnv, parseActors, parseEnv, type Actor, type ActorId } from "@fabswarm/scripts/keys";
import { createVerifierApp } from "@fabswarm/verifier";
import { privateKeyToAccount } from "viem/accounts";
import { ensFork, type EnsFork } from "./ensFork.ts";

export const API = "http://api.test";
export const UNITS: Units = Object.freeze({ rpcPerUnit: 10n ** 10n, contractPerUnit: 10n ** 10n });
export const U = UNITS.rpcPerUnit; // wei per port unit
// Start balances in port units (the seed script's targets); the verifier and the mill hold gas money only, the sim nothing.
export const START = { client: 10_000_000_000n, d1: 200_000_000n, d2: 200_000_000n, d3: 200_000_000n, verifier: 100_000_000n, mill: 100_000_000n, sim: 0n } as const;
const POLL_MS = 25;

export type RunPipeline = (args: string[], opts: RunOptions) => Promise<RunResult>;

const dirs: string[] = [];
export const tmp = (prefix: string) => (dirs.push(mkdtempSync(join(tmpdir(), prefix))), dirs.at(-1)!);
export function cleanupTmp(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

// Compile contracts/ with forge and the local solc, exactly like the adapter's globalSetup. Throws (never skips) when
// Foundry or solc is missing: these tests are meant to run on every `make test`.
export function buildContracts(): void {
  const cwd = fileURLToPath(new URL("../../../contracts/", import.meta.url));
  let solc = process.env.FOUNDRY_SOLC;
  if (!solc) {
    try {
      // `command -v` is POSIX shell; Windows has `where` (it may print several matches: the first is the one that runs)
      const found = process.platform === "win32" ? execFileSync("where", ["solc"], { encoding: "utf8" }) : execFileSync("sh", ["-c", "command -v solc"], { encoding: "utf8" });
      solc = found.split(/\r?\n/)[0]!.trim() || undefined;
    } catch {
      solc = undefined;
    }
  }
  try {
    execFileSync("forge", ["build"], { cwd, stdio: "pipe", env: { ...process.env, ...(solc ? { FOUNDRY_SOLC: solc } : {}) } });
  } catch (e) {
    const err = e as { stderr?: Buffer; message: string };
    throw new Error(
      `the chain e2e needs Foundry (forge, anvil) and solc 0.8.33 on PATH; \`forge build\` failed in ${cwd}: ${err.stderr?.toString() || err.message}`,
    );
  }
}

export interface ChainTx {
  hash: Hex;
  blockNumber: bigint;
  from: Address;
  to: Address | null;
  value: bigint;
  input: Hex;
  fee: bigint; // gasUsed * effectiveGasPrice, paid by `from`
  status: "success" | "reverted";
}

export interface MarketOptions {
  runPipeline: RunPipeline; // for the verifier's `verify` and the manufacturers' `export`
  image: string;
  contractVerifier?: ActorId; // whose address the contract accepts scores from (default: the verifier actor)
  ens?: boolean; // the registry is ENS on a Sepolia fork (needs a Sepolia RPC), not the local API
}

export async function chainMarket(o: MarketOptions) {
  const anvil: Anvil = await startAnvil();
  const c = testClients(anvil.rpcUrl);
  await c.test.setBlockTimestampInterval({ interval: 1 });

  const actors = parseActors(parseEnv(generateEnv()), "fabswarm.eth");
  const by = (id: ActorId): Actor => actors.find((a) => a.id === id)!;
  const deployer = privateKeyToAccount(ANVIL_KEYS[0]!); // anvil's prefunded account: deploys, never takes part
  const deployed = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer, verifier: by(o.contractVerifier ?? "verifier").address });
  for (const a of actors) await c.test.setBalance({ address: a.address, value: START[a.id] * U });
  const startBlock = await c.public.getBlockNumber();

  // ---- the chain clock: the latest block's timestamp, cached for the synchronous now() the kit and verifier take
  const clock = {
    t: 0,
    async sync(): Promise<number> {
      clock.t = Number((await c.public.getBlock({ blockTag: "latest" })).timestamp);
      return clock.t;
    },
  };
  await clock.sync();
  // Mine one empty block at exactly t (deadlines are crossed this way, never by waiting).
  const setTime = async (t: number) => {
    await c.test.setNextBlockTimestamp({ timestamp: BigInt(t) });
    await c.test.mine({ blocks: 1 });
    await clock.sync();
  };

  // ---- files and registry on the local API (its job board and ledger are never used)
  const api = makeApi({ t0: 1000 });
  api.registry.seed(seedFile.records);
  for (const a of actors) {
    if (!a.name) continue;
    api.registry.setText(a.name, "addr", a.address);
    if (a.id === "mill" || a.id === "sim" || a.id === "verifier") api.registry.setText(a.name, "eth.fabswarm.hedera-account", a.address);
  }

  // ---- every HTTP hop (API, verifier, manufacturers) is routed in-process and first re-reads the chain clock
  const apps: Record<string, { request: (url: string, init?: RequestInit) => Response | Promise<Response> }> = {};
  const routed = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const app = apps[new URL(url).origin];
    if (!app) throw new TypeError(`nothing listens at ${url}`);
    await clock.sync();
    return app.request(url, init);
  }) as typeof fetch;
  apps[API] = { request: (u, i) => api.fetch(u, i) };
  const files = new HttpFiles(API, routed);
  const ens: EnsFork | null = o.ens ? await ensFork({ actors, seed: seedFile.records }).catch(async (e: unknown) => (await anvil.stop(), Promise.reject(e))) : null;
  const registry: RegistryPort = ens ? ens.registry : new HttpRegistry(API, routed);

  const chain = { rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, units: UNITS, pollingInterval: POLL_MS };
  const boardOf = (id: ActorId) => new EvmJobBoard({ ...chain, contractAddress: deployed.address, fromBlock: deployed.blockNumber, privateKey: by(id).key });
  const paymentsOf = (id: ActorId) => new ChainPayments({ ...chain, privateKey: by(id).key });
  // What chainPortsFromEnv gives the real services: quotes name `chain:<id>` and the chain's asset, and the verifier is pinned to that network.
  const network = `chain:${ANVIL_CHAIN_ID}`;
  const asset = "ETH";
  const paymentVerifier = () => new ChainPaymentVerifier({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, units: UNITS, pollingInterval: POLL_MS, network });
  const reader = boardOf("client"); // any actor's board reads the same chain

  const verifier = createVerifierApp({
    board: boardOf("verifier"), registry, files, paymentVerifier: paymentVerifier(), claims: new MemoryClaims(), address: by("verifier").address,
    name: "verifier.fabswarm.eth", image: o.image, runPipeline: o.runPipeline, now: () => clock.t, workDir: tmp("fabswarm-chain-verify-"), network, asset,
  });
  const mfr = (id: "mill" | "sim", cheat: number) =>
    createManufacturer({ name: `${id}.fabswarm.eth`, address: by(id).address, cheat, simulate: true, printSeconds: 0 }, {
      board: boardOf(id), registry, files, paymentVerifier: paymentVerifier(), claims: new MemoryClaims(), runPipeline: o.runPipeline, image: o.image,
      sleep: async () => {}, workDir: tmp(`fabswarm-chain-print-${id}-`), network, asset,
    });
  const mill = mfr("mill", 1);
  const sim = mfr("sim", 1.4);
  apps["http://localhost:8788"] = verifier;
  apps["http://localhost:8791"] = mill.app;
  apps["http://localhost:8792"] = sim.app;

  // A kit context whose ports are built by hand: the chain board and chain payments signed with this actor's key.
  // createCtx takes the ports together with the network and asset they pay in (it refuses ports without them).
  const ctxOf = (id: ActorId): KitCtx =>
    createCtx({
      apiUrl: API, key: by(id).key, home: tmp(`fabswarm-chain-kit-${id}-`), fetch: routed, now: () => clock.t,
      ports: { board: boardOf(id), files, registry, payments: paymentsOf(id) }, network, asset,
    });

  // ---- reading the chain back
  const balance = (a: Address) => c.public.getBalance({ address: a });
  // Every transaction mined since the actors were funded, with its fee.
  async function history(): Promise<ChainTx[]> {
    const out: ChainTx[] = [];
    const head = await c.public.getBlockNumber();
    for (let n = startBlock + 1n; n <= head; n++) {
      const b = await c.public.getBlock({ blockNumber: n, includeTransactions: true });
      for (const tx of b.transactions) {
        const r = await c.public.getTransactionReceipt({ hash: tx.hash });
        out.push({
          hash: tx.hash, blockNumber: n, from: tx.from.toLowerCase() as Address, to: tx.to ? (tx.to.toLowerCase() as Address) : null, value: tx.value, input: tx.input,
          fee: r.gasUsed * r.effectiveGasPrice, status: r.status,
        });
      }
    }
    return out;
  }
  const feesOf = (txs: ChainTx[], a: Address) => txs.filter((t) => t.from === a.toLowerCase()).reduce((s, t) => s + t.fee, 0n);

  return {
    anvil, c, actors, by, network, asset, contract: deployed.address, fromBlock: deployed.blockNumber, clock, setTime, api, files, registry, reader, boardOf, paymentsOf,
    verifier, mill, sim, ctxOf, routed, balance, history, feesOf, ens,
    // Put another app behind an endpoint (e.g. one that replays an old quote); returns a function that puts the old one back.
    serve(origin: string, app: (typeof apps)[string]): () => void {
      const before = apps[origin];
      apps[origin] = app;
      return () => {
        if (before) apps[origin] = before;
        else delete apps[origin];
      };
    },
    async stop() {
      await Promise.all([anvil.stop(), ens?.stop()]);
    },
  };
}

export type ChainMarket = Awaited<ReturnType<typeof chainMarket>>;
