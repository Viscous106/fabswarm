// `pnpm seed`: make a running phase-1 API ready for the demo, from the keys in the env file.
//   1. every named actor gets its address (the `addr` record), the payees also eth.fabswarm.hedera-account;
//   2. the manufacturers' rate cards and rules are brought up to the seed file's version (registry.seed.json, which a test
//      keeps equal to core's cards). The API seeds only an empty registry, so a database kept between runs (chain mode
//      keeps one per chain and contract) would otherwise quote with an old card forever. A changed card is written as a new
//      version, so the change stays visible in its history; an unchanged one is left alone (no new block);
//   3. the dev faucet tops up the client and the designers to a fixed target (only the shortfall, so reruns are no-ops).
// Needs the API started with PCBX_DEV_FAUCET=1 and the same PCBX_OPERATOR_TOKEN as the env file.
// Chain mode (PCBX_CHAIN_RPC_URL set): there is no faucet, step 2 is skipped; `chain-setup.ts` funds the actors on the chain.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { refuseChainVarsInKeysFile } from "./chain-env.ts";
import { parseActors, parseEnv, type Actor } from "./keys.ts";

export const TARGETS = { client: 10_000_000_000, d1: 200_000_000, d2: 200_000_000, d3: 200_000_000 } as const; // 100 / 2 / 2 / 2 HBAR in tinybars
const PAYEES = ["mill", "sim", "verifier"];

export interface SeedOptions {
  apiUrl: string;
  token: string;
  actors: Actor[];
  fetch?: typeof fetch;
  log?: (line: string) => void;
  faucet?: boolean; // default true; false (chain mode) skips the faucet step: the ledger is not read either
  cards?: { name: string; key: string; value: string }[]; // registry records to keep at these values (the seed file's cards)
  // The value of a payee's eth.fabswarm.hedera-account (default: its EVM address, which native payments and Tachi pay). With x402
  // on Hedera it must be the payee's 0.0.x account id: the buyers refuse any payTo that is not one (hederaAccountOf).
  payeeAccount?: (a: Actor) => Promise<string>;
}

// The Hedera account id (0.0.x) behind an EVM address, from the mirror node. x402 pays to account ids.
export async function hederaAccountOf(address: string, o: { mirror?: string; fetch?: typeof fetch } = {}): Promise<string> {
  const base = (o.mirror ?? "https://testnet.mirrornode.hedera.com/api/v1").replace(/\/+$/, "");
  const res = await (o.fetch ?? fetch)(`${base}/accounts/${address}`, { signal: AbortSignal.timeout(15_000) });
  const account = res.ok ? ((await res.json()) as { account?: string }).account : undefined;
  if (!account) throw new Error(`no Hedera account for ${address} on the mirror node (HTTP ${res.status}): fund it and run scripts/src/hedera-complete.ts`);
  return account;
}

// The records `seed` keeps current: every manufacturer's rate card and rules from the seed file.
export const CARD_KEYS = ["eth.fabswarm.pcb.ratecard", "eth.fabswarm.pcb.rules"];
export const cardsOf = (records: { name: string; key: string; value: string }[]) => records.filter((r) => CARD_KEYS.includes(r.key));

export async function seed(o: SeedOptions): Promise<{ name: string; address: string }[]> {
  const f = o.fetch ?? fetch;
  const log = o.log ?? console.log;
  const base = o.apiUrl.replace(/\/+$/, "");
  const reg = (name: string, key: string) => `${base}/registry/${encodeURIComponent(name)}/text/${encodeURIComponent(key)}`;

  const current = async (name: string, key: string): Promise<string | null> => {
    const res = await f(reg(name, key));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`reading ${name} ${key}: API answered ${res.status}`);
    return ((await res.json()) as { value: string }).value;
  };
  const put = async (name: string, key: string, value: string) => {
    if ((await current(name, key)) === value) return false;
    const res = await f(reg(name, key), { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${o.token}` }, body: JSON.stringify({ value }) });
    if (res.status === 401) throw new Error("the API refused the registry write (401): PCBX_OPERATOR_TOKEN must equal the token the API was started with");
    if (!res.ok) throw new Error(`writing ${name} ${key}: API answered ${res.status}`);
    return true;
  };

  let cardsWritten = 0;
  for (const c of o.cards ?? []) {
    if (await put(c.name, c.key, c.value)) {
      cardsWritten++;
      log(`registry: ${c.name} ${c.key} updated to the seed file's version (a new version in its history)`);
    }
  }
  if (o.cards?.length) log(`registry: ${o.cards.length - cardsWritten} of ${o.cards.length} rate card / rules record(s) already current`);

  let written = 0;
  const rows: { name: string; address: string }[] = [];
  // The verifier goes last: the API's chain indexer starts as soon as the verifier's eth.fabswarm.hedera-account exists (it
  // labels payments by payee), so the mill's and the simulated mill's records must already be there.
  const ordered = [...o.actors.filter((a) => a.id !== "verifier"), ...o.actors.filter((a) => a.id === "verifier")];
  for (const a of ordered) {
    if (!a.name) continue;
    if (await put(a.name, "addr", a.address)) written++;
    if (PAYEES.includes(a.id) && (await put(a.name, "eth.fabswarm.hedera-account", o.payeeAccount ? await o.payeeAccount(a) : a.address))) written++;
    rows.push({ name: a.name, address: a.address });
  }
  log(`registry: ${written} record(s) written, ${rows.length} names have addresses`);

  if (o.faucet === false) {
    for (const r of rows) log(`${r.name.padEnd(18)} ${r.address}`);
    return rows;
  }
  const res = await f(`${base}/ledger/balances`);
  if (!res.ok) throw new Error(`reading balances: API answered ${res.status}`);
  const balances = (await res.json()) as { address: string; balance: number }[];
  for (const a of o.actors) {
    const target = (TARGETS as Record<string, number>)[a.id];
    if (target === undefined) continue;
    const short = target - (balances.find((b) => b.address === a.address)?.balance ?? 0);
    if (short <= 0) continue;
    const r = await f(`${base}/ledger/faucet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: a.address, amount: short }) });
    if (r.status === 404) throw new Error("the API has no dev faucet: start it with PCBX_DEV_FAUCET=1");
    if (!r.ok) throw new Error(`faucet for ${a.id}: API answered ${r.status}`);
    log(`faucet: ${a.id} +${short / 1e8} HBAR`);
  }
  for (const r of rows) log(`${r.name.padEnd(18)} ${r.address}`);
  return rows;
}

if (import.meta.main) {
  const envFile = process.env.PCBX_ENV_FILE ?? ".env.local";
  let text: string;
  try {
    text = readFileSync(envFile, "utf8");
  } catch {
    console.error(`cannot read ${envFile}: run \`pnpm keys\` first`);
    process.exit(1);
  }
  try {
    refuseChainVarsInKeysFile(envFile, text); // chain settings belong in the shell: from the file they would silently skip the faucet
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  const env: Record<string, string | undefined> = { ...parseEnv(text), ...(process.env as Record<string, string>) };
  // PCBX_CHAIN=tachi (in the shell): the actors are the Tachi agents, so every addr and payee record is the Tachi address the
  // agent signs with (keys from `tachi keys`), and there is no faucet (the funder gave each agent its gas and tokens on Tachi).
  const tachi = env.PCBX_CHAIN?.trim() === "tachi";
  if (tachi) for (const id of ["client", "d1", "d2", "d3", "verifier", "mill", "sim"]) env[`PCBX_KEY_${id.toUpperCase()}`] = env[`PCBX_TACHI_KEY_${id.toUpperCase()}`];
  try {
    await seed({
      apiUrl: env.PCBX_API_URL ?? "http://localhost:8787", token: env.PCBX_OPERATOR_TOKEN ?? "", actors: parseActors(env, env.PCBX_ROOT_NAME ?? "fabswarm.eth"),
      faucet: !env.PCBX_CHAIN_RPC_URL?.trim() && !tachi, // chain mode has no faucet: chain-setup.ts (or tachi deploy) funded the actors on the chain
      // x402 on Hedera pays account ids, so each payee's record is its 0.0.x (it used to be the EVM address, and every
      // seed reverted a hand-set account id: the designers then refused the verifier's 402 with PAY_TO).
      ...(env.PCBX_PAYMENTS?.trim() === "x402" && !tachi ? { payeeAccount: (a: Actor) => hederaAccountOf(a.address, env.PCBX_MIRROR_URL?.trim() ? { mirror: env.PCBX_MIRROR_URL.trim() } : {}) } : {}),
      cards: cardsOf((JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "services", "api", "registry.seed.json"), "utf8")) as { records: { name: string; key: string; value: string }[] }).records),
    });
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
