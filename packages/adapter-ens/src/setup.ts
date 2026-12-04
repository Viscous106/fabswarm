// Putting the market on ENSv2 (Sepolia). Builds the exact transactions; `scripts/src/ens-setup.ts` simulates or sends
// them. Pure apart from the `predict` callback, so the plan itself is unit-tested.
//
// Ownership, which is the point of doing this on ENS:
//   <root>.eth            registered by the operator; its resolver (owned by the operator) holds the market's lists.
//   <agent>.<root>.eth    a subname in our own UserRegistry, OWNED BY THE AGENT'S KEY, pointing at a resolver whose only
//                         role holder is that agent. Only the mill's key can change the mill's rules or rate card, and
//                         every change is a TextUpdated log with a block number the client agent checks quotes against.
// What the operator can still do (ENS subnames work this way): as owner of <root>.eth it could point the root at another
// subregistry, and as registrar it registers new agents. It holds no role on any agent's resolver, and no unregister
// role on the subregistry, so it cannot edit or remove an agent's records; redirecting a name would itself be a public
// event on chain.
import { decodeFunctionResult, encodeAbiParameters, encodeFunctionData, keccak256, namehash, parseAbi, stringToHex, toHex } from "viem";
import { packetToBytes } from "viem/ens";
import { COIN_TYPE_ETH, COIN_TYPE_HEDERA_TESTNET } from "./abi.ts";
import { type Alias, mapKey, mapName, mapNameList } from "./names.ts";

export const SEPOLIA = {
  ETHRegistrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  ETHRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  VerifiableFactory: "0xda70306c98e97ece36f997a21368e53298572991",
  PermissionedResolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  UserRegistryImpl: "0x9bd8a88719068d09ecee662f36c0e3856708366a",
  UniversalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
  MockUSDC: "0x240b0316df57887dbbe58b586508b19e633a14aa",
} as const;

// Every regular and admin role of a PermissionedResolver (the low bit of each of the 64 nybbles).
export const RESOLVER_ALL_ROLES = 0x1111111111111111111111111111111111111111111111111111111111111111n;
// RegistryRolesLib: what the operator holds on the subregistry (register, renew, name its parent; no unregister).
export const REG = {
  REGISTRAR: 1n << 0n,
  SET_PARENT: 1n << 8n,
  RENEW: 1n << 16n,
  SET_SUBREGISTRY: 1n << 20n,
  SET_RESOLVER: 1n << 24n,
  CAN_TRANSFER_ADMIN: (1n << 28n) << 128n,
} as const;
const admin = (r: bigint) => r << 128n;
export const OPERATOR_REGISTRY_ROLES = REG.REGISTRAR | REG.RENEW | REG.SET_PARENT;
// What each agent holds on its own subname: repoint its resolver or subregistry, and transfer it.
export const AGENT_NAME_ROLES = REG.SET_RESOLVER | admin(REG.SET_RESOLVER) | REG.SET_SUBREGISTRY | admin(REG.SET_SUBREGISTRY) | REG.CAN_TRANSFER_ADMIN;

export const MIN_COMMITMENT_AGE_S = 60; // register must come at least this long after commit (and within a day)
export const ONE_YEAR_S = 31_536_000n;

export const setupAbi = {
  registrar: parseAbi([
    "function commit(bytes32 commitment)",
    "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
    "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
    "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  ]),
  registry: parseAbi([
    "function getResolver(string label) view returns (address)",
    "function getSubregistry(string label) view returns (address)",
    "function findTokenId(string label) view returns (uint256)",
    "function getOwner(uint256 anyId) view returns (address)",
    "function getExpiry(uint256 anyId) view returns (uint64)",
    "function setResolver(uint256 anyId, address resolver)",
    "function setSubregistry(uint256 anyId, address registry)",
  ]),
  factory: parseAbi([
    "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
    "function predictProxyAddress(address deployer, uint256 salt) view returns (address)",
  ]),
  resolver: parseAbi([
    "struct Grant { address account; uint256 roleBitmap; }",
    "function initialize(Grant[] grants, bytes[] calls)",
    "function setText(bytes name, string key, string value)",
    "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
    "function multicall(bytes[] calls) returns (bytes[] results)",
  ]),
  userRegistry: parseAbi([
    "struct Grant { address account; uint256 roleBitmap; }",
    "function initialize(Grant[] grants)",
    "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
    "function setParent(address parent, string label)",
  ]),
  usdc: parseAbi(["function mint(address to, uint256 amount)", "function approve(address spender, uint256 value) returns (bool)"]),
  universal: parseAbi(["function resolve(bytes name, bytes data) view returns (bytes, address)"]),
  profile: parseAbi(["function text(bytes32 node, string key) view returns (string)", "function addr(bytes32 node, uint256 coinType) view returns (bytes)"]),
};

export type Hex = `0x${string}`;
export const dns = (name: string): Hex => toHex(packetToBytes(name));

export interface SeedRecord {
  name: string;
  key: string;
  value: string;
}
export interface Agent {
  id: string; // mill, sim, verifier, d1...
  address: Hex;
  payee: boolean; // is paid (gets the hedera-account record too)
  // x402 pays a Hedera ACCOUNT ID ("0.0.x"), not an EVM address: when given, it is the hedera-account record, so the payee a
  // client checks is the one the seller advertises as payTo. Without it the record is the EVM address (native transfers).
  hederaAccount?: string;
}

export interface NameRecords {
  name: string; // the ENS name
  label: string; // its first label
  texts: { key: string; value: string }[];
  address: Hex | null;
}

// The records to publish, in ENS names and keys: the API's seed records plus each agent's address.
export function ensRecords(o: { seed: SeedRecord[]; agents: Agent[]; appRoot: string; alias?: Alias }): { root: NameRecords; agents: (NameRecords & { id: string })[] } {
  const ensRoot = mapName(o.appRoot, o.alias);
  const textsOf = (appName: string, extra: { key: string; value: string }[] = []) => {
    const rows = o.seed
      .filter((r) => r.name === appName && r.key !== "addr")
      .map((r) => ({ key: mapKey(r.key, o.alias), value: /\.(manufacturers|designers)$/.test(r.key) ? mapNameList(r.value, o.alias) : r.value }));
    for (const e of extra) if (!rows.some((r) => r.key === e.key)) rows.push(e);
    return rows;
  };
  return {
    root: { name: ensRoot, label: ensRoot.split(".")[0]!, texts: textsOf(o.appRoot), address: null },
    agents: o.agents.map((a) => {
      const appName = `${a.id}.${o.appRoot}`;
      const extra = a.payee ? [{ key: mapKey("eth.fabswarm.hedera-account", o.alias), value: a.hederaAccount ?? a.address }] : [];
      return { id: a.id, name: mapName(appName, o.alias), label: a.id, texts: textsOf(appName, extra), address: a.address };
    }),
  };
}

export interface Call {
  to: Hex;
  data: Hex;
  what: string;
}
export interface Check {
  name: string;
  key: string | null; // null: the address (Hedera testnet coin type)
  expect: string;
}
export interface Plan {
  phases: [Call[], Call[]]; // phase 1 must be at least MIN_COMMITMENT_AGE_S after phase 0
  checks: Check[];
  subregistry: Hex;
  rootResolver: Hex;
  agentResolvers: Record<string, Hex>;
  commitment: Hex;
}

// `version` selects a whole new set of addresses: a setup with version 2 deploys a new subregistry and new resolvers (for
// example to hand the names to another set of agents) instead of finding version 1's already deployed.
export const saltOf = (rootLabel: string, part: string, version = 1): bigint => BigInt(keccak256(stringToHex(`fabswarm:${rootLabel}:${part}:v${version}`)));

function recordCalls(r: NameRecords): Hex[] {
  const name = dns(r.name);
  const calls = r.texts.map((t) => encodeFunctionData({ abi: setupAbi.resolver, functionName: "setText", args: [name, t.key, t.value] }));
  if (r.address) {
    for (const coin of [COIN_TYPE_HEDERA_TESTNET, COIN_TYPE_ETH]) {
      calls.push(encodeFunctionData({ abi: setupAbi.resolver, functionName: "setAddress", args: [name, coin, r.address] }));
    }
  }
  return calls;
}

export interface PlanInput {
  operator: Hex;
  records: ReturnType<typeof ensRecords>;
  secret: Hex;
  price: bigint; // base + premium, in MockUSDC units
  duration?: bigint;
  expiry: bigint; // unix seconds: how long each agent's subname lasts
  predict: (salt: bigint) => Promise<Hex>; // VerifiableFactory.predictProxyAddress(operator, salt)
  skip?: { subregistry?: boolean; rootResolver?: boolean; rootName?: boolean; agentResolvers?: string[]; agentNames?: string[] };
  // The root name is already registered to the operator (e.g. through the ENS app): instead of registering it, the operator
  // points it at our subregistry and root resolver (ETHRegistry.setSubregistry / setResolver), only where it does not yet.
  // No fee, no commit and no 60 s wait.
  adopt?: { tokenId: bigint; subregistry: Hex; resolver: Hex };
  version?: number; // the salt version (default 1), see saltOf
}

export async function buildPlan(i: PlanInput): Promise<Plan> {
  const a = SEPOLIA;
  const root = i.records.root;
  const duration = i.duration ?? ONE_YEAR_S;
  const skip = i.skip ?? {};
  const version = i.version ?? 1;
  if (!Number.isSafeInteger(version) || version < 1) throw new RangeError(`setup version must be a positive integer, got ${version}`);
  const salt = (part: string) => saltOf(root.label, part, version);
  const subregistry = await i.predict(salt("registry"));
  const rootResolver = await i.predict(salt("root"));
  const agentResolvers: Record<string, Hex> = {};
  for (const ag of i.records.agents) agentResolvers[ag.id] = await i.predict(salt(`agent:${ag.id}`));

  const p0: Call[] = [];
  const p1: Call[] = [];
  const deploy = (impl: Hex, part: string, init: Hex, what: string): Call => ({
    to: a.VerifiableFactory, what, data: encodeFunctionData({ abi: setupAbi.factory, functionName: "deployProxy", args: [impl, salt(part), init] }),
  });

  if (!skip.subregistry) {
    p0.push(deploy(a.UserRegistryImpl, "registry", encodeFunctionData({ abi: setupAbi.userRegistry, functionName: "initialize", args: [[{ account: i.operator, roleBitmap: OPERATOR_REGISTRY_ROLES }]] }), `deploy the subregistry for *.${root.name}`));
  }
  if (!skip.rootResolver) {
    p0.push(deploy(a.PermissionedResolverImpl, "root", encodeFunctionData({ abi: setupAbi.resolver, functionName: "initialize", args: [[{ account: i.operator, roleBitmap: RESOLVER_ALL_ROLES }], recordCalls(root)] }), `deploy ${root.name}'s resolver with ${root.texts.length} records`));
  }
  for (const ag of i.records.agents) {
    if (skip.agentResolvers?.includes(ag.id)) continue;
    // The agent is the resolver's only role holder: the operator pays the gas but keeps no power over these records.
    const init = encodeFunctionData({ abi: setupAbi.resolver, functionName: "initialize", args: [[{ account: ag.address!, roleBitmap: RESOLVER_ALL_ROLES }], recordCalls(ag)] });
    p0.push(deploy(a.PermissionedResolverImpl, `agent:${ag.id}`, init, `deploy ${ag.name}'s resolver (owned by ${ag.address}) with ${ag.texts.length} records and its address`));
  }

  const commitment = encodeCommitment(root.label, i.operator, i.secret, subregistry, rootResolver, duration);
  if (i.adopt) {
    const same = (x: Hex, y: Hex) => x.toLowerCase() === y.toLowerCase();
    if (!same(i.adopt.subregistry, subregistry)) {
      p0.push({ to: a.ETHRegistry, what: `point ${root.name} at our subregistry (it already belongs to the operator)`, data: encodeFunctionData({ abi: setupAbi.registry, functionName: "setSubregistry", args: [i.adopt.tokenId, subregistry] }) });
    }
    if (!same(i.adopt.resolver, rootResolver)) {
      p0.push({ to: a.ETHRegistry, what: `point ${root.name} at its resolver`, data: encodeFunctionData({ abi: setupAbi.registry, functionName: "setResolver", args: [i.adopt.tokenId, rootResolver] }) });
    }
  } else if (!skip.rootName) {
    p0.push({ to: a.MockUSDC, what: `mint ${i.price} MockUSDC (test token) for the registration fee`, data: encodeFunctionData({ abi: setupAbi.usdc, functionName: "mint", args: [i.operator, i.price] }) });
    p0.push({ to: a.MockUSDC, what: "approve the registrar to take the fee", data: encodeFunctionData({ abi: setupAbi.usdc, functionName: "approve", args: [a.ETHRegistrar, i.price] }) });
    p0.push({ to: a.ETHRegistrar, what: `commit to ${root.name}`, data: encodeFunctionData({ abi: setupAbi.registrar, functionName: "commit", args: [commitment] }) });
    p1.push({
      to: a.ETHRegistrar, what: `register ${root.name} for ${duration / 86_400n} days`,
      data: encodeFunctionData({ abi: setupAbi.registrar, functionName: "register", args: [root.label, i.operator, i.secret, subregistry, rootResolver, duration, a.MockUSDC, `0x${"0".repeat(64)}`] }),
    });
  }
  if (!skip.subregistry) {
    p1.push({ to: subregistry, what: `name the subregistry's parent (${root.name})`, data: encodeFunctionData({ abi: setupAbi.userRegistry, functionName: "setParent", args: [a.ETHRegistry, root.label] }) });
  }
  for (const ag of i.records.agents) {
    if (skip.agentNames?.includes(ag.id)) continue;
    p1.push({
      to: subregistry, what: `register ${ag.name} to ${ag.address}`,
      data: encodeFunctionData({ abi: setupAbi.userRegistry, functionName: "register", args: [ag.label, ag.address!, "0x0000000000000000000000000000000000000000", agentResolvers[ag.id]!, AGENT_NAME_ROLES, i.expiry] }),
    });
  }

  const checks: Check[] = [];
  for (const r of [root, ...i.records.agents]) {
    for (const t of r.texts) checks.push({ name: r.name, key: t.key, expect: t.value });
    if (r.address) checks.push({ name: r.name, key: null, expect: r.address.toLowerCase() });
  }
  return { phases: [p0, p1], checks, subregistry, rootResolver, agentResolvers, commitment };
}

// ETHRegistrar.makeCommitment, computed locally: keccak256(abi.encode(label, owner, secret, subregistry, resolver,
// duration, referrer)). The research checked this against the contract's own answer.
export function encodeCommitment(label: string, owner: Hex, secret: Hex, subregistry: Hex, resolver: Hex, duration: bigint): Hex {
  return keccak256(encodeAbiParameters(
    [{ type: "string" }, { type: "address" }, { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "uint64" }, { type: "bytes32" }],
    [label, owner, secret, subregistry, resolver, duration, `0x${"0".repeat(64)}`],
  ));
}

// The Universal Resolver call that answers a check, and how to read its answer.
export function checkCall(c: Check): { to: Hex; data: Hex } {
  const node = namehash(c.name);
  const inner = c.key === null
    ? encodeFunctionData({ abi: setupAbi.profile, functionName: "addr", args: [node, COIN_TYPE_HEDERA_TESTNET] })
    : encodeFunctionData({ abi: setupAbi.profile, functionName: "text", args: [node, c.key] });
  return { to: SEPOLIA.UniversalResolver, data: encodeFunctionData({ abi: setupAbi.universal, functionName: "resolve", args: [dns(c.name), inner] }) };
}

// The value a check's Universal Resolver answer carries: the text, or the address in lower case.
export function readCheckAnswer(c: Check, returnData: Hex): string {
  const [inner] = decodeFunctionResult({ abi: setupAbi.universal, functionName: "resolve", data: returnData });
  if (c.key === null) return (decodeFunctionResult({ abi: setupAbi.profile, functionName: "addr", data: inner }) as Hex).toLowerCase();
  return decodeFunctionResult({ abi: setupAbi.profile, functionName: "text", data: inner }) as string;
}
