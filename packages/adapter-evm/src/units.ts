// The conversion boundary between the ports' integer tinybars and a chain's value units.
//
//   port (JobView.bounty, PaymentRequirements.amount)   integer "units" (tinybars locally and on Hedera)
//   rpcPerUnit       chain value units per port unit in a JSON-RPC transaction's `value` and eth_getBalance
//   contractPerUnit  chain value units per port unit as the contract sees them (msg.value, events, balances)
//
// Hedera: the JSON-RPC relay speaks weibars (18 decimals, parseEther("1") = 1 HBAR) but contracts see tinybars
// (8 decimals), so rpcPerUnit = 10^10 and contractPerUnit = 1. A native EVM chain (anvil) uses wei for both.
// Conversions are exact or they throw: a value is never rounded.
import { ChainError } from "./errors.ts";

export interface Units {
  rpcPerUnit: bigint;
  contractPerUnit: bigint;
}

export const HEDERA_UNITS: Units = Object.freeze({ rpcPerUnit: 10_000_000_000n, contractPerUnit: 1n });
export const NATIVE_UNITS: Units = Object.freeze({ rpcPerUnit: 1n, contractPerUnit: 1n });

export const HEDERA_CHAIN_IDS: readonly number[] = [295, 296, 297, 298]; // mainnet, testnet, previewnet, local node
const LOCAL_DEV_CHAIN_IDS: readonly number[] = [31337]; // anvil / hardhat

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
