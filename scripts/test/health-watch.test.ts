// health-watch: one verdict line plus what to fix, from the hosted API, the website, the relay, the mirror node, the contracts and
// the actors' accounts. Against a scripted fetch: no network.
import { describe, expect, test } from "vitest";
import { generateEnv, parseActors, parseEnv } from "../src/keys.ts";
import { MIN_FUNDING } from "../src/external-check.ts";
import { FUNDING } from "../src/chain-setup.ts";
import { runChecks, verdict, watchConfigFromEnv, type WatchConfig } from "../src/health-watch.ts";

const NOW = 1_796_500_000_000; // ms
const BOARD = "0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d";
const RATINGS = "0xbbc6cac269189ac97356297b92cfeac8c201c077";
const ESCROW = "0xd09e34caf98679f96a3d9d8bd3ccb07f3f452175";
const actors = parseActors(parseEnv(generateEnv()), "fabswarm.eth");

const cfg = (over: Partial<WatchConfig> = {}): WatchConfig => ({
  apiUrl: "https://words.trycloudflare.com",
  webUrl: "https://fabswarm-web.onrender.com",
  rpcUrl: "https://relay.test/api/SECRET-KEY",
  mirrorUrl: "https://mirror.test/api/v1",
  board: BOARD,
  contracts: [{ name: "JobBoard", address: BOARD }, { name: "Ratings", address: RATINGS }, { name: "PrintEscrow", address: ESCROW }],
  accounts: actors.map((a) => ({ id: a.id, address: a.address })),
  ...over,
});

type Route = (url: string, init?: RequestInit) => Response | Promise<Response> | "throw";
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", ...headers } });

// A healthy world; each test overrides one service.
function world(over: { api?: Route; web?: Route; rpc?: Route; mirror?: Route; slowMs?: Record<string, number> } = {}) {
  let clock = NOW;
  const seen: string[] = [];
  const healthy: Required<Omit<typeof over, "slowMs">> = {
    api: () => json({ ok: true, mode: "chain", chainId: 296, contract: BOARD, indexedBlock: 43_990_000, head: 43_990_001, lagging: null }),
    web: () => new Response("<html><h1>FabSwarm</h1></html>"),
    rpc: () => json({ jsonrpc: "2.0", id: 1, result: "0x29f0077" }),
    mirror: (url) => {
      if (url.includes("/blocks")) return json({ blocks: [{ timestamp: { to: `${NOW / 1000 - 5}.123456789` } }] });
      if (url.includes("/contracts/")) return json({ contract_id: "0.0.1" });
      const a = actors.find((x) => url.endsWith(x.address))!;
      return json({ account: `0.0.${100 + actors.indexOf(a)}`, key: { _type: "ECDSA_SECP256K1" }, balance: { balance: FUNDING[a.id] } });
    },
  };
  const routes = { ...healthy, ...over };
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push(url);
    const which = url.startsWith("https://words.") ? "api" : url.startsWith("https://fabswarm-web.") ? "web" : url.startsWith("https://relay.") ? "rpc" : "mirror";
    clock += over.slowMs?.[which] ?? 100;
    const r = await routes[which]!(url, init);
    if (r === "throw") throw new TypeError("fetch failed");
    return r;
  }) as typeof fetch;
  return { deps: { fetch: f, now: () => clock }, seen };
}

const byCheck = (fs: Awaited<ReturnType<typeof runChecks>>) => Object.fromEntries(fs.map((f) => [f.check, f]));

describe("health-watch", () => {
  test("all healthy: one OK line naming every check, exit 0, no fixes; balances and contracts come from the mirror node, one relay call", async () => {
    const w = world();
    const v = verdict(await runChecks(cfg(), w.deps));
    expect(v).toEqual({ line: "OK: api, web, rpc, mirror, contracts, accounts", fixes: [], exitCode: 0 });
    expect(w.seen.filter((u) => u.startsWith("https://relay."))).toHaveLength(1);
    expect(w.seen.filter((u) => u.includes("/accounts/"))).toHaveLength(7);
  });

  test("a dead tunnel: FAIL api, and the fix says how to read the new URL and where it goes on Render", async () => {
    const w = world({ api: () => new Response("<html>Cloudflare 530</html>", { status: 530 }) });
    const v = verdict(await runChecks(cfg(), w.deps));
    expect(v.exitCode).toBe(1);
    expect(v.line).toMatch(/^FAIL: api \(HTTP 530/);
    expect(v.fixes.join("\n")).toMatch(/trycloudflare.*PCBX_API_URL and PCBX_PUBLIC_API_URL/s);
  });

  test("the relay's Cloudflare ban: FAIL rpc with 1015 and retry-after; the URL's key is never printed", async () => {
    const w = world({ rpc: () => new Response("error code: 1015", { status: 429, headers: { "retry-after": "48" } }) });
    const v = verdict(await runChecks(cfg(), w.deps));
    expect(v.line).toContain("rpc (relay.test answers 429 to this address, Cloudflare 1015, retry after 48 s)");
    expect(v.fixes.join("\n")).toContain("docker compose stop api");
    expect(`${v.line}\n${v.fixes.join("\n")}`).not.toContain("SECRET-KEY");
  });

  test("the API catching up is a WARN (exit 0); the API unable to read the chain is a FAIL with the relay fix", async () => {
    const lagging = world({ api: () => json({ ok: false, contract: BOARD, indexedBlock: 100, head: 400, lagging: "the indexer is 300 blocks behind the head (more than 100)" }, 503) });
    const v1 = verdict(await runChecks(cfg(), lagging.deps));
    expect(v1).toMatchObject({ exitCode: 0, line: expect.stringMatching(/^WARN: api \(indexing: the indexer is 300 blocks behind/) });
    const failing = world({ api: () => json({ ok: false, contract: BOARD, indexedBlock: 100, head: null, lagging: "the node did not answer (RPC_ERROR)" }, 503) });
    const v2 = verdict(await runChecks(cfg(), failing.deps));
    expect(v2.exitCode).toBe(1);
    expect(byCheck(await runChecks(cfg(), failing.deps)).api!.fix).toContain("docker compose stop api");
  });

  test("an API serving another contract fails; a slow but current API warns (the website waits 8 s)", async () => {
    const other = world({ api: () => json({ ok: true, contract: "0x0a609f2b9c68197bcd326141ebf9fd9dcd7f9038", indexedBlock: 1, head: 1, lagging: null }) });
    expect(byCheck(await runChecks(cfg(), other.deps)).api).toMatchObject({ level: "fail", detail: expect.stringContaining("not 0x3a55a7cc") });
    const slow = world({ slowMs: { api: 9_000 } });
    expect(byCheck(await runChecks(cfg(), slow.deps)).api).toMatchObject({ level: "warn", detail: expect.stringContaining("took 9.0 s") });
  });

  test("the website showing the API banner is a FAIL even when the API itself answers (Render points at an old tunnel)", async () => {
    const w = world({ web: () => new Response("<h2>The API is not reachable at https://old-words.trycloudflare.com</h2>") });
    const f = byCheck(await runChecks(cfg(), w.deps)).web!;
    expect(f.level).toBe("fail");
    expect(f.fix).toContain("PCBX_API_URL");
    const asleep = world({ slowMs: { web: 40_000 } });
    expect(byCheck(await runChecks(cfg(), asleep.deps)).web).toMatchObject({ level: "warn", detail: expect.stringContaining("asleep") });
  });

  test("accounts: below the minimum or hollow FAILs with the address to fund; below the recommended only WARNs; a hollow sim is allowed", async () => {
    const client = actors.find((a) => a.id === "client")!;
    const d1 = actors.find((a) => a.id === "d1")!;
    const sim = actors.find((a) => a.id === "sim")!;
    const mirror: Route = (url) => {
      if (url.includes("/blocks")) return json({ blocks: [{ timestamp: { to: `${NOW / 1000}.0` } }] });
      if (url.includes("/contracts/")) return json({});
      if (url.endsWith(client.address)) return json({ account: "0.0.1", key: { _type: "ECDSA_SECP256K1" }, balance: { balance: MIN_FUNDING.client - 1 } });
      if (url.endsWith(d1.address)) return json({ account: "0.0.2", key: { _type: "ECDSA_SECP256K1" }, balance: { balance: MIN_FUNDING.d1 + 1 } });
      if (url.endsWith(sim.address)) return json({ account: "0.0.3", key: null, balance: { balance: FUNDING.sim } });
      const a = actors.find((x) => url.endsWith(x.address))!;
      return json({ account: "0.0.9", key: { _type: "ECDSA_SECP256K1" }, balance: { balance: FUNDING[a.id] } });
    };
    const f = byCheck(await runChecks(cfg(), world({ mirror }).deps)).accounts!;
    expect(f.level).toBe("fail");
    expect(f.detail).toBe("client 4.99999999 HBAR < 5 HBAR");
    expect(f.fix).toContain(client.address);
    const onlyLow: Route = (url) => (url.endsWith(client.address) ? json({ account: "0.0.1", key: { _type: "ECDSA_SECP256K1" }, balance: { balance: FUNDING.client - 1 } }) : mirrorOk(url));
    const low = byCheck(await runChecks(cfg(), world({ mirror: onlyLow }).deps)).accounts!;
    expect(low).toMatchObject({ level: "warn", detail: expect.stringContaining("client 99.99999999 HBAR") });
    const hollow: Route = (url) => (url.endsWith(d1.address) ? json({ account: "0.0.2", key: null, balance: { balance: FUNDING.d1 } }) : mirrorOk(url));
    expect(byCheck(await runChecks(cfg(), world({ mirror: hollow }).deps)).accounts).toMatchObject({ level: "fail", detail: "d1 0.0.2 is hollow", fix: expect.stringContaining("hedera-complete.ts") });
    const missing: Route = (url) => (url.endsWith(d1.address) ? json({ _status: { messages: [{ message: "Not found" }] } }, 404) : mirrorOk(url));
    expect(byCheck(await runChecks(cfg(), world({ mirror: missing }).deps)).accounts).toMatchObject({ level: "fail", detail: "d1 has no account" });
  });

  test("contracts: a configured address with no contract on the mirror node FAILs, naming it", async () => {
    const mirror: Route = (url) => (url.endsWith(`/contracts/${ESCROW}`) ? json({}, 404) : mirrorOk(url));
    expect(byCheck(await runChecks(cfg(), world({ mirror }).deps)).contracts).toMatchObject({ level: "fail", detail: `no contract at PrintEscrow ${ESCROW}` });
  });

  test("a stale mirror node WARNs; unreachable services FAIL instead of throwing", async () => {
    const stale: Route = (url) => (url.includes("/blocks") ? json({ blocks: [{ timestamp: { to: `${NOW / 1000 - 300}.0` } }] }) : mirrorOk(url));
    expect(byCheck(await runChecks(cfg(), world({ mirror: stale }).deps)).mirror).toMatchObject({ level: "warn" });
    const down = byCheck(await runChecks(cfg(), world({ api: () => "throw", web: () => "throw", rpc: () => "throw", mirror: () => "throw" }).deps));
    for (const c of ["api", "web", "rpc", "mirror", "contracts", "accounts"]) expect(down[c]!.level, c).toBe("fail");
  });

  test("config from the environment: API URL fallbacks, contracts that are set, accounts from PCBX_WATCH_ACCOUNTS or derived from the keys file", () => {
    const env = { PCBX_PUBLIC_API_URL: "https://a.trycloudflare.com", PCBX_JOBBOARD_ADDRESS: BOARD.toUpperCase().replace("0X", "0x"), PCBX_ESCROW_ADDRESS: ESCROW };
    const listed = `client=${actors[0]!.address},d1=${actors[1]!.address}`;
    const c = watchConfigFromEnv({ ...env, PCBX_WATCH_ACCOUNTS: listed }, () => {
      throw new Error("must not read the keys file");
    });
    expect(c).toMatchObject({ apiUrl: "https://a.trycloudflare.com", board: BOARD, rpcUrl: "https://testnet.hashio.io/api", webUrl: "https://fabswarm-web.onrender.com" });
    expect(c.contracts).toEqual([{ name: "JobBoard", address: BOARD }, { name: "PrintEscrow", address: ESCROW }]);
    expect(c.accounts).toEqual([{ id: "client", address: actors[0]!.address }, { id: "d1", address: actors[1]!.address }]);
    const keys = generateEnv();
    const fromFile = watchConfigFromEnv({ PCBX_HEALTH_API_URL: "https://h", PCBX_API_URL: "https://ignored" }, () => keys);
    expect(fromFile.apiUrl).toBe("https://h");
    expect(fromFile.accounts.map((a) => a.id)).toEqual(["client", "d1", "d2", "d3", "verifier", "mill", "sim"]);
    expect(JSON.stringify(fromFile)).not.toMatch(/key/i);
    expect(() => watchConfigFromEnv({})).toThrow(/PCBX_HEALTH_API_URL/);
    expect(() => watchConfigFromEnv({ PCBX_API_URL: "https://h", PCBX_RATINGS_ADDRESS: "0x12" }, () => keys)).toThrow(/PCBX_RATINGS_ADDRESS is not an address/);
    expect(() => watchConfigFromEnv({ PCBX_API_URL: "https://h", PCBX_WATCH_ACCOUNTS: "boss=0x00" })).toThrow(/unknown actor "boss"/);
  });
});

// The healthy mirror, for tests that override one account or contract.
function mirrorOk(url: string): Response {
  if (url.includes("/blocks")) return json({ blocks: [{ timestamp: { to: `${NOW / 1000}.0` } }] });
  if (url.includes("/contracts/")) return json({});
  const a = actors.find((x) => url.endsWith(x.address))!;
  return json({ account: "0.0.9", key: { _type: "ECDSA_SECP256K1" }, balance: { balance: FUNDING[a.id] } });
}
