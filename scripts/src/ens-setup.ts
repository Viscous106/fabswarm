// `pnpm ens:setup`: put the market's registry on ENSv2 (Sepolia). See packages/adapter-ens/src/setup.ts for what it
// creates and who owns what.
//
//   pnpm ens:setup              simulate everything against live Sepolia (eth_simulateV1): no key, nothing sent.
//                               Proves every transaction succeeds and every record resolves through the Universal
//                               Resolver, starting from the chain's current state.
//   pnpm ens:setup -- --send    send it, signed by PCBX_ENS_OPERATOR_KEY (needs a little Sepolia ETH). Re-running
//                               skips whatever already exists, so an interrupted run can simply be repeated.
//   ... --send --fund-agents   also tops the mill and the sim up to 0.003 Sepolia ETH, for `pnpm ens:publish`.
//
// Handing the names to ANOTHER set of agents (e.g. the hosted demo's): set PCBX_ENS_SETUP_VERSION to the next number (2,
// 3, ...). That deploys a new subregistry and new resolvers at new addresses, registers each name to its new agent and
// points the root at them; the old set stays on chain, unused. Re-running the same version with different agents is
// refused, never silently skipped: an existing name keeps its old owner.
//
// Env (from .env.local, never printed): PCBX_ENS_OPERATOR_KEY (only for --send), PCBX_ENS_RPC_URL (default publicnode),
// PCBX_ENS_ROOT (default fabswarm.eth), PCBX_ENS_SETUP_VERSION (default 1), PCBX_HEDERA_ACCOUNT_<MILL|SIM|VERIFIER> (the payee's
// 0.0.x account, published as its hedera-account record: required for x402), PCBX_ADDR_<AGENT> or PCBX_KEY_<AGENT> (each agent's address, or its key; an agent
// with neither is left out). Publish the addresses of the agents that run the live demo.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Agent, buildPlan, type Call, checkCall, dns, ensRecords, MIN_COMMITMENT_AGE_S, ONE_YEAR_S, type Plan, readCheckAnswer, saltOf, SEPOLIA, setupAbi,
} from "@fabswarm/adapter-ens";
import { createPublicClient, createWalletClient, encodeFunctionData, formatEther, http, keccak256, type PublicClient, toHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { parseEnv } from "./keys.ts";

type Hex = `0x${string}`;
const AGENTS = ["mill", "sim", "verifier", "d1", "d2", "d3"] as const;
const PAYEES = new Set(["mill", "sim", "verifier"]);
// The app's eth.fabswarm.* keys live under eth.<root label>.* on ENS (the same keys for the live root, fabswarm.eth).
const aliasFor = (root: string) => ({ fromRoot: "fabswarm.eth", toRoot: root, fromKeyPrefix: "eth.fabswarm.", toKeyPrefix: `eth.${root.split(".")[0]}.` });
// A stand-in sender for a simulation without a key (simulation does not check signatures or balances).
const SIM_OPERATOR = "0x000000000000000000000000000000000000f0b5" as const;

export interface Setup {
  client: PublicClient;
  operator: Hex;
  root: string;
  agents: Agent[];
  seed: { name: string; key: string; value: string }[];
  secret: Hex;
  version?: number; // the setup's salt version (default 1): a new version is a whole new set of contracts
}

// PCBX_ENS_SETUP_VERSION: a positive integer, default 1.
export function setupVersionFromEnv(env: Record<string, string | undefined>): number {
  const raw = env.PCBX_ENS_SETUP_VERSION?.trim();
  if (!raw) return 1;
  if (!/^[1-9]\d{0,5}$/.test(raw)) throw new Error(`PCBX_ENS_SETUP_VERSION must be a positive integer, got "${raw}"`);
  return Number(raw);
}

// Who holds the root name now. A name already registered (e.g. through the ENS app) is adopted by its owner; a name owned by
// someone else cannot be set up with this operator.
export interface RootState {
  label: string;
  tokenId: bigint;
  owner: Hex | null; // null: not registered (or expired)
  subregistry: Hex;
  resolver: Hex;
}
export async function rootState(client: PublicClient, root: string): Promise<RootState> {
  const label = root.split(".")[0]!;
  const rd = <T>(functionName: "findTokenId" | "getSubregistry" | "getResolver", args: [string]) =>
    client.readContract({ address: SEPOLIA.ETHRegistry, abi: setupAbi.registry, functionName, args } as never) as Promise<T>;
  const tokenId = await rd<bigint>("findTokenId", [label]);
  const owner = (await client.readContract({ address: SEPOLIA.ETHRegistry, abi: setupAbi.registry, functionName: "getOwner", args: [tokenId] })) as Hex;
  const expiry = (await client.readContract({ address: SEPOLIA.ETHRegistry, abi: setupAbi.registry, functionName: "getExpiry", args: [tokenId] })) as bigint;
  const now = (await client.getBlock()).timestamp;
  const held = owner !== zeroAddress && expiry > now;
  return { label, tokenId, owner: held ? owner : null, subregistry: await rd<Hex>("getSubregistry", [label]), resolver: await rd<Hex>("getResolver", [label]) };
}

export async function makePlan(s: Setup, skip?: Parameters<typeof buildPlan>[0]["skip"]): Promise<Plan> {
  const state = await rootState(s.client, s.root);
  if (state.owner && state.owner.toLowerCase() !== s.operator.toLowerCase()) {
    throw new Error(`${s.root} is registered to ${state.owner}, not to the operator ${s.operator}: set PCBX_ENS_OPERATOR_KEY to that wallet's key (or transfer the name to the operator)`);
  }
  const records = ensRecords({ seed: s.seed, agents: s.agents, appRoot: "fabswarm.eth", alias: aliasFor(s.root) });
  // A registered name has no price (the registrar refuses to quote it): adopting it costs nothing.
  const [base, premium] = state.owner ? [0n, 0n] : await s.client.readContract({ address: SEPOLIA.ETHRegistrar, abi: setupAbi.registrar, functionName: "getRegisterPrice", args: [records.root.label, ONE_YEAR_S, SEPOLIA.MockUSDC] });
  const now = (await s.client.getBlock()).timestamp;
  return buildPlan({
    operator: s.operator, records, secret: s.secret, price: base + premium, expiry: now + ONE_YEAR_S,
    predict: (salt) => s.client.readContract({ address: SEPOLIA.VerifiableFactory, abi: setupAbi.factory, functionName: "predictProxyAddress", args: [s.operator, salt] }),
    ...(skip ? { skip } : {}),
    ...(s.version ? { version: s.version } : {}),
    ...(state.owner ? { adopt: { tokenId: state.tokenId, subregistry: state.subregistry, resolver: state.resolver } } : {}),
  });
}

interface SimCallResult { status: string; returnData: Hex; error?: { message?: string } }

// After the setup, prove who can change an agent's records: the agent itself can, nobody else can (not another agent,
// not the operator who paid for everything). Then the new value must be what resolves.
export interface Ownership {
  owner: Hex; // the agent's address
  intruders: Hex[];
  resolver: Hex; // the agent's resolver
  name: string;
  key: string;
  value: string; // the new value the owner writes
}

export function ownershipFor(plan: Plan, s: Setup, id = "mill"): Ownership | null {
  const agent = s.agents.find((a) => a.id === id);
  const resolver = plan.agentResolvers[id];
  const card = plan.checks.find((c) => c.name === `${id}.${s.root}` && c.key === `eth.${s.root.split(".")[0]}.pcb.ratecard`);
  if (!agent || !resolver || !card) return null;
  // The same card with a higher setup fee: what a manufacturer raising its price publishes.
  const next = JSON.parse(card.expect) as { tiers?: { engineering: number }[] };
  if (next.tiers?.[0]) next.tiers[0].engineering += 10_000_000;
  const intruders = [s.operator, ...s.agents.filter((a) => a.id !== id).slice(0, 1).map((a) => a.address)];
  return { owner: agent.address, intruders, resolver, name: card.name, key: card.key!, value: JSON.stringify(next) };
}

// Runs the plan in two simulated blocks (the second MIN_COMMITMENT_AGE_S + 1 s after the first), then every check
// through the Universal Resolver in a third. Returns the failures (empty: everything worked).
export async function simulate(client: PublicClient, operator: Hex, plan: Plan, log: (l: string) => void, own?: Ownership | null): Promise<string[]> {
  const t0 = (await client.getBlock()).timestamp + 12n;
  const asCall = (c: { to: Hex; data: Hex }) => ({ from: operator, to: c.to, data: c.data });
  const blocks = [
    { blockOverrides: { time: toHex(t0) }, calls: plan.phases[0].map(asCall) },
    { blockOverrides: { time: toHex(t0 + BigInt(MIN_COMMITMENT_AGE_S) + 1n) }, calls: plan.phases[1].map(asCall) },
    { blockOverrides: { time: toHex(t0 + BigInt(MIN_COMMITMENT_AGE_S) + 13n) }, calls: plan.checks.map((c) => asCall(checkCall(c))) },
  ];
  const write = own ? encodeFunctionData({ abi: setupAbi.resolver, functionName: "setText", args: [dns(own.name), own.key, own.value] }) : null;
  if (own && write) {
    blocks.push({
      blockOverrides: { time: toHex(t0 + BigInt(MIN_COMMITMENT_AGE_S) + 25n) },
      calls: [...own.intruders.map((from) => ({ from, to: own.resolver, data: write })), { from: own.owner, to: own.resolver, data: write }],
    });
    blocks.push({ blockOverrides: { time: toHex(t0 + BigInt(MIN_COMMITMENT_AGE_S) + 37n) }, calls: [asCall(checkCall({ name: own.name, key: own.key, expect: own.value }))] });
  }
  const res = (await client.request({ method: "eth_simulateV1" as never, params: [{ blockStateCalls: blocks, validation: false }, "latest"] as never })) as { calls: SimCallResult[] }[];
  const failures: string[] = [];
  plan.phases.forEach((calls, b) => calls.forEach((c, i) => {
    const r = res[b]!.calls[i]!;
    const ok = r.status === "0x1";
    log(`  ${ok ? "ok  " : "FAIL"} ${c.what}`);
    if (!ok) failures.push(`${c.what}: reverted ${r.error?.message ?? ""} ${r.returnData}`.trim());
  }));
  plan.checks.forEach((c, i) => {
    const r = res[2]!.calls[i]!;
    let got: string;
    try {
      got = r.status === "0x1" ? readCheckAnswer(c, r.returnData) : `reverted ${r.returnData}`;
    } catch (e) {
      got = `unreadable answer (${(e as Error).message.split("\n")[0]})`;
    }
    if (got !== c.expect) failures.push(`${c.name} ${c.key ?? "address"}: resolved ${JSON.stringify(got.slice(0, 80))}, expected ${JSON.stringify(c.expect.slice(0, 80))}`);
  });
  log(`  ${plan.checks.length - failures.filter((f) => f.includes(": resolved")).length}/${plan.checks.length} records resolve to the expected value through the Universal Resolver`);
  if (own) {
    const w = res[3]!.calls;
    own.intruders.forEach((who, i) => {
      const refused = w[i]!.status !== "0x1";
      log(`  ${refused ? "ok  " : "FAIL"} ${who} cannot change ${own.name}'s ${own.key}`);
      if (!refused) failures.push(`${who} could change ${own.name}'s ${own.key}: it must be refused`);
    });
    const ownerOk = w[own.intruders.length]!.status === "0x1";
    log(`  ${ownerOk ? "ok  " : "FAIL"} ${own.name}'s own key changes its ${own.key}`);
    if (!ownerOk) failures.push(`${own.name}'s own key could not change its ${own.key}`);
    const after = res[4]!.calls[0]!;
    const got = after.status === "0x1" ? readCheckAnswer({ name: own.name, key: own.key, expect: own.value }, after.returnData) : "reverted";
    log(`  ${got === own.value ? "ok  " : "FAIL"} the new ${own.key} is what resolves`);
    if (got !== own.value) failures.push(`after the owner's change ${own.name} resolved ${JSON.stringify(got.slice(0, 60))}`);
  }
  return failures;
}

// What already exists on chain, so a re-run sends only what is missing.
async function existing(client: PublicClient, plan: Plan, root: string): Promise<NonNullable<Parameters<typeof buildPlan>[0]["skip"]>> {
  const has = async (a: Hex) => ((await client.getCode({ address: a })) ?? "0x") !== "0x";
  const label = root.split(".")[0]!;
  const agentResolvers: string[] = [];
  const agentNames: string[] = [];
  for (const [id, addr] of Object.entries(plan.agentResolvers)) if (await has(addr)) agentResolvers.push(id);
  const rootName = (await client.readContract({ address: SEPOLIA.ETHRegistry, abi: setupAbi.registry, functionName: "getResolver", args: [label] })) !== zeroAddress;
  const subregistry = await has(plan.subregistry);
  if (subregistry) {
    for (const id of Object.keys(plan.agentResolvers)) {
      const r = await client.readContract({ address: plan.subregistry, abi: setupAbi.registry, functionName: "getResolver", args: [id] });
      if (r !== zeroAddress) agentNames.push(id);
    }
  }
  return { subregistry, rootResolver: await has(plan.rootResolver), rootName, agentResolvers, agentNames };
}

// The agents whose existing subname (in this setup's subregistry) is owned by someone else than the address we publish.
export async function namesHeldByOthers(
  client: Pick<PublicClient, "readContract">, subregistry: Hex, agents: Agent[],
): Promise<{ id: string; owner: Hex; wanted: Hex }[]> {
  const out: { id: string; owner: Hex; wanted: Hex }[] = [];
  for (const a of agents) {
    const tokenId = (await client.readContract({ address: subregistry, abi: setupAbi.registry, functionName: "findTokenId", args: [a.id] })) as bigint;
    const owner = (await client.readContract({ address: subregistry, abi: setupAbi.registry, functionName: "getOwner", args: [tokenId] })) as Hex;
    if (owner.toLowerCase() !== a.address.toLowerCase()) out.push({ id: a.id, owner, wanted: a.address });
  }
  return out;
}

const AGENT_GAS_TOPUP = 3_000_000_000_000_000n; // 0.003 ETH
const AGENT_GAS_FLOOR = 1_000_000_000_000_000n; // 0.001 ETH

// ENSv2 names are ERC-1155 tokens: minting one to an account with code (a contract, or an EOA with an EIP-7702 delegation,
// which public test keys such as anvil's often have on Sepolia) reverts with ERC1155InvalidReceiver. The operator receives
// the root name and each agent its subname, so all must be plain accounts. Found by sending the setup on a Sepolia fork.
export async function accountsWithCode(client: Pick<PublicClient, "getCode">, accounts: { who: string; address: Hex }[]): Promise<string[]> {
  const out: string[] = [];
  for (const a of accounts) {
    const code = (await client.getCode({ address: a.address })) ?? "0x";
    if (code !== "0x") out.push(`${a.who} ${a.address} has code${code.startsWith("0xef0100") ? " (an EIP-7702 delegation)" : ""}`);
  }
  return out;
}

async function send(client: PublicClient, key: Hex, rpc: string, s: Setup, log: (l: string) => void, fundAgents: boolean): Promise<void> {
  const account = privateKeyToAccount(key);
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(rpc) });
  const first = await makePlan(s);
  const skip = await existing(client, first, s.root);
  // A name that already exists is skipped, so it must already belong to the agent we were asked to publish.
  const taken = await namesHeldByOthers(client, first.subregistry, s.agents.filter((a) => skip.agentNames?.includes(a.id)));
  if (taken.length) {
    const list = taken.map((t) => `
  ${t.id}.${s.root} belongs to ${t.owner}, not ${t.wanted}`).join("");
    throw new Error(`setup version ${s.version ?? 1} already gave these names to other agents, nothing was sent:${list}
To hand them to the new agents, run a fresh setup: PCBX_ENS_SETUP_VERSION=${(s.version ?? 1) + 1}.`);
  }
  const plan = await makePlan(s, skip);
  log(`operator ${account.address}: ${formatEther(await client.getBalance({ address: account.address }))} Sepolia ETH`);
  const coded = await accountsWithCode(client, [{ who: "the operator", address: account.address }, ...s.agents.map((a) => ({ who: a.id, address: a.address }))]);
  if (coded.length) {
    const list = coded.map((c) => `\n  ${c}`).join("");
    throw new Error(`these accounts cannot hold ENS names (ENSv2 names are ERC-1155 tokens, refused by an account with code), nothing was sent:${list}\nUse a fresh wallet for the operator (and \`pnpm keys -- --force\` for fresh agent keys).`);
  }
  log("simulating first...");
  const failures = await simulate(client, account.address, plan, log, ownershipFor(plan, s));
  if (failures.length) throw new Error(`the simulation failed, nothing was sent:\n  ${failures.join("\n  ")}`);
  let firstBlock: bigint | null = null;
  const run = async (c: Call) => {
    const hash = await wallet.sendTransaction({ to: c.to, data: c.data });
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${c.what}: transaction ${hash} reverted`);
    firstBlock ??= r.blockNumber;
    log(`  sent ${c.what}: block ${r.blockNumber} tx ${hash}`);
    return r;
  };
  let commitTime: bigint | null = null;
  for (const c of plan.phases[0]) {
    const r = await run(c);
    if (c.to === SEPOLIA.ETHRegistrar) commitTime = (await client.getBlock({ blockNumber: r.blockNumber })).timestamp;
  }
  if (commitTime !== null) {
    log(`waiting ${MIN_COMMITMENT_AGE_S} s of block time after the commit...`);
    while ((await client.getBlock()).timestamp < commitTime + BigInt(MIN_COMMITMENT_AGE_S) + 1n) await new Promise((r) => setTimeout(r, 5_000));
  }
  for (const c of plan.phases[1]) await run(c);
  if (fundAgents) {
    // Gas for the manufacturers' own record changes (pnpm ens:publish): a few setText calls each.
    for (const a of s.agents.filter((x) => x.id === "mill" || x.id === "sim")) {
      const have = await client.getBalance({ address: a.address });
      if (have >= AGENT_GAS_FLOOR) continue;
      const hash = await wallet.sendTransaction({ to: a.address, value: AGENT_GAS_TOPUP - have });
      await client.waitForTransactionReceipt({ hash });
      log(`  funded ${a.id}.${s.root} with ${formatEther(AGENT_GAS_TOPUP - have)} Sepolia ETH (tx ${hash})`);
    }
  }
  log(`done (setup version ${s.version ?? 1}). Add to .env.local: PCBX_REGISTRY=ens PCBX_ENS_ROOT=${s.root}${firstBlock !== null ? ` PCBX_ENS_FROM_BLOCK=${firstBlock}` : ""}`);
}

// Each agent's address: PCBX_ADDR_<AGENT> (a public address) wins over the address of PCBX_KEY_<AGENT>. The live demo's
// agents may run on another machine (Yash's laptop for judging): ENS must publish THEIR addresses, which own the names,
// or the client's payTo check fails. Only public addresses cross machines, never keys.
export function agentsFromEnv(env: Record<string, string | undefined>): Agent[] {
  const out: Agent[] = [];
  for (const id of AGENTS) {
    const addr = env[`PCBX_ADDR_${id.toUpperCase()}`]?.trim();
    if (addr) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) throw new Error(`PCBX_ADDR_${id.toUpperCase()} must be a 0x-prefixed 20-byte address`);
      out.push({ id, address: addr.toLowerCase() as Hex, payee: PAYEES.has(id), ...hederaAccountOf(env, id) });
      continue;
    }
    const k = env[`PCBX_KEY_${id.toUpperCase()}`];
    if (!k || !/^0x[0-9a-fA-F]{64}$/.test(k)) continue;
    out.push({ id, address: privateKeyToAccount(k as Hex).address.toLowerCase() as Hex, payee: PAYEES.has(id), ...hederaAccountOf(env, id) });
  }
  return out;
}

// PCBX_HEDERA_ACCOUNT_<AGENT> (public, "0.0.x"): the payee's Hedera account, published as its hedera-account record instead of
// the EVM address. Needed when the market pays with x402, whose payTo is an account id. Only the payees (mill, sim, verifier) have one.
function hederaAccountOf(env: Record<string, string | undefined>, id: string): { hederaAccount?: string } {
  const name = `PCBX_HEDERA_ACCOUNT_${id.toUpperCase()}`;
  const v = env[name]?.trim();
  if (!v) return {};
  if (!PAYEES.has(id)) throw new Error(`${name} is set, but only the payees (${[...PAYEES].join(", ")}) have a hedera-account record`);
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw new Error(`${name} must be a Hedera account id like 0.0.12345`);
  return { hederaAccount: v };
}

if (import.meta.main) {
  const envFile = process.env.PCBX_ENV_FILE ?? ".env.local";
  let fileEnv: Record<string, string> = {};
  try {
    fileEnv = parseEnv(readFileSync(envFile, "utf8"));
  } catch {
    console.error(`note: no ${envFile}; only agents with PCBX_KEY_* in the environment are included`);
  }
  const env = { ...fileEnv, ...(process.env as Record<string, string>) };
  const rpc = env.PCBX_ENS_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
  const root = (env.PCBX_ENS_ROOT ?? "fabswarm.eth").toLowerCase();
  const client = createPublicClient({ chain: sepolia, transport: http(rpc) });
  const seedFile = join(import.meta.dirname, "..", "..", "services", "api", "registry.seed.json");
  const seed = (JSON.parse(readFileSync(seedFile, "utf8")) as { records: Setup["seed"] }).records;
  const agents = agentsFromEnv(env);
  const version = setupVersionFromEnv(env);
  const sendIt = process.argv.includes("--send");
  const key = env.PCBX_ENS_OPERATOR_KEY;
  const log = (l: string) => console.log(l);
  try {
    if (agents.length === 0) throw new Error("no agent keys (PCBX_KEY_MILL, PCBX_KEY_SIM, ...): run `pnpm keys` first");
    log(`${root}: ${agents.map((a) => `${a.id}.${root}`).join(", ")}`);
    if (sendIt) {
      if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("--send needs PCBX_ENS_OPERATOR_KEY in .env.local (a funded Sepolia key)");
      await send(client, key as Hex, rpc, { client, operator: privateKeyToAccount(key as Hex).address, root, agents, seed, version, secret: keccak256(toHex(crypto.getRandomValues(new Uint8Array(32)))) }, log, process.argv.includes("--fund-agents"));
    } else {
      // Without a key: simulate as the name's current owner when it is registered (adopting it), else as a stand-in.
      const owner = (await rootState(client as never, root)).owner;
      const operator = key && /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key as Hex).address : (owner ?? SIM_OPERATOR);
      if (!key && owner) log(`${root} is registered to ${owner}: simulating as that owner (adopting the name, no registration)`);
      const s: Setup = { client, operator, root, agents, seed, version, secret: keccak256(toHex("simulation")) };
      const plan = await makePlan(s);
      log(`simulating against Sepolia block ${await client.getBlockNumber()} as ${operator}${operator === SIM_OPERATOR ? " (a stand-in: no PCBX_ENS_OPERATOR_KEY)" : ""}:`);
      log(`  subregistry ${plan.subregistry}, ${root} resolver ${plan.rootResolver}`);
      for (const [id, r] of Object.entries(plan.agentResolvers)) log(`  ${id}.${root} resolver ${r} (setup version ${version}, salt ${toHex(saltOf(root.split(".")[0]!, `agent:${id}`, version)).slice(0, 10)}...)`);
      const failures = await simulate(client, operator, plan, log, ownershipFor(plan, s));
      if (failures.length) throw new Error(`simulation failed:\n  ${failures.join("\n  ")}`);
      log("simulation passed: every transaction succeeds and every record resolves. Nothing was sent; run with --send to do it.");
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
