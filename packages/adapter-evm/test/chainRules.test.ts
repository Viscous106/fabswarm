// The deployment-block rule (C1) and the mainnet refusal, for chainPortsFromEnv and the helpers the API and the scripts
// share. The anvil test mines blocks BEFORE deploying, so the deployment block is well above 0, and counts what
// eth_getLogs asks of the node through a forwarding proxy: reading from genesis would show up as a request below the start.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { assertNotMainnet, chainPortsFromEnv, ChainConfigError, MAINNET_CHAIN_IDS, parseStartBlock, resolveStartBlock } from "../src/index.ts";
import { ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "../src/testing.ts";

const [owner, , , verifier] = ANVIL_KEYS.map((k) => privateKeyToAccount(k));
const KEY = ANVIL_KEYS[1]!;
const thrown = (f: () => unknown): unknown => {
  try {
    f();
  } catch (e) {
    return e;
  }
  return undefined;
};

describe("parseStartBlock", () => {
  test("absent or blank is undefined; a non-negative safe integer is a bigint (0 included)", () => {
    for (const v of [undefined, "", "   "]) expect(parseStartBlock(v)).toBeUndefined();
    expect(parseStartBlock("0")).toBe(0n);
    expect(parseStartBlock(" 12345 ")).toBe(12345n);
  });
  test.each(["-1", "1.5", "abc", "1e3", "0x10", String(Number.MAX_SAFE_INTEGER) + "0"])("%s is refused, naming PCBX_CHAIN_START_BLOCK", (v) => {
    const err = thrown(() => parseStartBlock(v));
    expect(err).toBeInstanceOf(ChainConfigError);
    expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_START_BLOCK", problem: "must be an integer >= 0" });
  });
});

describe("resolveStartBlock: required except on a local dev chain", () => {
  test("an explicit value is honoured on any chain, 31337 included", () => {
    expect(resolveStartBlock(296, 4_000_000n)).toBe(4_000_000n);
    expect(resolveStartBlock(31337, 77n)).toBe(77n);
    expect(resolveStartBlock(296, 0n)).toBe(0n);
  });
  test("absent: 0 on 31337 only; anywhere else a typed error naming the variable and the deployment block", () => {
    expect(resolveStartBlock(31337, undefined)).toBe(0n);
    for (const id of [296, 295, 1, 1234]) {
      const err = thrown(() => resolveStartBlock(id, undefined));
      expect(err, String(id)).toBeInstanceOf(ChainConfigError);
      expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_START_BLOCK" });
      expect((err as Error).message).toContain("PCBX_CHAIN_START_BLOCK");
      expect((err as ChainConfigError).problem).toMatch(new RegExp(`is required on chain ${id}: set it to the JobBoard's deployment block`));
    }
  });
});

describe("assertNotMainnet", () => {
  test("Hedera mainnet (295) is refused without PCBX_ALLOW_MAINNET=1 and says how to allow it", () => {
    expect(MAINNET_CHAIN_IDS).toEqual([295]);
    for (const env of [{}, { PCBX_ALLOW_MAINNET: "" }, { PCBX_ALLOW_MAINNET: "0" }, { PCBX_ALLOW_MAINNET: "true" }, { PCBX_ALLOW_MAINNET: " yes" }]) {
      const err = thrown(() => assertNotMainnet(295, env));
      expect(err, JSON.stringify(env)).toBeInstanceOf(ChainConfigError);
      expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_ALLOW_MAINNET" });
      expect((err as Error).message).toMatch(/chain 295.*mainnet.*real HBAR.*PCBX_ALLOW_MAINNET=1/i);
    }
  });
  test("PCBX_ALLOW_MAINNET=1 allows it; every other chain id passes without it", () => {
    expect(() => assertNotMainnet(295, { PCBX_ALLOW_MAINNET: "1" })).not.toThrow();
    expect(() => assertNotMainnet(295, { PCBX_ALLOW_MAINNET: " 1 " })).not.toThrow();
    for (const id of [296, 297, 298, 31337, 1]) expect(() => assertNotMainnet(id, {})).not.toThrow();
  });
});

describe("chainPortsFromEnv on a node that says it is Hedera mainnet (295) or testnet (296)", () => {
  let stub: Server;
  let url: string;
  let chainIdHex = "0x127";
  beforeAll(async () => {
    stub = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const { id, method } = JSON.parse(body) as { id: number; method: string };
        res.setHeader("content-type", "application/json");
        // a contract at every address, so the checks after the code check are reached
        res.end(JSON.stringify({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? chainIdHex : "0x6000" }));
      });
    });
    await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
  });
  afterAll(() => new Promise<void>((r) => stub.close(() => r())));
  const env = (over: Record<string, string | undefined> = {}) => ({ PCBX_CHAIN_RPC_URL: url, PCBX_JOBBOARD_ADDRESS: "0x00000000000000000000000000000000000000c0", ...over });

  test("295 without PCBX_ALLOW_MAINNET=1 is refused naming PCBX_ALLOW_MAINNET, even with a start block", async () => {
    chainIdHex = "0x127";
    const err = await chainPortsFromEnv(env({ PCBX_CHAIN_START_BLOCK: "1000" }), { key: KEY }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChainConfigError);
    expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_ALLOW_MAINNET" });
  });
  test("295 with PCBX_ALLOW_MAINNET=1 gets past the refusal (and then needs its start block)", async () => {
    chainIdHex = "0x127";
    const noStart = await chainPortsFromEnv(env({ PCBX_ALLOW_MAINNET: "1" }), { key: KEY }).catch((e: unknown) => e);
    expect(noStart).toMatchObject({ variable: "PCBX_CHAIN_START_BLOCK" });
    const ok = await chainPortsFromEnv(env({ PCBX_ALLOW_MAINNET: "1", PCBX_CHAIN_START_BLOCK: "1000" }), { key: KEY });
    expect(ok.network).toBe("chain:295");
    expect(ok.asset).toBe("HBAR");
  });
  test("a non-dev chain id without PCBX_CHAIN_START_BLOCK is refused, naming it and the deployment block; with it, it is built", async () => {
    chainIdHex = "0x128";
    const err = await chainPortsFromEnv(env(), { key: KEY }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChainConfigError);
    expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_START_BLOCK" });
    expect((err as Error).message).toMatch(/PCBX_CHAIN_START_BLOCK.*chain 296.*deployment block/);
    const ok = await chainPortsFromEnv(env({ PCBX_CHAIN_START_BLOCK: "5000000" }), { key: KEY });
    expect(ok.network).toBe("chain:296");
  });
  test("a malformed PCBX_CHAIN_START_BLOCK is refused on any chain", async () => {
    chainIdHex = "0x128";
    for (const v of ["-1", "abc", "1.5"]) {
      const err = await chainPortsFromEnv(env({ PCBX_CHAIN_START_BLOCK: v }), { key: KEY }).catch((e: unknown) => e);
      expect(err, v).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_START_BLOCK" });
    }
  });
});

describe("chainPortsFromEnv passes the start block to its readers (anvil whose chain starts at block 1,000,000, contract deployed after)", () => {
  let dir: string | undefined;
  let anvil: Anvil;
  let proxy: Server;
  let proxyUrl: string;
  let deployedAt: bigint;
  let address: `0x${string}`;
  const getLogsFrom: bigint[] = [];
  beforeAll(async () => {
    // A genesis file with `number` 1,000,000 makes the chain start there (mining that many blocks would take minutes: anvil's
    // anvil_mine is quadratic). The contract is deployed after it, so block 0 is far below its deployment block and reading from
    // genesis costs 1,001 eth_getLogs pages of 1,000 blocks where the start block costs one.
    dir = mkdtempSync(join(tmpdir(), "fabswarm-genesis-"));
    const genesis = join(dir, "genesis.json");
    writeFileSync(
      genesis,
      JSON.stringify({
        config: { chainId: 31337, homesteadBlock: 0, eip150Block: 0, eip155Block: 0, eip158Block: 0, byzantiumBlock: 0, constantinopleBlock: 0, petersburgBlock: 0, istanbulBlock: 0, berlinBlock: 0, londonBlock: 0 },
        nonce: "0x0", timestamp: "0x1", extraData: "0x", gasLimit: "0x1c9c380", difficulty: "0x0", mixHash: `0x${"00".repeat(32)}`, coinbase: `0x${"00".repeat(20)}`, number: "0xf4240", alloc: {},
      }),
    );
    anvil = await startAnvil(["--init", genesis]);
    const d = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner!, verifier: verifier!.address });
    deployedAt = d.blockNumber;
    address = d.address;
    expect(deployedAt).toBeGreaterThan(1_000_000n);
    proxy = createServer((req, res) => {
      let body = "";
      req.on("data", (x) => (body += x));
      req.on("end", () => {
        const calls = JSON.parse(body) as { method: string; params?: { fromBlock?: string }[] } | { method: string; params?: { fromBlock?: string }[] }[];
        for (const call of Array.isArray(calls) ? calls : [calls]) if (call.method === "eth_getLogs") getLogsFrom.push(BigInt(call.params![0]!.fromBlock!));
        fetch(anvil.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body }).then(
          async (r) => {
            res.setHeader("content-type", "application/json");
            res.end(await r.text());
          },
          () => {
            res.statusCode = 502;
            res.end();
          },
        );
      });
    });
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    proxyUrl = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
  }, 90_000);
  afterAll(async () => {
    await new Promise<void>((r) => (proxy ? proxy.close(() => r()) : r()));
    await anvil?.stop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const env = (over: Record<string, string | undefined> = {}) => ({ PCBX_CHAIN_RPC_URL: proxyUrl, PCBX_JOBBOARD_ADDRESS: address, ...over });
  const draft = { draftHash: `0x${"aa".repeat(32)}`, rulesHash: `0x${"bb".repeat(32)}` } as const;

  test("getJob and listJobs ask eth_getLogs only from the start block up: none below it, one page per call", async () => {
    const p = await chainPortsFromEnv(env({ PCBX_CHAIN_START_BLOCK: String(deployedAt) }), { key: KEY });
    const now = Number((await testClients(anvil.rpcUrl).public.getBlock()).timestamp);
    const { jobId } = await p.board.postJob({ client: p.address, ...draft, bounty: 5, commitDl: now + 1000, revealDl: now + 2000, scoreDl: now + 3000 });
    getLogsFrom.length = 0;
    expect((await p.board.getJob(jobId)).jobId).toBe(jobId);
    expect((await p.board.listJobs()).map((j) => j.jobId)).toEqual([jobId]);
    expect(getLogsFrom.length).toBe(2); // one page per call (so the counter is live): head - start is far below 5,000 blocks
    expect(getLogsFrom.every((from) => from >= deployedAt)).toBe(true);
  });

  test("control: with no start block on 31337 the scan starts at genesis (the counter sees block 0 and 1001 pages)", async () => {
    const p = await chainPortsFromEnv(env(), { key: KEY });
    getLogsFrom.length = 0;
    await p.board.listJobs();
    expect(getLogsFrom[0]).toBe(0n);
    expect(getLogsFrom.length).toBe(1001); // 0..999, 1000..1999, ... up to the head: what the start block saves
  });

  test("an explicit start block is honoured on anvil too (not just required elsewhere): it replaces the 0 default", async () => {
    const p = await chainPortsFromEnv(env({ PCBX_CHAIN_START_BLOCK: String(deployedAt + 1n) }), { key: KEY });
    getLogsFrom.length = 0;
    await p.board.listJobs();
    expect(getLogsFrom.length).toBe(1);
    expect(getLogsFrom[0]).toBeGreaterThanOrEqual(deployedAt + 1n);
  });
});
