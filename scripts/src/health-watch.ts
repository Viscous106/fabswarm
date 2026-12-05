// `pnpm health-watch`: is the hosted demo up? One line per run (OK / WARN / FAIL and which checks), then one "fix:" line per
// problem saying what to do. Read-only: it sends no transaction and needs no key (addresses come from PCBX_WATCH_ACCOUNTS, or are
// derived from the keys file; keys are never printed).
//
// It checks, in this order:
//   api       the hosted API's /health (the tunnel URL): answers, current (lagging null), serves PCBX_JOBBOARD_ADDRESS, fast enough
//   web       the website: answers, and does not show "The API is not reachable" (Render still pointing at an old tunnel URL)
//   rpc       the JSON-RPC relay (eth_blockNumber): a 429 here is the Cloudflare rate limit that stalled the box on 5 Dec
//   mirror    the mirror node is current (x402 settlement checks and the balance check read it)
//   contracts JobBoard, Ratings and PrintEscrow (whichever address is set) exist, read on the mirror node
//   accounts  every actor has a complete (ECDSA, not hollow) account holding at least its minimum (external-check's numbers)
// Balances and contracts are read on the mirror node, not the relay, so the watch adds 1 relay call per run.
//
//   node scripts/src/health-watch.ts                 one run; exit 0 when nothing FAILs (WARN included), 1 otherwise
//   node scripts/src/health-watch.ts --every 300     one line every 5 minutes until Ctrl-C
//
// Env: PCBX_HEALTH_API_URL (else PCBX_PUBLIC_API_URL, else PCBX_API_URL; required), PCBX_WEB_URL (default https://fabswarm-web.onrender.com),
//      PCBX_CHAIN_RPC_URL (default https://testnet.hashio.io/api; only its host is printed: a keyed relay carries its key in the URL),
//      PCBX_MIRROR_URL (default https://testnet.mirrornode.hedera.com/api/v1), PCBX_JOBBOARD_ADDRESS, PCBX_RATINGS_ADDRESS, PCBX_ESCROW_ADDRESS,
//      PCBX_WATCH_ACCOUNTS ("client=0x..,d1=0x..,...") else PCBX_ENV_FILE (default .env.local) for the seven actors' addresses.
import { readFileSync } from "node:fs";
import { FUNDING } from "./chain-setup.ts";
import { MIN_FUNDING } from "./external-check.ts";
import { ACTORS, parseActors, parseEnv, type ActorId } from "./keys.ts";

export type Level = "ok" | "warn" | "fail";
export interface Finding {
  check: string;
  level: Level;
  detail: string;
  fix?: string;
}
export interface WatchConfig {
  apiUrl: string;
  webUrl: string;
  rpcUrl: string;
  mirrorUrl: string;
  board?: string; // the JobBoard the API must serve
  contracts: { name: string; address: string }[];
  accounts: { id: ActorId; address: string }[];
}
export interface WatchDeps {
  fetch?: typeof fetch;
  now?: () => number; // ms
  timeoutMs?: number; // per request (default 20 s; Render's free plan can take ~50 s to wake, which is reported, not waited for)
}

const API_SLOW_MS = 8_000; // the website gives the API 8 s
const MIRROR_STALE_S = 60;
const hbar = (tinybars: number | bigint) => `${Number(tinybars) / 1e8} HBAR`; // exact: 4.99999999 must not read as 5
const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "(bad URL)";
  }
};
const trim = (u: string) => u.replace(/\/+$/, "");
const why = (e: unknown) => (e instanceof Error ? (e.name === "TimeoutError" || e.name === "AbortError" ? "timed out" : e.message.split("\n")[0]!) : String(e));

const TUNNEL_FIX =
  "on the box: `docker compose ps` (api and tunnel Up?), `docker compose logs tunnel | grep -o 'https://[a-z0-9-]*\\.trycloudflare\\.com' | tail -1`; a new URL goes into Render's PCBX_API_URL and PCBX_PUBLIC_API_URL (docs/HOSTING.md step 6-7)";
const RELAY_FIX =
  "the relay rate-limits by address: on the box `docker compose stop api`, wait until eth_blockNumber answers 200 from there, then `docker compose up -d --no-deps api` (docs/HOSTING.md); for judging use a keyed relay";

async function timed(f: typeof fetch, url: string, init: RequestInit, timeoutMs: number, now: () => number): Promise<{ res: Response; ms: number }> {
  const t0 = now();
  const res = await f(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  return { res, ms: now() - t0 };
}

export async function checkApi(cfg: WatchConfig, d: Required<WatchDeps>): Promise<Finding> {
  const check = "api";
  let res: Response, ms: number;
  try {
    ({ res, ms } = await timed(d.fetch, `${trim(cfg.apiUrl)}/health`, {}, d.timeoutMs, d.now));
  } catch (e) {
    return { check, level: "fail", detail: `no answer from ${host(cfg.apiUrl)} (${why(e)})`, fix: TUNNEL_FIX };
  }
  let h: { ok?: boolean; contract?: string; lagging?: string | null; indexedBlock?: number; head?: number | null };
  try {
    h = (await res.json()) as typeof h;
  } catch {
    return { check, level: "fail", detail: `HTTP ${res.status} from ${host(cfg.apiUrl)}, not the API's /health (a dead tunnel answers 530 or an error page)`, fix: TUNNEL_FIX };
  }
  if (cfg.board && h.contract?.toLowerCase() !== cfg.board.toLowerCase()) {
    return { check, level: "fail", detail: `serves contract ${h.contract ?? "(none)"}, not ${cfg.board}`, fix: "wrong API URL, or the box runs another contract: compare deploy/hetzner/compose.yaml with PCBX_JOBBOARD_ADDRESS" };
  }
  if (res.status === 503 || h.ok === false) {
    const lag = h.lagging ?? `HTTP ${res.status}`;
    if (/did not answer|polls in a row failed|RPC/i.test(lag)) return { check, level: "fail", detail: `the API cannot read the chain: ${lag}`, fix: RELAY_FIX };
    return { check, level: "warn", detail: `indexing: ${lag} (block ${h.indexedBlock ?? "?"} of ${h.head ?? "?"})`, fix: "wait for the catch-up; if the indexed block does not move between two runs, read `docker compose logs api` on the box" };
  }
  if (!res.ok) return { check, level: "fail", detail: `HTTP ${res.status}`, fix: TUNNEL_FIX };
  if (ms > API_SLOW_MS) return { check, level: "warn", detail: `current (block ${h.indexedBlock}), but /health took ${(ms / 1000).toFixed(1)} s and the website waits 8 s`, fix: RELAY_FIX };
  return { check, level: "ok", detail: `current at block ${h.indexedBlock}` };
}

export async function checkWeb(cfg: WatchConfig, d: Required<WatchDeps>): Promise<Finding> {
  const check = "web";
  let res: Response, ms: number;
  try {
    ({ res, ms } = await timed(d.fetch, `${trim(cfg.webUrl)}/`, {}, d.timeoutMs, d.now));
  } catch (e) {
    return { check, level: "fail", detail: `no answer from ${host(cfg.webUrl)} (${why(e)}; Render's free plan can take ~50 s to wake)`, fix: "open the site once to wake it, check the free pinger (every 5 min, docs/HOSTING.md step 10), then Render's deploy logs" };
  }
  if (!res.ok) return { check, level: "fail", detail: `HTTP ${res.status}`, fix: "Render dashboard: fabswarm-web, the last deploy's logs" };
  const html = await res.text();
  if (html.includes("The API is not reachable")) {
    return { check, level: "fail", detail: "the site shows \"The API is not reachable\"", fix: "Render's PCBX_API_URL / PCBX_PUBLIC_API_URL must be the API URL this watch uses (the tunnel URL changes when its container restarts)" };
  }
  if (ms > 10_000) return { check, level: "warn", detail: `answered in ${(ms / 1000).toFixed(1)} s (it was asleep)`, fix: "keep the free pinger on GET / every 5 minutes (docs/HOSTING.md step 10)" };
  return { check, level: "ok", detail: `HTTP 200 in ${(ms / 1000).toFixed(1)} s` };
}

export async function checkRpc(cfg: WatchConfig, d: Required<WatchDeps>): Promise<Finding> {
  const check = "rpc";
  const where = host(cfg.rpcUrl);
  let res: Response;
  try {
    ({ res } = await timed(d.fetch, cfg.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }) }, d.timeoutMs, d.now));
  } catch (e) {
    return { check, level: "fail", detail: `no answer from ${where} (${why(e)})`, fix: "the relay itself: try again in a minute; status.hedera.com" };
  }
  if (res.status === 429) {
    const body = await res.text().catch(() => "");
    const cf = /1015/.test(body) ? ", Cloudflare 1015" : "";
    const after = res.headers.get("retry-after");
    return { check, level: "fail", detail: `${where} answers 429 to this address${cf}${after ? `, retry after ${after} s` : ""}`, fix: RELAY_FIX };
  }
  let block: number | undefined;
  try {
    const j = (await res.json()) as { result?: string };
    if (res.ok && j.result) block = Number.parseInt(j.result, 16);
  } catch {
    // not JSON: reported below
  }
  if (block === undefined) return { check, level: "fail", detail: `${where} answered HTTP ${res.status} without a block number`, fix: "wrong PCBX_CHAIN_RPC_URL, or the relay is down" };
  return { check, level: "ok", detail: `${where} at block ${block}` };
}

export async function checkMirror(cfg: WatchConfig, d: Required<WatchDeps>): Promise<Finding> {
  const check = "mirror";
  try {
    const { res } = await timed(d.fetch, `${trim(cfg.mirrorUrl)}/blocks?limit=1&order=desc`, {}, d.timeoutMs, d.now);
    if (!res.ok) return { check, level: "fail", detail: `HTTP ${res.status} from ${host(cfg.mirrorUrl)}`, fix: "x402 settlement checks need the mirror node: try again shortly; status.hedera.com" };
    const ts = ((await res.json()) as { blocks?: { timestamp?: { to?: string } }[] }).blocks?.[0]?.timestamp?.to;
    if (!ts) return { check, level: "fail", detail: "no block in the answer", fix: "wrong PCBX_MIRROR_URL (it ends in /api/v1)" };
    const lag = Math.round(d.now() / 1000 - Number(ts.split(".")[0]));
    if (lag > MIRROR_STALE_S) return { check, level: "warn", detail: `${lag} s behind consensus`, fix: "x402 settlement confirmations wait for it; nothing to do on our side" };
    return { check, level: "ok", detail: `${Math.max(lag, 0)} s behind consensus` };
  } catch (e) {
    return { check, level: "fail", detail: `no answer from ${host(cfg.mirrorUrl)} (${why(e)})`, fix: "x402 settlement checks need the mirror node: try again shortly; status.hedera.com" };
  }
}

export async function checkContracts(cfg: WatchConfig, d: Required<WatchDeps>): Promise<Finding> {
  const check = "contracts";
  if (cfg.contracts.length === 0) return { check, level: "ok", detail: "none configured" };
  const missing: string[] = [];
  for (const c of cfg.contracts) {
    try {
      const { res } = await timed(d.fetch, `${trim(cfg.mirrorUrl)}/contracts/${c.address}`, {}, d.timeoutMs, d.now);
      if (res.status === 404) missing.push(`${c.name} ${c.address}`);
      else if (!res.ok) return { check, level: "fail", detail: `the mirror node answered HTTP ${res.status} for ${c.name}`, fix: "try again shortly" };
    } catch (e) {
      return { check, level: "fail", detail: `could not read ${c.name} (${why(e)})`, fix: "try again shortly" };
    }
  }
  if (missing.length) return { check, level: "fail", detail: `no contract at ${missing.join(", ")}`, fix: "wrong address in the environment, or another network (testnet is 296)" };
  return { check, level: "ok", detail: cfg.contracts.map((c) => c.name).join(", ") };
}

export async function checkAccounts(cfg: WatchConfig, d: Required<WatchDeps>): Promise<Finding> {
  const check = "accounts";
  const fails: string[] = [];
  const warns: string[] = [];
  const fixes = new Set<string>();
  for (const a of cfg.accounts) {
    let acct: { account?: string; key?: { _type?: string } | null; balance?: { balance?: number } } | null;
    try {
      const { res } = await timed(d.fetch, `${trim(cfg.mirrorUrl)}/accounts/${a.address}`, {}, d.timeoutMs, d.now);
      if (res.status === 404) acct = null;
      else if (!res.ok) return { check, level: "fail", detail: `the mirror node answered HTTP ${res.status} for ${a.id}`, fix: "try again shortly" };
      else acct = (await res.json()) as NonNullable<typeof acct>;
    } catch (e) {
      return { check, level: "fail", detail: `could not read ${a.id}'s account (${why(e)})`, fix: "try again shortly" };
    }
    if (!acct?.account) {
      fails.push(`${a.id} has no account`);
      fixes.add(`send HBAR to ${a.address} (${a.id}), then run scripts/src/hedera-complete.ts`);
      continue;
    }
    const balance = BigInt(acct.balance?.balance ?? 0);
    const hollow = acct.key?._type !== "ECDSA_SECP256K1";
    if (hollow && a.id !== "sim") {
      fails.push(`${a.id} ${acct.account} is hollow`);
      fixes.add("node --env-file=.env.local scripts/src/hedera-complete.ts (one self-transfer completes a hollow account)");
    }
    if (balance < BigInt(MIN_FUNDING[a.id])) {
      fails.push(`${a.id} ${hbar(balance)} < ${hbar(MIN_FUNDING[a.id])}`);
      fixes.add(`fund ${a.id} at ${a.address} (recommended ${hbar(FUNDING[a.id])}; external-check prints the table)`);
    } else if (balance < BigInt(FUNDING[a.id])) warns.push(`${a.id} ${hbar(balance)}`);
  }
  if (fails.length) return { check, level: "fail", detail: fails.join("; "), fix: [...fixes].join(" | ") };
  if (warns.length) return { check, level: "warn", detail: `below the recommended balance (above the minimum): ${warns.join(", ")}`, fix: "top up before the next demo cycles (scripts/src/hedera-complete.ts --fund)" };
  return { check, level: "ok", detail: `${cfg.accounts.length} funded and complete` };
}

export async function runChecks(cfg: WatchConfig, deps: WatchDeps = {}): Promise<Finding[]> {
  const d: Required<WatchDeps> = { fetch: deps.fetch ?? fetch, now: deps.now ?? Date.now, timeoutMs: deps.timeoutMs ?? 20_000 };
  // One after the other: the relay and the mirror node are shared and rate-limited.
  const out: Finding[] = [];
  for (const c of [checkApi, checkWeb, checkRpc, checkMirror, checkContracts, checkAccounts]) out.push(await c(cfg, d));
  return out;
}

// The one-line verdict, the fixes, and the exit code (1 only when something FAILs).
export function verdict(findings: Finding[]): { line: string; fixes: string[]; exitCode: 0 | 1 } {
  const of = (l: Level) => findings.filter((f) => f.level === l);
  const fail = of("fail");
  const warn = of("warn");
  const list = (fs: Finding[]) => fs.map((f) => `${f.check} (${f.detail})`).join(", ");
  const line =
    fail.length === 0 && warn.length === 0
      ? `OK: ${findings.map((f) => f.check).join(", ")}`
      : [fail.length ? `FAIL: ${list(fail)}` : "", warn.length ? `WARN: ${list(warn)}` : ""].filter(Boolean).join(" | ");
  const fixes = [...fail, ...warn].filter((f) => f.fix).map((f) => `fix ${f.check}: ${f.fix}`);
  return { line, fixes, exitCode: fail.length ? 1 : 0 };
}

const EVM = /^0x[0-9a-fA-F]{40}$/;

export function watchConfigFromEnv(env: Readonly<Record<string, string | undefined>>, readKeysFile: (path: string) => string = (p) => readFileSync(p, "utf8")): WatchConfig {
  const v = (k: string) => env[k]?.trim() || undefined;
  const apiUrl = v("PCBX_HEALTH_API_URL") ?? v("PCBX_PUBLIC_API_URL") ?? v("PCBX_API_URL");
  if (!apiUrl) throw new Error("set PCBX_HEALTH_API_URL to the hosted API (the tunnel URL the website uses)");
  const contracts: WatchConfig["contracts"] = [];
  for (const [name, key] of [["JobBoard", "PCBX_JOBBOARD_ADDRESS"], ["Ratings", "PCBX_RATINGS_ADDRESS"], ["PrintEscrow", "PCBX_ESCROW_ADDRESS"]] as const) {
    const a = v(key);
    if (!a) continue;
    if (!EVM.test(a)) throw new Error(`${key} is not an address (0x and 40 hex digits)`);
    contracts.push({ name, address: a.toLowerCase() });
  }
  let accounts: WatchConfig["accounts"];
  const listed = v("PCBX_WATCH_ACCOUNTS");
  if (listed) {
    accounts = listed.split(",").map((pair) => {
      const [id, address] = pair.split("=").map((s) => s.trim());
      if (!ACTORS.includes(id as ActorId)) throw new Error(`PCBX_WATCH_ACCOUNTS: unknown actor "${id}" (one of ${ACTORS.join(", ")})`);
      if (!address || !EVM.test(address)) throw new Error(`PCBX_WATCH_ACCOUNTS: ${id} needs an address (0x and 40 hex digits)`);
      return { id: id as ActorId, address: address.toLowerCase() };
    });
  } else {
    const file = v("PCBX_ENV_FILE") ?? ".env.local";
    let text: string;
    try {
      text = readKeysFile(file);
    } catch {
      throw new Error(`no PCBX_WATCH_ACCOUNTS and cannot read ${file}: list the addresses as PCBX_WATCH_ACCOUNTS="client=0x..,d1=0x..,..."`);
    }
    accounts = parseActors(parseEnv(text), "fabswarm.eth").map((a) => ({ id: a.id, address: a.address })); // the keys are dropped here
  }
  return {
    apiUrl,
    webUrl: v("PCBX_WEB_URL") ?? "https://fabswarm-web.onrender.com",
    rpcUrl: v("PCBX_CHAIN_RPC_URL") ?? "https://testnet.hashio.io/api",
    mirrorUrl: v("PCBX_MIRROR_URL") ?? "https://testnet.mirrornode.hedera.com/api/v1",
    ...(v("PCBX_JOBBOARD_ADDRESS") ? { board: v("PCBX_JOBBOARD_ADDRESS")!.toLowerCase() } : {}),
    contracts,
    accounts,
  };
}

if (import.meta.main) {
  let cfg: WatchConfig;
  try {
    cfg = watchConfigFromEnv(process.env);
  } catch (e) {
    console.error(`health-watch: ${(e as Error).message}`);
    process.exit(2);
  }
  const i = process.argv.indexOf("--every");
  const every = i > 0 ? Number(process.argv[i + 1]) : 0;
  if (i > 0 && !(every >= 30)) {
    console.error("health-watch: --every takes seconds, at least 30 (the relay and the mirror node are rate-limited)");
    process.exit(2);
  }
  for (;;) {
    const v = verdict(await runChecks(cfg));
    console.log(`[${new Date().toISOString().slice(0, 19)}Z] ${v.line}`);
    for (const f of v.fixes) console.log(`  ${f}`);
    if (!every) process.exit(v.exitCode);
    await new Promise((r) => setTimeout(r, every * 1000));
  }
}
