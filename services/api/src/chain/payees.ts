// Who a quote payment may go to. On the chain a "memo transfer" (calldata = a canonical { jobId, quoteHash }) is something
// anyone can send to anyone, so the indexer labels one a ②/③ payment ("402-payment") only when its recipient is a
// registered payee: the registry's `eth.fabswarm.hedera-account` of a manufacturer listed under the root name (fabswarm.eth by
// default, PCBX_ROOT_NAME; `eth.fabswarm.manufacturers`) or of the verifier (verifier.<root>, PCBX_VERIFIER_NAME), the same
// records the buyers pay and verify against.
import { hederaAccountToEvm } from "@fabswarm/adapter-evm";
import type { Address, RegistryPort } from "@fabswarm/core";

export const ROOT_NAME = "fabswarm.eth";
export const VERIFIER_NAME = `verifier.${ROOT_NAME}`;

export interface PayeeNames {
  root: string; // the name whose `eth.fabswarm.manufacturers` lists the manufacturers
  verifier: string; // the verifier's name
}
export const DEFAULT_PAYEE_NAMES: PayeeNames = Object.freeze({ root: ROOT_NAME, verifier: VERIFIER_NAME });

// PCBX_ROOT_NAME (default fabswarm.eth) and PCBX_VERIFIER_NAME (default verifier.<root>), as scripts/src/seed.ts and the
// verifier's main.ts read them. Blank counts as unset.
export function payeeNamesFromEnv(env: Readonly<Record<string, string | undefined>>): PayeeNames {
  const root = env.PCBX_ROOT_NAME?.trim() || ROOT_NAME;
  return { root, verifier: env.PCBX_VERIFIER_NAME?.trim() || `verifier.${root}` };
}
const LISTED = "eth.fabswarm.manufacturers";
const PAYEE = "eth.fabswarm.hedera-account";

// The payee addresses (lower case) as the registry has them NOW. A malformed list or account is skipped, not an error:
// the registry is untrusted text. A registry that cannot be read throws, so the poll fails and is retried instead of
// quietly deciding that nobody is a payee.
export async function registeredPayees(registry: Pick<RegistryPort, "getText">, names: PayeeNames = DEFAULT_PAYEE_NAMES): Promise<Set<Address>> {
  const payees = [names.verifier, ...(await listedManufacturers(registry, names.root))];
  const out = new Set<Address>();
  for (const name of payees) {
    const account = await registry.getText(name, PAYEE);
    if (account === null) continue;
    try {
      out.add(hederaAccountToEvm(account.trim()));
    } catch {
      // not an EVM address or a 0.0.N account
    }
  }
  return out;
}

// Is the verifier's `eth.fabswarm.hedera-account` in the registry (and an account the chain can pay)? The API's indexer waits for
// it (startup.ts): `pnpm seed` writes it last of the payees, so its presence means the manufacturers' records are there too.
export async function verifierRegistered(registry: Pick<RegistryPort, "getText">, names: PayeeNames = DEFAULT_PAYEE_NAMES): Promise<boolean> {
  const account = await registry.getText(names.verifier, PAYEE);
  if (account === null) return false;
  try {
    hederaAccountToEvm(account.trim());
    return true;
  } catch {
    return false;
  }
}

async function listedManufacturers(registry: Pick<RegistryPort, "getText">, root: string): Promise<string[]> {
  const raw = await registry.getText(root, LISTED);
  if (raw === null) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((n): n is string => typeof n === "string") : [];
  } catch {
    return [];
  }
}
