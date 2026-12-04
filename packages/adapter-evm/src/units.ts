// The conversion boundary between the ports' integer tinybars and a chain's value units.
//
//   port (JobView.bounty, PaymentRequirements.amount)   integer "units" (tinybars locally and on Hedera)
//   rpcPerUnit       chain value units per port unit in a JSON-RPC transaction's `value` and eth_getBalance
//   contractPerUnit  chain value units per port unit as the contract sees them (msg.value, events, balances)
//
// Hedera: the JSON-RPC relay speaks weibars (18 decimals, parseEther("1") = 1 HBAR) but contracts see tinybars
// (8 decimals), so rpcPerUnit = 10^10 and contractPerUnit = 1. A native EVM chain (anvil) uses wei for both.
// `scaled` is the demo-only symmetric 10^10/10^10 pair for anvil (see SCALED_UNITS).
// Conversions are exact or they throw: a value is never rounded.
import { ChainError } from "./errors.ts";

export interface Units {
  rpcPerUnit: bigint;
  contractPerUnit: bigint;
}

export const HEDERA_UNITS: Units = Object.freeze({ rpcPerUnit: 10_000_000_000n, contractPerUnit: 1n });
export const NATIVE_UNITS: Units = Object.freeze({ rpcPerUnit: 1n, contractPerUnit: 1n });
// DEMO / ANVIL ONLY. A local chain (anvil) cannot split weibars from tinybars: here a port unit is 10^10 wei on the wire AND
// inside the contract, so amounts stay tinybar-sized (3 HBAR = 3e8 units) and read right on the website. It does NOT model
// Hedera's asymmetric split (10^10 on the wire, 1 inside the contract): a swapped conversion passes on `scaled` and breaks
// only on Hedera, which is why the decoders are tested with HEDERA_UNITS too. It is refused on Hedera chain ids.
export const SCALED_UNITS: Units = Object.freeze({ rpcPerUnit: 10_000_000_000n, contractPerUnit: 10_000_000_000n });

// The PCBX_CHAIN_UNITS names (the services' env setting): native | hedera | scaled (scaled is DEMO / ANVIL ONLY).
export function unitsByName(name: string): Units | undefined {
  return name === "native" ? NATIVE_UNITS : name === "hedera" ? HEDERA_UNITS : name === "scaled" ? SCALED_UNITS : undefined;
}

export const HEDERA_CHAIN_IDS: readonly number[] = [295, 296, 297, 298]; // mainnet, testnet, previewnet, local node
// Local dev chains (anvil / hardhat): no weibar/tinybar split, units default to 1:1, and reading from block 0 is cheap (the
// API's chain mode may then leave PCBX_CHAIN_START_BLOCK out). The one list: services/api imports it from here.
export const LOCAL_DEV_CHAIN_IDS: readonly number[] = Object.freeze([31337]);

// The units the environment named (PCBX_CHAIN_UNITS) do not fit the chain the node reported. Carries a message that names
// the variable, the value and the chain id.
export class UnitsMismatchError extends ChainError {
  constructor(message: string) {
    super("UNITS_MISMATCH", 400, { message });
  }
}

const sameUnits = (a: Units, b: Units): boolean => a.rpcPerUnit === b.rpcPerUnit && a.contractPerUnit === b.contractPerUnit;
// "native" | "hedera" | "scaled" for the three named pairs (what /health reports), "custom" for any other.
export const unitsName = (u: Units): "native" | "hedera" | "scaled" | "custom" => (sameUnits(u, HEDERA_UNITS) ? "hedera" : sameUnits(u, NATIVE_UNITS) ? "native" : sameUnits(u, SCALED_UNITS) ? "scaled" : "custom");

// The ONE rule for env-configured units, used by chainPortsFromEnv and by the API's chain mode so they cannot disagree:
// a Hedera chain id (295-298) takes `hedera` units only (anything else misprices every amount by 10^10 once real HBAR is in
// the contract), a local dev chain (31337) never takes `hedera` (it has no weibar/tinybar split), any other chain takes what it
// is told. With no units named, unitsFor's default applies. (Constructors still take any explicit units: tests build
// asymmetric and symmetric pairs on anvil on purpose.)
export function checkUnitsForChain(chainId: number, units?: Units): Units {
  if (units) {
    const name = unitsName(units);
    if (HEDERA_CHAIN_IDS.includes(chainId) && !sameUnits(units, HEDERA_UNITS)) {
      throw new UnitsMismatchError(`PCBX_CHAIN_UNITS=${name} is not allowed on chain ${chainId} (a Hedera chain): use hedera`);
    }
    if (LOCAL_DEV_CHAIN_IDS.includes(chainId) && sameUnits(units, HEDERA_UNITS)) {
      throw new UnitsMismatchError(`PCBX_CHAIN_UNITS=hedera is not allowed on chain ${chainId} (a local dev chain has no weibar/tinybar split): use native or scaled`);
    }
  }
  return unitsFor(chainId, units);
}

// Explicit units win. Otherwise: Hedera chain ids get Hedera units, a local dev chain gets 1:1, and any other
// chain must say what it uses (guessing wrong would misprice every bounty by 10^10).
export function unitsFor(chainId: number, units?: Units): Units {
  if (units) {
    if (units.rpcPerUnit <= 0n || units.contractPerUnit <= 0n) throw new ChainError("BAD_UNITS_CONFIG", 400, { message: "units must be positive" });
    return units;
  }
  if (HEDERA_CHAIN_IDS.includes(chainId)) return HEDERA_UNITS;
  if (LOCAL_DEV_CHAIN_IDS.includes(chainId)) return NATIVE_UNITS;
  throw new Error(`chain ${chainId}: pass \`units\` explicitly (no default units for unknown chains)`);
}

function units(n: number): bigint {
  if (!Number.isSafeInteger(n) || n < 0) throw new ChainError("BAD_AMOUNT", 400, { message: `${n} is not a non-negative safe integer` });
  return BigInt(n);
}

function back(v: bigint, per: bigint): number {
  if (v < 0n || v % per !== 0n) throw new ChainError("BAD_UNITS", 502, { message: `${v} is not an exact multiple of ${per} (check the units config)` });
  const n = v / per;
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new ChainError("BAD_UNITS", 502, { message: `${v} / ${per} is above the largest safe integer` });
  return Number(n);
}

export const toRpcValue = (amount: number, u: Units): bigint => units(amount) * u.rpcPerUnit;
export const toContractValue = (amount: number, u: Units): bigint => units(amount) * u.contractPerUnit;
export const fromContractValue = (v: bigint, u: Units): number => back(v, u.contractPerUnit);
export const fromRpcValue = (v: bigint, u: Units): number => back(v, u.rpcPerUnit);
