// PCBX_PAYMENTS=x402: the kit pays verifier fees and prints as signed Hedera transfers that the SELLER settles through a
// facilitator, instead of moving money itself. The paymentRef is then a bearer payload (see paid.ts), never shown.
//   PCBX_HEDERA_ACCOUNT_ID    the payer's complete ECDSA account 0.0.x; default: looked up on the mirror node from the key
//                             (PCBX_MIRROR_URL, default the public testnet one), so several agents can share one environment
//   PCBX_HEDERA_PRIVATE_KEY   its key; defaults to PCBX_AGENT_KEY, which must be the same key the account was made from
//   PCBX_X402_MAX_TINYBARS    per-payment cap on top of the budget
//   PCBX_X402_FEE_PAYERS      the facilitator fee payers this agent accepts (from <facilitator>/supported)
// x402 settles the fee and the print only; the bounty and the payout stay on the JobBoard, so this needs chain mode.
import { x402BuyerFromEnv } from "@fabswarm/adapter-x402";
import type { PaymentsPort } from "@fabswarm/core";
import { privateKeyToAccount } from "viem/accounts";

export const X402_NETWORK = "hedera:testnet";
export const X402_ASSET = "0.0.0";

type Env = Record<string, string | undefined>;

const DEFAULT_MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";

// The key's Hedera account, which must be complete (ECDSA key set): a hollow account cannot sign a payment.
async function accountOfKey(key: string, mirror: string): Promise<string> {
  const evm = privateKeyToAccount(key as `0x${string}`).address.toLowerCase();
  let res: Response;
  try {
    res = await fetch(`${mirror.replace(/\/+$/, "")}/accounts/${evm}`, { signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    throw new Error(`PCBX_HEDERA_ACCOUNT_ID is not set and the mirror node could not be asked for the account of ${evm}: ${(e as Error).message}`);
  }
  if (res.status === 404) throw new Error(`no Hedera account exists for ${evm} yet: fund that address first, then complete it (scripts/src/hedera-complete.ts)`);
  if (!res.ok) throw new Error(`the mirror node answered ${res.status} for the account of ${evm}`);
  const a = (await res.json()) as { account?: string; key?: { _type?: string } | null };
  if (!a.account) throw new Error(`the mirror node returned no account for ${evm}`);
  if (a.key?._type !== "ECDSA_SECP256K1") throw new Error(`account ${a.account} (${evm}) is HOLLOW: it has no key yet, so it cannot sign a payment. Run scripts/src/hedera-complete.ts`);
  return a.account;
}

// null when PCBX_PAYMENTS is unset. Throws on an unknown value or a missing setting (the message never contains a key).
export async function x402PaymentsFromEnv(env: Env, agentKey: string): Promise<PaymentsPort | null> {
  const mode = env.PCBX_PAYMENTS?.trim();
  if (!mode) return null;
  if (mode !== "x402") throw new Error(`PCBX_PAYMENTS=${mode} is not known; the only value is x402 (leave it unset for the ledger / chain payments).`);
  const key = env.PCBX_HEDERA_PRIVATE_KEY?.trim() || agentKey;
  const accountId = env.PCBX_HEDERA_ACCOUNT_ID?.trim() || (await accountOfKey(key, env.PCBX_MIRROR_URL?.trim() || DEFAULT_MIRROR));
  // expectedPayTo answers null: a payment is refused unless the caller passes the payee it verified against the registry.
  return x402BuyerFromEnv({ ...env, PCBX_HEDERA_ACCOUNT_ID: accountId, PCBX_HEDERA_PRIVATE_KEY: key }, { expectedPayTo: () => null });
}
