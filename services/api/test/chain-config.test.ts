// Chain mode's settings (environment), the startup checks, the plain-Node load of src/chain, and `node src/main.ts`
// in chain mode against a spawned anvil.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HEDERA_UNITS, LOCAL_DEV_CHAIN_IDS, NATIVE_UNITS, SCALED_UNITS } from "@fabswarm/adapter-evm";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, type Anvil } from "@fabswarm/adapter-evm/testing";
import { custom } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { chainSettings, connectChain, ChainSettingsError, type ChainSettings } from "../src/chain/mode.ts";
import { openDb } from "../src/db.ts";

const RPC = "https://rpc.example/v1/SECRET-KEY";
const ADDR = "0x00000000000000000000000000000000000000AB";

describe("chainSettings", () => {
  test("no chain variables: phase-1 mode (null)", () => {
    expect(chainSettings({})).toBeNull();
    expect(chainSettings({ PCBX_CHAIN_RPC_URL: " ", PCBX_JOBBOARD_ADDRESS: "" })).toBeNull();
  });

  test("both variables: chain mode with defaults", () => {
    expect(chainSettings({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR })).toEqual({
      rpcUrl: RPC, contract: ADDR.toLowerCase(), confirmations: 0, pollMs: 1000, maxLag: 100,
    }); // no startBlock: connectChain decides (required except on a local dev chain)
  });

  test("PCBX_ROOT_NAME and PCBX_VERIFIER_NAME are carried as the payee names (verifier.<root> unless named)", () => {
    const base = { PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR };
    expect(chainSettings({ ...base, PCBX_ROOT_NAME: "acme.eth" })).toMatchObject({ names: { root: "acme.eth", verifier: "verifier.acme.eth" } });
    expect(chainSettings({ ...base, PCBX_ROOT_NAME: "acme.eth", PCBX_VERIFIER_NAME: "fees.acme.eth" })).toMatchObject({ names: { root: "acme.eth", verifier: "fees.acme.eth" } });
    expect(chainSettings({ ...base, PCBX_ROOT_NAME: " " })).not.toHaveProperty("names");
  });

  test("PCBX_CHAIN_INDEX_WAIT_SECONDS: carried only when set (the default, 120, is startup.ts's); a non-negative integer, 0 meaning do not wait", () => {
    const base = { PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR };
    expect(chainSettings(base)).not.toHaveProperty("indexWaitSeconds");
    expect(chainSettings({ ...base, PCBX_CHAIN_INDEX_WAIT_SECONDS: "45" })).toMatchObject({ indexWaitSeconds: 45 });
    expect(chainSettings({ ...base, PCBX_CHAIN_INDEX_WAIT_SECONDS: "0" })).toMatchObject({ indexWaitSeconds: 0 });
    for (const bad of ["-1", "1.5", "abc"]) expect(() => chainSettings({ ...base, PCBX_CHAIN_INDEX_WAIT_SECONDS: bad }), bad).toThrow(/PCBX_CHAIN_INDEX_WAIT_SECONDS must be an integer >= 0/);
  });

  test("the optional variables", () => {
    expect(
      chainSettings({
        PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_START_BLOCK: "1234", PCBX_CHAIN_ID: "296", PCBX_CHAIN_UNITS: "hedera",
        PCBX_CHAIN_CONFIRMATIONS: "2", PCBX_CHAIN_POLL_MS: "500", PCBX_CHAIN_MAX_LAG: "7",
      }),
    ).toEqual({ rpcUrl: RPC, contract: ADDR.toLowerCase(), startBlock: 1234n, chainId: 296, units: HEDERA_UNITS, confirmations: 2, pollMs: 500, maxLag: 7 });
    expect(chainSettings({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_UNITS: "native" })?.units).toBe(NATIVE_UNITS);
    expect(chainSettings({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_UNITS: "scaled" })?.units).toBe(SCALED_UNITS); // make demo-chain: anvil with tinybar-sized amounts
  });

  test("PCBX_PAYMENTS=x402 turns the memo-transfer block scan off; any other value (or none) leaves the default", () => {
    const base = { PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR };
    expect(chainSettings({ ...base, PCBX_PAYMENTS: "x402" })).toMatchObject({ memoTransfers: false });
    expect(chainSettings(base)).not.toHaveProperty("memoTransfers");
    expect(chainSettings({ ...base, PCBX_PAYMENTS: "native" })).not.toHaveProperty("memoTransfers");
  });

  test("PCBX_CHAIN_JOBS_CACHE_MS is read when set (0 turns the GET /jobs cache off) and absent otherwise", () => {
    expect(chainSettings({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_JOBS_CACHE_MS: "500" })?.jobsCacheMs).toBe(500);
    expect(chainSettings({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_JOBS_CACHE_MS: "0" })?.jobsCacheMs).toBe(0);
    expect(chainSettings({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR })).not.toHaveProperty("jobsCacheMs");
  });

  test.each([
    [{ PCBX_CHAIN_RPC_URL: RPC }, "PCBX_JOBBOARD_ADDRESS"],
    [{ PCBX_JOBBOARD_ADDRESS: ADDR }, "PCBX_CHAIN_RPC_URL"],
    [{ PCBX_CHAIN_RPC_URL: "not a url", PCBX_JOBBOARD_ADDRESS: ADDR }, "PCBX_CHAIN_RPC_URL"],
    [{ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: "0x1234" }, "PCBX_JOBBOARD_ADDRESS"],
    [{ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_START_BLOCK: "-1" }, "PCBX_CHAIN_START_BLOCK"],
    [{ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_ID: "0" }, "PCBX_CHAIN_ID"],
    [{ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_UNITS: "wei" }, "PCBX_CHAIN_UNITS"],
    [{ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_CONFIRMATIONS: "x" }, "PCBX_CHAIN_CONFIRMATIONS"],
    [{ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_POLL_MS: "1" }, "PCBX_CHAIN_POLL_MS"],
    [{ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_MAX_LAG: "0" }, "PCBX_CHAIN_MAX_LAG"],
    [{ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_JOBS_CACHE_MS: "-1" }, "PCBX_CHAIN_JOBS_CACHE_MS"],
  ])("%o is refused naming %s, never quoting the URL", (env, variable) => {
    let err: unknown;
    try {
      chainSettings(env);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ChainSettingsError);
    expect((err as ChainSettingsError).variable).toBe(variable);
    expect((err as Error).message).not.toContain("SECRET");
  });
});

describe("connectChain", () => {
  const fake = (answers: Record<string, unknown>) =>
    custom({
      async request({ method }) {
        if (!(method in answers)) throw new Error(`${RPC} refused`);
        return answers[method];
      },
    }, { retryCount: 0 });
  const settings = chainSettings({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR })!;
  const connect = (answers: Record<string, unknown>, s = settings) => connectChain(s, openDb(":memory:"), () => {}, fake(answers));
  const refusal = async (p: Promise<unknown>) => {
    const e = await p.then(() => null, (x: unknown) => x as ChainSettingsError);
    expect(e).toBeInstanceOf(ChainSettingsError);
    expect(e!.message).not.toContain("SECRET");
    return e!.variable;
  };

  test("an unreachable node, a chain id mismatch, an unknown chain without units, and no code at the address are refused", async () => {
    expect(await refusal(connect({}))).toBe("PCBX_CHAIN_RPC_URL");
    expect(await refusal(connect({ eth_chainId: "0x7a69" }, { ...settings, chainId: 296 }))).toBe("PCBX_CHAIN_ID");
    expect(await refusal(connect({ eth_chainId: "0x1" }))).toBe("PCBX_CHAIN_UNITS");
    expect(await refusal(connect({ eth_chainId: "0x7a69", eth_getCode: "0x" }))).toBe("PCBX_JOBBOARD_ADDRESS");
  });

  test("units that do not fit the chain are refused, naming PCBX_CHAIN_UNITS, the value and the chain id; every fitting pair is accepted", async () => {
    const hedera296 = { eth_chainId: "0x128", eth_getCode: "0x6000", eth_blockNumber: "0x3e8" };
    const anvil = { eth_chainId: "0x7a69", eth_getCode: "0x6000", eth_blockNumber: "0x5" };
    const withUnits = (u: typeof SCALED_UNITS) => ({ ...settings, units: u, startBlock: 990n });
    for (const bad of [SCALED_UNITS, NATIVE_UNITS]) {
      const e = await connect(hedera296, withUnits(bad)).then(() => null, (x: ChainSettingsError) => x);
      expect(e, "hedera chain").toBeInstanceOf(ChainSettingsError);
      expect(e!.variable).toBe("PCBX_CHAIN_UNITS");
      expect(e!.message).toMatch(/not allowed on chain 296/);
    }
    const e = await connect(anvil, withUnits(HEDERA_UNITS)).then(() => null, (x: ChainSettingsError) => x);
    expect(e).toBeInstanceOf(ChainSettingsError);
    expect(e!.variable).toBe("PCBX_CHAIN_UNITS");
    expect(e!.message).toMatch(/not allowed on chain 31337/);
    await connect(hedera296, withUnits(HEDERA_UNITS));
    await connect(anvil, withUnits(SCALED_UNITS));
    await connect(anvil, withUnits(NATIVE_UNITS));
  });

  test("Hedera mainnet (295) is refused without PCBX_ALLOW_MAINNET=1, naming it; with it, the node is accepted (the start block is still required)", async () => {
    const mainnet = { eth_chainId: "0x127", eth_getCode: "0x6000", eth_blockNumber: "0x5" };
    expect(await refusal(connect(mainnet, { ...settings, startBlock: 990n }))).toBe("PCBX_ALLOW_MAINNET");
    const e = await connect(mainnet, { ...settings, startBlock: 990n }).then(() => null, (x: ChainSettingsError) => x);
    expect(e!.message).toMatch(/PCBX_ALLOW_MAINNET is required for chain 295/);
    expect(chainSettings({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_ALLOW_MAINNET: "1" })).toMatchObject({ allowMainnet: true });
    for (const v of [undefined, "", "0", "true"]) expect(chainSettings({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_ALLOW_MAINNET: v })).not.toHaveProperty("allowMainnet");
    expect(await refusal(connect(mainnet, { ...settings, allowMainnet: true }))).toBe("PCBX_CHAIN_START_BLOCK");
    const ok = await connect(mainnet, { ...settings, allowMainnet: true, startBlock: 990n });
    expect((await ok.health()).body).toMatchObject({ chainId: 295, units: "hedera" });
    // every other chain id never needs it
    await connect({ eth_chainId: "0x128", eth_getCode: "0x6000", eth_blockNumber: "0x5" }, { ...settings, startBlock: 990n });
  });

  test("/health reports the units the API is actually using (native, hedera, scaled), on the ok, the lagging and the node-down bodies alike", async () => {
    const anvil = { eth_chainId: "0x7a69", eth_getCode: "0x6000" };
    const hedera296 = { eth_chainId: "0x128", eth_getCode: "0x6000" };
    const cases: [string, Record<string, unknown>, ChainSettings][] = [
      ["native", anvil, { ...settings, units: NATIVE_UNITS }],
      ["scaled", anvil, { ...settings, units: SCALED_UNITS }],
      ["hedera", hedera296, { ...settings, units: HEDERA_UNITS, startBlock: 990n }],
      ["hedera", hedera296, { ...settings, startBlock: 990n }], // by chain id: the default is what is reported, not what was written
      ["native", anvil, settings], // the default on a local dev chain
    ];
    for (const [name, node, s] of cases) {
      const ok = await connect({ ...node, eth_blockNumber: "0x5" }, s);
      expect(await ok.health(), name).toMatchObject({ status: 200, body: { ok: true, units: name } });
      const behind = await connect({ ...node, eth_blockNumber: "0x1000" }, s); // indexer at -1, head 4096: far over maxLag
      expect(await behind.health(), name).toMatchObject({ status: 503, body: { ok: false, units: name } });
      const down = await connect(node, s); // eth_blockNumber unanswered
      expect(await down.health(), name).toMatchObject({ status: 503, body: { ok: false, head: null, units: name } });
    }
  });

  test("a node with the contract: chain mode with the node's chain id and its default units", async () => {
    const mode = await connect({ eth_chainId: "0x7a69", eth_getCode: "0x6000", eth_blockNumber: "0x5" });
    expect((await mode.health()).body).toEqual({ ok: true, mode: "chain", chainId: 31337, contract: ADDR.toLowerCase(), indexedBlock: -1, head: 5, lagging: null, ignoredMemoTransfers: 0, units: "native" });
  });

  test("the start block: required on a non-dev chain, naming PCBX_CHAIN_START_BLOCK and the deployment block", async () => {
    const hedera = { eth_chainId: "0x128", eth_getCode: "0x6000", eth_blockNumber: "0x3e8" }; // chain 296, head 1000
    const variable = await refusal(connect(hedera));
    expect(variable).toBe("PCBX_CHAIN_START_BLOCK");
    const e = await connect(hedera).catch((x: Error) => x);
    expect((e as Error).message).toMatch(/deployment block/);
    expect((e as Error).message).toMatch(/296/);
  });

  test("the start block defaults to 0 on every chain id of adapter-evm's LOCAL_DEV_CHAIN_IDS (the one shared list)", async () => {
    for (const id of LOCAL_DEV_CHAIN_IDS) {
      const mode = await connect({ eth_chainId: `0x${id.toString(16)}`, eth_getCode: "0x6000", eth_blockNumber: "0x0" });
      expect(mode.indexer.indexedBlock(), `chain ${id}`).toBe(-1);
    }
  });

  test("the start block: default 0 on the local dev chain (31337), an explicit value honoured anywhere", async () => {
    const anvilLike = await connect({ eth_chainId: "0x7a69", eth_getCode: "0x6000", eth_blockNumber: "0x0" });
    expect(anvilLike.indexer.indexedBlock()).toBe(-1); // reads from block 0
    const s = chainSettings({ PCBX_CHAIN_RPC_URL: RPC, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_START_BLOCK: "990" })!;
    const hedera = await connect({ eth_chainId: "0x128", eth_getCode: "0x6000", eth_blockNumber: "0x3e8" }, s);
    expect(hedera.indexer.indexedBlock()).toBe(989);
    const local = await connect({ eth_chainId: "0x7a69", eth_getCode: "0x6000", eth_blockNumber: "0x3e8" }, s);
    expect(local.indexer.indexedBlock()).toBe(989);
  });
});

describe("src/chain loads under plain Node (type stripping)", () => {
  const dir = fileURLToPath(new URL("../src/chain/", import.meta.url));
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
    test(f, () => {
      expect(() => execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(dir + f).href)})`], { stdio: "pipe" })).not.toThrow();
    });
  }
});

describe("node src/main.ts", () => {
  let anvil: Anvil;
  let dir: string;
  beforeAll(async () => {
    anvil = await startAnvil(); // the contract is compiled once for the suite by test/globalSetup.ts
    dir = mkdtempSync(join(tmpdir(), "fabswarm-api-main-"));
  }, 120_000);
  afterAll(async () => {
    await anvil?.stop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
  const freePort = () =>
    new Promise<number>((resolve) => {
      const s = createServer().listen(0, "127.0.0.1", () => {
        const p = (s.address() as { port: number }).port;
        s.close(() => resolve(p));
      });
    });
  // Run main.ts until `until` says stop or it exits; returns its output and exit code (null: we stopped it).
  async function run(env: Record<string, string>, until: (port: number) => Promise<boolean>) {
    const port = await freePort();
    const child = spawn(process.execPath, [main], { env: { ...process.env, PORT: String(port), ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (out += d.toString()));
    const exited = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
    for (let i = 0; i < 200 && child.exitCode === null; i++) {
      if (await until(port).catch(() => false)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const stopped = child.exitCode === null;
    if (stopped) child.kill("SIGTERM");
    const code = await exited;
    return { out, code: stopped ? null : code };
  }

  test("starts in chain mode: /health reports the chain, writes are CHAIN_MODE; the database then refuses phase-1 mode", async () => {
    const owner = privateKeyToAccount(ANVIL_KEYS[0]!);
    const d = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner, verifier: owner.address });
    const db = join(dir, "chain.sqlite");
    let health: Record<string, unknown> = {};
    let write = 0;
    const r = await run({ PCBX_DB: db, PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: d.address, PCBX_CHAIN_START_BLOCK: String(d.blockNumber), PCBX_VERIFIER_ADDRESS: "", PCBX_CHAIN_INDEX_WAIT_SECONDS: "0" }, async (port) => { // 0: no waiting for payee records (the registry here is unseeded)
      health = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as Record<string, unknown>;
      write = (await fetch(`http://127.0.0.1:${port}/ledger/faucet`, { method: "POST", body: "{}" })).status;
      return health.indexedBlock === Number(d.blockNumber);
    });
    expect(r.code).toBeNull(); // still running when we stopped it
    expect(health).toMatchObject({ ok: true, mode: "chain", chainId: ANVIL_CHAIN_ID, contract: d.address.toLowerCase(), indexedBlock: Number(d.blockNumber) });
    expect(write).toBe(409);
    expect(r.out).not.toContain(anvil.rpcUrl);

    const phase1 = await run({ PCBX_DB: db, PCBX_CHAIN_RPC_URL: "", PCBX_JOBBOARD_ADDRESS: "", PCBX_VERIFIER_ADDRESS: `0x${"fe".padStart(40, "0")}` }, async () => false);
    expect(phase1.code).toBe(1);
    expect(phase1.out).toMatch(/written in chain mode/);
  });

  describe("the indexer waits for the payee records (listen first, then index)", () => {
    const TOKEN = "op-token";
    const verifierAddr = `0x${"fe".padStart(40, "0")}`;
    const envFor = (d: { address: string; blockNumber: bigint }, db: string, over: Record<string, string> = {}) => ({
      PCBX_DB: db, PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: d.address, PCBX_CHAIN_START_BLOCK: String(d.blockNumber), PCBX_VERIFIER_ADDRESS: "", PCBX_OPERATOR_TOKEN: TOKEN, PCBX_CHAIN_POLL_MS: "50", ...over,
    });
    const deploy = () => deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: privateKeyToAccount(ANVIL_KEYS[0]!), verifier: privateKeyToAccount(ANVIL_KEYS[0]!).address });
    const health = async (port: number) => {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    };
    const putVerifier = (port: number, name = "verifier.fabswarm.eth") =>
      fetch(`http://127.0.0.1:${port}/registry/${name}/text/eth.fabswarm.hedera-account`, { method: "PUT", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ value: verifierAddr }) });

    test("an unseeded registry: the API listens at once, /health is 503 with the waiting reason and a fixed indexedBlock; seeding over HTTP starts the indexer (200)", async () => {
      const d = await deploy();
      // `beforeSeed`: taken before the seed write. After it, a 503 "catching up" may come before the 200: only the checks taken
      // before the seed are about waiting for it (under load that window is wide enough to be seen).
      const seen: { status: number; waiting: unknown; indexed: unknown; beforeSeed: boolean }[] = [];
      let seeded = false;
      const r = await run(envFor(d, join(dir, "wait.sqlite")), async (port) => {
        const h = await health(port);
        seen.push({ status: h.status, waiting: h.body.waiting, indexed: h.body.indexedBlock, beforeSeed: !seeded });
        if (!seeded && seen.length >= 6) {
          expect((await putVerifier(port)).status).toBe(200); // `pnpm seed`'s write, over HTTP, after the API listens
          seeded = true;
        }
        return seeded && h.status === 200;
      });
      expect(r.code).toBeNull();
      const waiting = seen.filter((s) => s.status === 503 && s.beforeSeed);
      expect(waiting.length).toBeGreaterThanOrEqual(5);
      expect(waiting.every((s) => s.waiting === "waiting for payee records (seed the registry)")).toBe(true);
      expect(new Set(waiting.map((s) => s.indexed)).size).toBe(1); // no progress to mistake for indexing
      // Seeding started the indexer: healthy, no longer waiting, and never behind where it stood while it waited. (A 200 comes
      // within the allowed lag of the head, so the indexed block may still be the one before the deployment at that moment.)
      expect(seen.at(-1)).toMatchObject({ status: 200 });
      expect(seen.at(-1)?.waiting).toBeUndefined();
      expect(Number(seen.at(-1)?.indexed)).toBeGreaterThanOrEqual(Number(waiting[0]!.indexed));
      expect(r.out).toMatch(/fabswarm api listening/);
      expect(r.out.match(/waiting for payee records/g)?.length).toBe(1); // logged once, not per check
      expect(r.out).not.toMatch(/WITHOUT payee records/);
    }, 30_000);

    test("the wait is bounded: PCBX_CHAIN_INDEX_WAIT_SECONDS=1 starts the indexer anyway with one warning naming the verifier record", async () => {
      const d = await deploy();
      const r = await run(envFor(d, join(dir, "timeout.sqlite"), { PCBX_CHAIN_INDEX_WAIT_SECONDS: "1" }), async (port) => (await health(port)).status === 200);
      expect(r.code).toBeNull();
      expect(r.out.match(/starting WITHOUT payee records/g)?.length).toBe(1);
      expect(r.out).toContain("verifier.fabswarm.eth has no eth.fabswarm.hedera-account");
      expect(r.out).not.toContain(anvil.rpcUrl);
    }, 30_000);

    test("a persistent database whose registry is already seeded (a restart) indexes at once: no waiting state, no warning", async () => {
      const d = await deploy();
      const db = join(dir, "seeded.sqlite");
      const first = await run(envFor(d, db, { PCBX_CHAIN_INDEX_WAIT_SECONDS: "60" }), async (port) => {
        if ((await health(port)).body.waiting) await putVerifier(port);
        return (await health(port)).status === 200;
      });
      expect(first.code).toBeNull();
      const seen: number[] = [];
      const second = await run(envFor(d, db, { PCBX_CHAIN_INDEX_WAIT_SECONDS: "60" }), async (port) => {
        const h = await health(port);
        seen.push(h.status);
        return h.status === 200;
      });
      expect(second.code).toBeNull();
      expect(seen.at(-1)).toBe(200);
      expect(second.out).not.toMatch(/waiting for payee records|WITHOUT payee records/);
    }, 60_000);
  });

  test("a chain that is not a local dev chain, with no PCBX_CHAIN_START_BLOCK: exits non-zero saying to set it to the deployment block", async () => {
    // A node that is Hedera testnet (chain 296) and has code at the address; main.ts must stop before it indexes anything.
    const answers: Record<string, unknown> = { eth_chainId: "0x128", eth_getCode: "0x6000", eth_blockNumber: "0x3e8" };
    const node = createHttpServer((req, res) => {
      let raw = "";
      req.on("data", (d: Buffer) => (raw += d.toString()));
      req.on("end", () => {
        const q = JSON.parse(raw) as { id: number; method: string };
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: answers[q.method] ?? null }));
      });
    });
    await new Promise<void>((r) => node.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(node.address() as { port: number }).port}`;
    try {
      const r = await run({ PCBX_DB: ":memory:", PCBX_CHAIN_RPC_URL: url, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_VERIFIER_ADDRESS: "" }, async () => false);
      expect(r.code).toBe(1); // exited by itself, not stopped by us
      expect(r.out).toMatch(/chain mode: PCBX_CHAIN_START_BLOCK is required on chain 296/);
      expect(r.out).toMatch(/deployment block/);
      expect(r.out).not.toContain("listening"); // never got as far as serving
      // The same node with the variable set starts (and is stopped by the test).
      const ok = await run({ PCBX_DB: ":memory:", PCBX_CHAIN_RPC_URL: url, PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_START_BLOCK: "990", PCBX_VERIFIER_ADDRESS: "" }, async (port) => (await fetch(`http://127.0.0.1:${port}/health`)).status > 0);
      expect(ok.code).toBeNull();
      expect(ok.out).toMatch(/indexing from block 990/);
    } finally {
      await new Promise<void>((r) => node.close(() => r()));
    }
  });

  test("only one chain variable: refuses to start, naming the missing one", async () => {
    const r = await run({ PCBX_DB: ":memory:", PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: "" }, async () => false);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/PCBX_JOBBOARD_ADDRESS is required/);
  });
});
