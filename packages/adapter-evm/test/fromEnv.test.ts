// chainPortsFromEnv: the env-driven factory the services use in chain mode. One actor's ports from PCBX_* variables
// and that actor's private key. Runs against a throwaway anvil; the error cases check that a bad setup is refused
// loudly, names the variable, and never puts the key into a message.
import { createServer, type Server } from "node:http";
import { commitment, type Hex, type PaymentRequirements } from "@fabswarm/core";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { chainPortsFromEnv, ChainConfigError } from "../src/fromEnv.ts";
import { NATIVE_UNITS } from "../src/units.ts";
import { ratingsDeployData } from "../src/ratings.ts";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "../src/testing.ts";

const [owner, client, designer, verifier] = ANVIL_KEYS.map((k) => privateKeyToAccount(k));
const H = (b: string) => `0x${b.repeat(32)}` as Hex;
const PAYEE = "0x00000000000000000000000000000000000000a1" as const;

let anvil: Anvil;
let c: ReturnType<typeof testClients>;
let board: { address: `0x${string}`; blockNumber: bigint };
beforeAll(async () => {
  anvil = await startAnvil();
  c = testClients(anvil.rpcUrl);
  board = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: owner!, verifier: verifier!.address });
});
afterAll(async () => anvil?.stop());

const env = (over: Record<string, string | undefined> = {}) => ({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: board.address, ...over });
const req = (over: Partial<PaymentRequirements> = {}): PaymentRequirements => ({ scheme: "exact", network: `chain:${ANVIL_CHAIN_ID}`, asset: "ETH", amount: "1000", payTo: PAYEE, maxTimeoutSeconds: 60, extra: { jobId: 1 }, ...over });

// Everything an error exposes: message, stack, own properties, the cause chain.
function everything(e: unknown): string {
  const seen = new Set<unknown>();
  const parts: string[] = [];
  const walk = (x: unknown) => {
    if (x === null || x === undefined || seen.has(x)) return;
    seen.add(x);
    if (x instanceof Error) {
      parts.push(x.message, x.stack ?? "", String((x as { details?: unknown }).details ?? ""));
      for (const k of Object.getOwnPropertyNames(x)) walk((x as unknown as Record<string, unknown>)[k]);
    } else if (typeof x === "object") {
      for (const v of Object.values(x)) walk(v);
    } else parts.push(String(x));
  };
  walk(e);
  return parts.join("\n");
}

describe("chainPortsFromEnv: the ports work", () => {
  test("defaults: chain id read from the node, anvil gets native units, network chain:<id>, asset ETH, the key's address", async () => {
    const p = await chainPortsFromEnv(env(), { key: ANVIL_KEYS[1]! });
    expect(p.network).toBe(`chain:${ANVIL_CHAIN_ID}`);
    expect(p.asset).toBe("ETH");
    expect(p.units).toEqual(NATIVE_UNITS);
    expect(p.address).toBe(client!.address.toLowerCase());
  });

  test("a board call and a payment through the returned ports, and the verifier accepts that payment", async () => {
    const t0 = Number((await c.public.getBlock()).timestamp);
    const p = await chainPortsFromEnv(env({ PCBX_CHAIN_ID: String(ANVIL_CHAIN_ID) }), { key: ANVIL_KEYS[1]! });
    const d = await chainPortsFromEnv(env(), { key: ANVIL_KEYS[2]! });
    const { jobId, txRef } = await p.board.postJob({ client: p.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 7, commitDl: t0 + 1000, revealDl: t0 + 2000, scoreDl: t0 + 3000 });
    expect(txRef).toMatch(/^0x[0-9a-f]{64}$/);
    await d.board.commit({ jobId, designer: d.address, commitment: commitment(jobId, d.address, H("11"), H("01")) });
    expect(await p.board.getJob(jobId)).toMatchObject({ jobId, bounty: 7, client: client!.address.toLowerCase(), commits: [designer!.address.toLowerCase()] });

    const q = req({ amount: "2500", extra: { jobId } });
    const before = await c.public.getBalance({ address: PAYEE });
    const { paymentRef } = await p.payments.pay(q, p.address);
    expect((await c.public.getBalance({ address: PAYEE })) - before).toBe(2500n);
    expect(await p.paymentVerifier.verify(paymentRef, q)).toEqual({ ok: true });
    // the verifier is pinned to this chain's network id (a reference it has not seen, so the reuse check does not answer first)
    expect(await p.paymentVerifier.verify(H("ab"), { ...q, network: "eip155:31337" })).toEqual({ ok: false, reason: "NETWORK" });
  });

  test("PCBX_CHAIN_UNITS=hedera on a local dev chain (31337) is refused, naming PCBX_CHAIN_UNITS and the chain id: anvil has no weibar/tinybar split", async () => {
    const err = await chainPortsFromEnv(env({ PCBX_CHAIN_UNITS: "hedera" }), { key: ANVIL_KEYS[1]! }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_UNITS" });
    expect((err as Error).message).toMatch(/not allowed on chain 31337/);
  });

  test("PCBX_CHAIN_UNITS=scaled (anvil showing tinybar-sized amounts): 10^10 on the wire and in the contract, HBAR asset, a 3-HBAR bounty round-trips", async () => {
    const t0 = Number((await c.public.getBlock()).timestamp);
    const p = await chainPortsFromEnv(env({ PCBX_CHAIN_UNITS: "scaled" }), { key: ANVIL_KEYS[1]! });
    expect(p.units).toEqual({ rpcPerUnit: 10n ** 10n, contractPerUnit: 10n ** 10n });
    expect(p.asset).toBe("HBAR"); // the demo's stand-in for tinybar amounts: the site and the autopilot say HBAR
    const { jobId } = await p.board.postJob({ client: p.address, draftHash: H("aa"), rulesHash: H("bb"), bounty: 300_000_000, commitDl: t0 + 1000, revealDl: t0 + 2000, scoreDl: t0 + 3000 });
    expect((await p.board.getJob(jobId)).bounty).toBe(300_000_000);
  });

  test("PCBX_CHAIN_UNITS=native on anvil is the same as the default", async () => {
    const p = await chainPortsFromEnv(env({ PCBX_CHAIN_UNITS: "native" }), { key: ANVIL_KEYS[1]! });
    expect(p.units).toEqual(NATIVE_UNITS);
    expect(p.asset).toBe("ETH");
  });

  test("one actor's ports share the per-signer queue: a parallel board write and payment both land", async () => {
    const t0 = Number((await c.public.getBlock()).timestamp);
    const p = await chainPortsFromEnv(env(), { key: ANVIL_KEYS[1]! });
    const [posted, paid] = await Promise.all([
      p.board.postJob({ client: p.address, draftHash: H("cc"), rulesHash: H("dd"), bounty: 1, commitDl: t0 + 1000, revealDl: t0 + 2000, scoreDl: t0 + 3000 }),
      p.payments.pay(req({ amount: "5" }), p.address),
    ]);
    expect(posted.txRef).toMatch(/^0x[0-9a-f]{64}$/);
    expect(paid.paymentRef).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

describe("chainPortsFromEnv: refuses a bad setup loudly", () => {
  const KEY = ANVIL_KEYS[1]!;

  test.each(["PCBX_CHAIN_RPC_URL", "PCBX_JOBBOARD_ADDRESS"])("a missing %s is a typed error naming it", async (name) => {
    for (const value of [undefined, "", "   "]) {
      const err = await chainPortsFromEnv(env({ [name]: value }), { key: KEY }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ChainConfigError);
      expect(err).toMatchObject({ code: "BAD_CONFIG", status: 400, variable: name });
      expect((err as Error).message).toContain(name);
      expect((err as Error).message).toContain("is required");
    }
  });

  test("a malformed key is refused, naming the key option, and the key text is not in the message", async () => {
    const bad = ["", "not a key", "0x1234", "0x" + "zz".repeat(32), ANVIL_KEYS[1]!.slice(2), "0x" + "00".repeat(32), "0x" + "ff".repeat(32), ANVIL_KEYS[1]! + "00"];
    for (const key of bad) {
      const err = await chainPortsFromEnv(env(), { key: key as Hex }).catch((e: unknown) => e);
      expect(err, `key ${JSON.stringify(key)}`).toBeInstanceOf(ChainConfigError);
      expect(err).toMatchObject({ code: "BAD_CONFIG", status: 400, variable: "key" });
      if (key.length > 0) expect(everything(err)).not.toContain(key);
      expect(everything(err)).not.toContain(KEY.slice(2));
    }
    const err = await chainPortsFromEnv(env(), {} as { key: Hex }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChainConfigError);
  });

  test("a contract address that is not an address is PCBX_JOBBOARD_ADDRESS", async () => {
    for (const a of ["0x1234", "board", "0x" + "g".repeat(40)]) {
      const err = await chainPortsFromEnv(env({ PCBX_JOBBOARD_ADDRESS: a }), { key: KEY }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_JOBBOARD_ADDRESS" });
    }
  });

  test("PCBX_RATINGS_ADDRESS: unset gives no ratings port; a deployed Ratings gives one that reads; a bad or code-less address is refused by name", async () => {
    expect((await chainPortsFromEnv(env(), { key: KEY })).ratings).toBeUndefined();
    const hash = await c.wallet.sendTransaction({ account: owner!, data: ratingsDeployData(board.address), chain: c.wallet.chain });
    const ratingsAddress = (await c.public.waitForTransactionReceipt({ hash })).contractAddress!;
    const ports = await chainPortsFromEnv(env({ PCBX_RATINGS_ADDRESS: ratingsAddress }), { key: KEY });
    expect(await ports.ratings!.scoreOf(PAYEE, "manufacturer")).toEqual({ count: 0, sum: 0, weight: 0n, weightedSum: 0n });
    for (const bad of ["0x1234", PAYEE]) {
      const err = await chainPortsFromEnv(env({ PCBX_RATINGS_ADDRESS: bad }), { key: KEY }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_RATINGS_ADDRESS" });
    }
  });

  test("an address with no contract code is refused, naming PCBX_JOBBOARD_ADDRESS", async () => {
    const err = await chainPortsFromEnv(env({ PCBX_JOBBOARD_ADDRESS: PAYEE }), { key: KEY }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChainConfigError);
    expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_JOBBOARD_ADDRESS" });
    expect((err as Error).message).toMatch(/no (contract )?code/i);
    expect(everything(err)).not.toContain(KEY.slice(2));
  });

  test("PCBX_CHAIN_ID that is not a positive integer, or differs from the node's, is refused", async () => {
    for (const id of ["abc", "-1", "0", "31337.5", "1e3"]) {
      const err = await chainPortsFromEnv(env({ PCBX_CHAIN_ID: id }), { key: KEY }).catch((e: unknown) => e);
      expect(err, id).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_ID" });
    }
    const err = await chainPortsFromEnv(env({ PCBX_CHAIN_ID: "296" }), { key: KEY }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_ID" });
    expect((err as Error).message).toContain("31337");
  });

  test("PCBX_CHAIN_UNITS other than native or hedera is refused", async () => {
    for (const u of ["wei", "HEDERA", "1"]) {
      const err = await chainPortsFromEnv(env({ PCBX_CHAIN_UNITS: u }), { key: KEY }).catch((e: unknown) => e);
      expect(err, u).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_UNITS" });
    }
  });

  test("an unreachable node is PCBX_CHAIN_RPC_URL, and the URL (which may carry an API key) is not echoed", async () => {
    const secretUrl = "http://127.0.0.1:1/v1/SECRET-API-KEY-123";
    const err = await chainPortsFromEnv(env({ PCBX_CHAIN_RPC_URL: secretUrl }), { key: KEY }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_RPC_URL" });
    expect((err as Error).message).not.toContain("SECRET-API-KEY-123");
    expect(everything(err)).not.toContain(KEY.slice(2));
  });

  describe("a node on a chain with no default units", () => {
    let stub: Server;
    let url: string;
    beforeAll(async () => {
      stub = createServer((req, res) => {
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => {
          const { id, method } = JSON.parse(body) as { id: number; method: string };
          const result = method === "eth_chainId" ? "0x4d2" : "0x";
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
        });
      });
      await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
      url = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
    });
    afterAll(() => new Promise<void>((r) => stub.close(() => r())));

    test("without PCBX_CHAIN_UNITS it is refused naming PCBX_CHAIN_UNITS; with it the chain id still has to be a real one", async () => {
      const err = await chainPortsFromEnv(env({ PCBX_CHAIN_RPC_URL: url }), { key: KEY }).catch((e: unknown) => e);
      expect(err).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_UNITS" });
      // the stub has no code at any address: with units given, the failure moves on to the contract check
      const err2 = await chainPortsFromEnv(env({ PCBX_CHAIN_RPC_URL: url, PCBX_CHAIN_UNITS: "native" }), { key: KEY }).catch((e: unknown) => e);
      expect(err2).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_JOBBOARD_ADDRESS" });
    });
  });

  describe("units that do not fit the chain (a node that says it is Hedera testnet, chain 296)", () => {
    let stub: Server;
    let url: string;
    beforeAll(async () => {
      stub = createServer((req, res) => {
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => {
          const { id, method } = JSON.parse(body) as { id: number; method: string };
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? "0x128" : "0x" }));
        });
      });
      await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
      url = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
    });
    afterAll(() => new Promise<void>((r) => stub.close(() => r())));

    test("native and scaled are refused on chain 296, naming PCBX_CHAIN_UNITS and the chain id", async () => {
      for (const u of ["scaled", "native"]) {
        const err = await chainPortsFromEnv(env({ PCBX_CHAIN_RPC_URL: url, PCBX_CHAIN_UNITS: u }), { key: KEY }).catch((e: unknown) => e);
        expect(err, u).toMatchObject({ code: "BAD_CONFIG", variable: "PCBX_CHAIN_UNITS" });
        expect((err as Error).message, u).toMatch(/not allowed on chain 296/);
        expect((err as Error).message, u).toContain(u);
      }
    });
    test("hedera (explicit or the default) passes the units check on chain 296: the failure moves on to the contract check", async () => {
      for (const over of [{ PCBX_CHAIN_UNITS: "hedera" }, {}]) {
        const err = await chainPortsFromEnv(env({ PCBX_CHAIN_RPC_URL: url, ...over }), { key: KEY }).catch((e: unknown) => e);
        expect(err, JSON.stringify(over)).toMatchObject({ variable: "PCBX_JOBBOARD_ADDRESS" });
      }
    });
  });

  test("the key never appears in any error, whatever the failure", async () => {
    const cases: Record<string, string | undefined>[] = [
      { PCBX_CHAIN_RPC_URL: undefined },
      { PCBX_JOBBOARD_ADDRESS: undefined },
      { PCBX_JOBBOARD_ADDRESS: PAYEE },
      { PCBX_JOBBOARD_ADDRESS: "nope" },
      { PCBX_CHAIN_ID: "5" },
      { PCBX_CHAIN_UNITS: "x" },
      { PCBX_CHAIN_RPC_URL: "http://127.0.0.1:1" },
      { PCBX_CHAIN_RPC_URL: "not a url" },
    ];
    for (const over of cases) {
      const err = await chainPortsFromEnv(env(over), { key: KEY }).catch((e: unknown) => e);
      expect(err, JSON.stringify(over)).toBeInstanceOf(ChainConfigError);
      const text = everything(err);
      expect(text).not.toContain(KEY.slice(2));
      expect(text).not.toContain(KEY);
    }
  });
});
