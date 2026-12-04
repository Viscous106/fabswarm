// `pnpm seed`: make a running phase-1 API ready for the demo, from the keys in the env file.
//   1. every named actor gets its address (the `addr` record), the payees also eth.pcbx.hedera-account;
//   2. the dev faucet tops up the client and the designers to a fixed target (only the shortfall, so reruns are no-ops).
// Needs the API started with PCBX_DEV_FAUCET=1 and the same PCBX_OPERATOR_TOKEN as the env file.
import { readFileSync } from "node:fs";
import { parseActors, parseEnv, type Actor } from "./keys.ts";

export const TARGETS = { client: 10_000_000_000, d1: 200_000_000, d2: 200_000_000, d3: 200_000_000 } as const; // 100 / 2 / 2 / 2 HBAR in tinybars
const PAYEES = ["mill", "sim", "verifier"];

export interface SeedOptions {
  apiUrl: string;
  token: string;
  actors: Actor[];
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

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

  let written = 0;
  const rows: { name: string; address: string }[] = [];
  for (const a of o.actors) {
    if (!a.name) continue;
    if (await put(a.name, "addr", a.address)) written++;
    if (PAYEES.includes(a.id) && (await put(a.name, "eth.pcbx.hedera-account", a.address))) written++;
    rows.push({ name: a.name, address: a.address });
  }
  log(`registry: ${written} record(s) written, ${rows.length} names have addresses`);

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
  let env: Record<string, string>;
  try {
    env = { ...parseEnv(readFileSync(envFile, "utf8")), ...(process.env as Record<string, string>) };
  } catch {
    console.error(`cannot read ${envFile}: run \`pnpm keys\` first`);
    process.exit(1);
  }
  try {
    await seed({
      apiUrl: env.PCBX_API_URL ?? "http://localhost:8787", token: env.PCBX_OPERATOR_TOKEN ?? "", actors: parseActors(env, env.PCBX_ROOT_NAME ?? "pcbx.eth"),
    });
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
