// External-chain mode of `make demo-chain` (PCBX_CHAIN_EXTERNAL=1, or `make demo-external`): the stack runs against a chain that
// ALREADY exists (Hedera testnet on the day). This file is the readiness gate in front of it. It reads only: it deploys nothing,
// funds nobody and signs nothing, and it never prints a private key (actors are shown by address) or the RPC URL (hosted
// endpoints put an API key in the path).
//
//   node scripts/src/external-check.ts --config-only   validate the environment (no network); demo.sh runs this first
//   node scripts/src/external-check.ts                 the full check: chain id, units, start block, the contract, every actor's balance
//   ... --chain-id-file <path>                         also writes the node's chain id there (demo.sh names its persistent database by it)
//
// Environment: the SHELL's (or a file loaded into it on purpose, `set -a; . ./.env.hedera; set +a`). The keys file (PCBX_ENV_FILE,
// default .env.local) holds the actors' keys and nothing about a chain: chain settings in it are refused (chain-env.ts).
//   PCBX_CHAIN_RPC_URL       required: JSON-RPC endpoint (Hedera testnet: https://testnet.hashio.io/api)
//   PCBX_JOBBOARD_ADDRESS    required: the deployed JobBoard
//   PCBX_CHAIN_UNITS         required: native | hedera | scaled (scaled is demo-only and refused outside anvil, 31337)
//   PCBX_CHAIN_START_BLOCK   the contract's deployment block; required on every chain but 31337
//   PCBX_CHAIN_ID            optional; must match what the node says
//   PCBX_ALLOW_MAINNET       Hedera mainnet (295) is refused unless this is 1 (adapter-evm assertNotMainnet): the keys here would move real HBAR
//   PCBX_MIN_BALANCE         optional, port units (tinybars on Hedera, wei on native units): the minimum every actor must hold, replacing the
//                            defaults entirely (native gas allowance included); 0 accepts any non-empty balance
// Exit status: 0 ready, 1 not ready (the reasons on stderr, the funding table on stdout).
import { readFileSync, writeFileSync } from "node:fs";
import { assertNotMainnet, checkUnitsForChain, HEDERA_CHAIN_IDS, jobBoardAbi, LOCAL_DEV_CHAIN_IDS, unitsByName, UnitsMismatchError, type Units } from "@fabswarm/adapter-evm";
import type { Address } from "@fabswarm/core";
import { createPublicClient, formatEther, http } from "viem";
import { refuseChainVarsInKeysFile } from "./chain-env.ts";
import { FUNDING } from "./chain-setup.ts";
import { parseActors, parseEnv, type Actor, type ActorId } from "./keys.ts";

const UNIT_NAMES = "native, hedera, scaled";
const GAS_FLOOR_WEI = 10n ** 16n; // a native chain pays gas in the same coin: 0.01 ETH on top of the port-unit funding

export interface ExternalConfig {
  rpcUrl: string;
  contract: Address; // lower-case
  startBlock?: bigint;
  unitsName: string;
  units: Units;
  chainId?: number;
  minBalanceUnits?: number; // PCBX_MIN_BALANCE: replaces the per-actor default minimums
}

export class ExternalConfigError extends Error {
  problems: string[];
  constructor(problems: string[]) {
    super(`external chain mode is not configured:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ExternalConfigError";
    this.problems = problems;
  }
}

type Env = Record<string, string | undefined>;

// Pure: every problem at once, none of them quoting the URL.
export function parseExternalEnv(env: Env): ExternalConfig {
  const problems: string[] = [];
  const get = (k: string) => env[k]?.trim();

  const rpc = get("PCBX_CHAIN_RPC_URL");
  let rpcUrl = "";
  if (!rpc) problems.push("PCBX_CHAIN_RPC_URL is required (the chain's JSON-RPC endpoint; Hedera testnet: https://testnet.hashio.io/api)");
  else {
    try {
      const u = new URL(rpc);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("scheme");
      rpcUrl = rpc;
    } catch {
      problems.push("PCBX_CHAIN_RPC_URL is not an http(s) URL (it is not shown here: hosted endpoints carry an API key)");
    }
  }

  const addr = get("PCBX_JOBBOARD_ADDRESS");
  if (!addr) problems.push("PCBX_JOBBOARD_ADDRESS is required (the deployed JobBoard: the JOBBOARD_ADDRESS that contracts/script/deploy.sh printed)");
  else if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) problems.push("PCBX_JOBBOARD_ADDRESS must be a 0x-prefixed 20-byte address");

  const unitsName = get("PCBX_CHAIN_UNITS");
  const units = unitsName ? unitsByName(unitsName) : undefined;
  if (!unitsName) problems.push(`PCBX_CHAIN_UNITS is required: one of ${UNIT_NAMES} (hedera on Hedera)`);
  else if (!units) problems.push(`PCBX_CHAIN_UNITS must be one of ${UNIT_NAMES}, not "${unitsName.slice(0, 40)}"`);

  let startBlock: bigint | undefined;
  const sb = env.PCBX_CHAIN_START_BLOCK;
  if (sb !== undefined) {
    if (/^\d+$/.test(sb.trim())) startBlock = BigInt(sb.trim());
    else problems.push("PCBX_CHAIN_START_BLOCK must be a non-negative integer (the contract's deployment block)");
  }

  let chainId: number | undefined;
  const cid = env.PCBX_CHAIN_ID;
  if (cid !== undefined && cid.trim() !== "") {
    if (/^[1-9]\d{0,14}$/.test(cid.trim())) chainId = Number(cid.trim());
    else problems.push("PCBX_CHAIN_ID must be a positive integer (or unset: it is asked of the node)");
  }

  let minBalanceUnits: number | undefined;
  const mb = env.PCBX_MIN_BALANCE;
  if (mb !== undefined) {
    if (/^\d{1,15}$/.test(mb.trim())) minBalanceUnits = Number(mb.trim());
    else problems.push("PCBX_MIN_BALANCE must be a non-negative integer in port units (tinybars on Hedera), or unset for the defaults");
  }

  if (problems.length) throw new ExternalConfigError(problems);
  return { rpcUrl, contract: addr!.toLowerCase() as Address, ...(startBlock !== undefined ? { startBlock } : {}), unitsName: unitsName!, units: units!, ...(chainId !== undefined ? { chainId } : {}), ...(minBalanceUnits !== undefined ? { minBalanceUnits } : {}) };
}

// The indexer reads from the deployment block. From genesis it would crawl a whole chain's history block by block.
export function startBlockProblem(chainId: number, startBlock: bigint | undefined): string | undefined {
  if (LOCAL_DEV_CHAIN_IDS.includes(chainId)) return undefined;
  if (startBlock === undefined) return `PCBX_CHAIN_START_BLOCK is required on chain ${chainId}: the block the JobBoard was deployed in (its deployment receipt, or HashScan's "created at")`;
  if (startBlock === 0n) return `PCBX_CHAIN_START_BLOCK=0 on chain ${chainId} would read from genesis: use the deployment block`;
  return undefined;
}

// Real money: chain 295 is refused unless PCBX_ALLOW_MAINNET=1. The rule is adapter-evm's own (assertNotMainnet), the one every
// service and the autopilot apply, so the two cannot drift; this only turns its refusal into a problem line.
export function mainnetProblem(chainId: number, env: Env): string | undefined {
  try {
    assertNotMainnet(chainId, env);
    return undefined;
  } catch (e) {
    return (e as Error).message.replace(/^BAD_CONFIG: /, "");
  }
}

// Pure: what the node answered about the contract (`code`: eth_getCode; `verifierOnChain`: verifier(), undefined when the call failed).
export function contractProblems(i: { contract: string; code: string | undefined; verifierOnChain: string | undefined; verifierActor: string }): string[] {
  if (!i.code || i.code === "0x") return [`no contract code at ${i.contract} (PCBX_JOBBOARD_ADDRESS): wrong address, wrong chain, or the deployment has not landed yet`];
  if (!i.verifierOnChain) return [`the contract at ${i.contract} has code but verifier() could not be read: it is not a JobBoard (wrong address?)`];
  if (i.verifierOnChain.toLowerCase() !== i.verifierActor.toLowerCase()) {
    return [`the contract's verifier() is ${i.verifierOnChain.toLowerCase()} but the verifier actor (PCBX_KEY_VERIFIER) is ${i.verifierActor.toLowerCase()}: nobody could post scores. Redeploy with VERIFIER_ADDRESS=${i.verifierActor.toLowerCase()}, or fix the keys file`];
  }
  return [];
}

export interface FundingRow {
  id: ActorId;
  address: string;
  have: bigint; // the chain's own unit as eth_getBalance reports it (weibars on Hedera)
  want: bigint; // the recommended amount, same unit
  min: bigint; // the least the cycle needs, same unit
  status: "ok" | "low" | "short" | "empty"; // low only warns; short (below the minimum, dust included) and empty fail
}

// The least each actor needs for the cycle to run to its end, in port units: a few transactions' gas, the client also the bounty
// and the print (autopilot: 3 HBAR + 0.5442), the verifier more than a designer (it posts every score), a designer the verifier's
// fee. These are estimates from the local runs (a contract call on Hedera is expected to cost on the order of 0.05 HBAR): unverified
// live. `PCBX_MIN_BALANCE` replaces them all with one number.
export const MIN_FUNDING: Record<ActorId, number> = {
  client: 500_000_000, d1: 30_000_000, d2: 30_000_000, d3: 30_000_000, verifier: 50_000_000, mill: 20_000_000, sim: 10_000_000,
};

// The defaults, in the RPC's unit (weibars on Hedera; on a native chain, where a port unit is one wei, plus a gas allowance). An explicit
// PCBX_MIN_BALANCE replaces ALL of that, the allowance included: it is exactly that many port units (wei on native units), so 0 means
// "any non-empty balance" on every unit type (an empty actor always fails).
export const minimumBalance = (id: ActorId, units: Units, overrideUnits?: number): bigint =>
  overrideUnits !== undefined ? BigInt(overrideUnits) * units.rpcPerUnit : BigInt(MIN_FUNDING[id]) * units.rpcPerUnit + (units.rpcPerUnit === 1n ? GAS_FLOOR_WEI / 10n : 0n);

// What each actor should hold, in the RPC's unit: the same start balances `make demo-chain` gives (FUNDING, in port units) and, on a
// native chain where a port unit is a single wei, gas money on top.
export const recommendedBalance = (id: ActorId, units: Units): bigint => BigInt(FUNDING[id]) * units.rpcPerUnit + (units.rpcPerUnit === 1n ? GAS_FLOOR_WEI : 0n);

export function fundingRows(actors: Actor[], balances: Record<string, bigint>, units: Units, minBalanceUnits?: number): FundingRow[] {
  return actors.map((a) => {
    const have = balances[a.id] ?? 0n;
    const want = recommendedBalance(a.id, units);
    const min = minimumBalance(a.id, units, minBalanceUnits);
    return { id: a.id, address: a.address, have, want, min, status: have === 0n ? "empty" : have < min ? "short" : have < want ? "low" : "ok" };
  });
}

const coin = (units: Units) => (units.rpcPerUnit === 1n ? "ETH" : "HBAR");
const amount = (wei: bigint, units: Units) => `${formatEther(wei)} ${coin(units)}`;

// Addresses and amounts only: nothing here can hold a key.
export function renderFunding(rows: FundingRow[], units: Units): string {
  const lines = [`${"actor".padEnd(9)}${"address".padEnd(44)}${"balance".padEnd(20)}${"minimum".padEnd(20)}${"recommended".padEnd(20)}status`];
  for (const r of rows) {
    const status = r.status === "empty" ? "EMPTY: fund this address" : r.status === "short" ? "SHORT: below the minimum, fund this address" : r.status === "low" ? "low (continuing)" : "ok";
    lines.push(`${r.id.padEnd(9)}${r.address.padEnd(44)}${amount(r.have, units).padEnd(20)}${amount(r.min, units).padEnd(20)}${amount(r.want, units).padEnd(20)}${status}`);
  }
  return lines.join("\n");
}

// What went wrong when the node itself failed (as opposed to answering "no"): viem names a transport failure (HttpRequestError,
// TimeoutError) and puts the HTTP status on it. Undefined for anything else (a revert, an empty answer): those are answers.
export function rpcFailure(e: unknown): string | undefined {
  for (let c: unknown = e, i = 0; c && i < 8; i++, c = (c as { cause?: unknown }).cause) {
    const x = c as { name?: string; status?: number; message?: string };
    if (x.status === 429 || /\b429\b|rate.?limit|too many requests/i.test(x.message ?? "")) return "the node's rate limit (HTTP 429)";
    if (x.name === "TimeoutError" || /timed out|timeout/i.test(x.message ?? "")) return "the node timed out";
    if (x.name === "HttpRequestError" || /fetch failed|ECONN|ENOTFOUND|socket hang up/i.test(x.message ?? "")) return "the node did not answer";
  }
  return undefined;
}

export interface Readiness {
  ok: boolean;
  problems: string[];
  chainId?: number;
  rows?: FundingRow[];
  table?: string;
}

export async function checkExternal(o: { cfg: ExternalConfig; actors: Actor[]; env?: Env }): Promise<Readiness> {
  const { cfg } = o;
  const client = createPublicClient({ transport: http(cfg.rpcUrl, { retryCount: 2, timeout: 20_000 }), cacheTime: 0 });
  let chainId: number;
  try {
    chainId = await client.getChainId();
  } catch {
    return { ok: false, problems: ["the node did not answer eth_chainId: check PCBX_CHAIN_RPC_URL, the network, and the endpoint's rate limit"] };
  }

  const mainnet = mainnetProblem(chainId, o.env ?? process.env);
  if (mainnet) return { ok: false, problems: [mainnet], chainId };

  const problems: string[] = [];
  if (cfg.chainId !== undefined && cfg.chainId !== chainId) problems.push(`PCBX_CHAIN_ID=${cfg.chainId} but the node reports chain ${chainId}`);
  try {
    checkUnitsForChain(chainId, cfg.units);
    if (cfg.unitsName === "hedera" && !HEDERA_CHAIN_IDS.includes(chainId)) problems.push(`PCBX_CHAIN_UNITS=hedera is only for Hedera chain ids 295-298, not chain ${chainId}: use native (or the units the chain really has)`);
    if (cfg.unitsName === "scaled" && !LOCAL_DEV_CHAIN_IDS.includes(chainId)) problems.push(`PCBX_CHAIN_UNITS=scaled is demo-only and refused on chain ${chainId} (it only runs on a local anvil, 31337): use ${chainId >= 295 && chainId <= 298 ? "hedera" : "native"}`);
  } catch (e) {
    if (!(e instanceof UnitsMismatchError)) throw e;
    problems.push(e.message);
  }
  const sb = startBlockProblem(chainId, cfg.startBlock);
  if (sb) problems.push(sb);
  if (problems.length) return { ok: false, problems, chainId };

  const verifier = o.actors.find((a) => a.id === "verifier");
  if (!verifier) return { ok: false, problems: ["no verifier actor in the keys file"], chainId };
  // A node that fails (rate limit, timeout) is not a node that says "nothing there": keep the two apart.
  let code: string | undefined;
  let verifierOnChain: string | undefined;
  let rpcTrouble: string | undefined;
  try {
    code = (await client.getCode({ address: cfg.contract })) ?? "0x";
  } catch (e) {
    rpcTrouble = `could not read the contract's code (eth_getCode): ${rpcFailure(e) ?? "the node returned an error"}. This says nothing about PCBX_JOBBOARD_ADDRESS: wait a minute and run again, or use a keyed endpoint`;
  }
  if (!rpcTrouble && code !== "0x") {
    try {
      verifierOnChain = (await client.readContract({ address: cfg.contract, abi: jobBoardAbi, functionName: "verifier" })) as string;
    } catch (e) {
      const why = rpcFailure(e);
      if (why) rpcTrouble = `could not call verifier() on the contract: ${why}. Wait a minute and run again`;
    }
  }
  if (rpcTrouble) problems.push(rpcTrouble);
  else problems.push(...contractProblems({ contract: cfg.contract, code, verifierOnChain, verifierActor: verifier.address }));

  const balances: Record<string, bigint> = {};
  try {
    for (const a of o.actors) balances[a.id] = await client.getBalance({ address: a.address as Address });
  } catch {
    problems.push("could not read every actor's balance (rate limit? try again in a minute)");
    return { ok: false, problems, chainId };
  }
  const rows = fundingRows(o.actors, balances, cfg.units, cfg.minBalanceUnits);
  for (const r of rows) {
    if (r.status === "empty") problems.push(`${r.id} has no ${coin(cfg.units)}: send at least ${amount(r.want, cfg.units)} to ${r.address}`);
    else if (r.status === "short") problems.push(`${r.id} has ${amount(r.have, cfg.units)} but needs at least ${amount(r.min, cfg.units)} (recommended ${amount(r.want, cfg.units)}): send to ${r.address}`);
  }
  return { ok: problems.length === 0, problems, chainId, rows, table: renderFunding(rows, cfg.units) };
}

if (import.meta.main) {
  const fail = (lines: string[]): never => {
    console.error(lines.join("\n"));
    process.exit(1);
  };
  const envFile = process.env.PCBX_ENV_FILE ?? ".env.local";
  let text: string;
  try {
    text = readFileSync(envFile, "utf8");
  } catch {
    fail([`cannot read ${envFile}: it holds the actors' keys (run \`pnpm keys\`, or point PCBX_ENV_FILE at yours)`]);
    process.exit(1);
  }
  try {
    refuseChainVarsInKeysFile(envFile, text);
  } catch (e) {
    fail([(e as Error).message]);
  }
  const env = { ...parseEnv(text), ...(process.env as Record<string, string>) };
  let cfg: ExternalConfig;
  try {
    cfg = parseExternalEnv(env);
  } catch (e) {
    if (e instanceof ExternalConfigError) fail([e.message]);
    throw e;
  }
  if (process.argv.includes("--config-only")) process.exit(0);
  let actors: Actor[];
  try {
    actors = parseActors(env, env.PCBX_ROOT_NAME ?? "fabswarm.eth");
  } catch (e) {
    fail([(e as Error).message]);
    process.exit(1);
  }
  const r = await checkExternal({ cfg, actors }); // PCBX_ALLOW_MAINNET is read from the shell only, never from the keys file
  const idFile = process.argv.indexOf("--chain-id-file");
  if (idFile >= 0 && process.argv[idFile + 1] && r.chainId !== undefined) writeFileSync(process.argv[idFile + 1]!, `${r.chainId}\n`);
  if (r.table) console.log(r.table);
  if (!r.ok) fail(["", "the chain is not ready:", ...r.problems.map((p) => `  - ${p}`)]);
  console.log(`chain ${r.chainId}: JobBoard ${cfg.contract} has code and its verifier() is the verifier actor; every actor has a balance`);
  process.exit(0); // the RPC client keeps sockets open for a while; the shell script is waiting for us
}
