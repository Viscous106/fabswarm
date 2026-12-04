// A hosted RPC URL carries its API key in the path, and viem puts `URL: <rpc url>` into its error messages. Node's util.inspect
// (console.error with an error argument) prints a non-enumerable `cause` too, so the manufacturer logs error CODES only and
// never the error object. These tests make the chain fail with a plain error whose `cause` is a raw viem HttpRequestError
// naming https://rpc.example/v2/SECRETKEY (what a leaky adapter would throw) and read everything console.error received,
// the way the operator's mill.log would.
import { createServer, type Server } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createServer as createNetServer } from "node:net";
import { inspect } from "node:util";
import { HEADERS, decodeHeader, encodeHeader, type PaymentRequired } from "@fabswarm/core";
import { MemoryClaims } from "@fabswarm/core/server";
import { ANVIL_KEYS, deployJobBoard, startAnvil, type Anvil } from "@fabswarm/adapter-evm/testing";
import { HttpRequestError } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi, type MockInstance } from "vitest";
import { createManufacturer, errorLabel } from "../src/app.ts";
import { setup } from "./harness.ts";

const URL_WITH_KEY = "https://rpc.example/v2/SECRETKEY";
const leaky = (message: string): Error => {
  const e = new Error(message, { cause: new HttpRequestError({ url: URL_WITH_KEY, body: { method: "eth_sendRawTransaction" }, details: `502 from ${URL_WITH_KEY}` }) });
  return e;
};

let errors: MockInstance<typeof console.error>;
beforeEach(() => {
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errors.mockRestore());
// What a log file would hold: every argument formatted the way console.error formats it.
const logged = () => errors.mock.calls.map((args) => args.map((a) => (typeof a === "string" ? a : inspect(a, { showHidden: true, depth: 10 }))).join(" ")).join("\n");

describe("the manufacturer logs codes, never the RPC URL", () => {
  test("a failing markDone (the chain refusing the transaction) is logged by code", async () => {
    const s = await setup();
    const down = Object.create(s.board) as typeof s.board;
    down.markDone = async () => {
      throw leaky("rpc down");
    };
    const m = createManufacturer(s.cfg, { ...s.m.deps, board: down, sleep: async () => {}, claims: new MemoryClaims() });
    const q = await m.app.request("/print", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId }) });
    const required = decodeHeader<PaymentRequired>(q.headers.get(HEADERS.required)!);
    const paymentRef = await s.payFor(required);
    const res = await m.app.request("/print", { method: "POST", headers: { "content-type": "application/json", [HEADERS.signature]: encodeHeader({ paymentRef }) }, body: JSON.stringify({ jobId: s.jobId }) });
    expect(res.status).toBe(200);
    await m.settled();
    const out = logged();
    expect(out).toMatch(/print of job \d+ did not complete: MARK_DONE_FAILED/);
    expect(out).not.toContain("SECRETKEY");
    expect(out).not.toContain("rpc.example");
  });

  test("an unexpected error in a request handler (INTERNAL) does not print the URL either", async () => {
    const s = await setup();
    const broken = Object.create(s.board) as typeof s.board;
    broken.getJob = async () => {
      throw leaky(`fetch failed (${URL_WITH_KEY})`);
    };
    const m = createManufacturer(s.cfg, { ...s.m.deps, board: broken, claims: new MemoryClaims() });
    const res = await m.app.request("/print", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jobId: s.jobId }) });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ code: "INTERNAL" });
    expect(errors).toHaveBeenCalled(); // it is still logged: name and a URL-free stack, not nothing
    expect(logged()).not.toContain("SECRETKEY");
    expect(logged()).not.toContain("rpc.example");
  });

  test("resume() that cannot restart one job (its export throws the leaky error) logs a code and carries on", async () => {
    const s = await setup();
    s.m.deps.sleep = () => new Promise(() => {});
    await s.paid();
    const restarted = createManufacturer(s.cfg, {
      ...s.m.deps, sleep: async () => {}, claims: new MemoryClaims(),
      runPipeline: async () => {
        throw leaky(`export failed at ${URL_WITH_KEY}`);
      },
    });
    expect(await restarted.resume()).toBe(0);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining(`resume: job ${s.jobId} could not be resumed:`), expect.any(String));
    expect(logged()).not.toContain("SECRETKEY");
    expect(logged()).not.toContain("rpc.example");
  });
});

describe("errorLabel", () => {
  test("a code, or the name when there is none, then the cause's: never a message", () => {
    expect(errorLabel(Object.assign(new Error("secret message"), { code: "MARK_DONE_FAILED" }))).toBe("MARK_DONE_FAILED");
    expect(errorLabel(new TypeError("https://rpc.example/v2/SECRETKEY"))).toBe("TypeError");
    expect(errorLabel(Object.assign(new Error("x"), { code: "ENOSPC" }))).toBe("ENOSPC");
    expect(errorLabel(Object.assign(new Error("x"), { code: "RPC_ERROR", cause: { name: "HttpRequestError", message: "m" } }))).toBe("RPC_ERROR <- HttpRequestError");
    expect(errorLabel(leaky("boom"))).toBe("Error <- HttpRequestError");
    expect(errorLabel("https://rpc.example/v2/SECRETKEY")).toBe("string");
    expect(errorLabel(undefined)).toBe("undefined");
    expect(errorLabel(Object.assign(new Error("x"), { name: "bad name https://rpc.example/v2/SECRETKEY" }))).toBe("Error");
  });
  test("a cause chain that loops stops", () => {
    const a: { cause?: unknown } = {};
    a.cause = a;
    expect(errorLabel(a).split(" <- ").length).toBeLessThanOrEqual(6);
  });
});

describe("main.ts: `resume failed` after a chain read fails", () => {
  const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
  const KEY = ANVIL_KEYS[2]!;
  let anvil: Anvil;
  let stub: Server;
  let rpcUrl: string;
  let contract: string;
  beforeAll(async () => {
    anvil = await startAnvil();
    contract = (await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: privateKeyToAccount(ANVIL_KEYS[0]!), verifier: privateKeyToAccount(ANVIL_KEYS[3]!).address })).address;
    // An RPC that forwards to anvil, except that every eth_getLogs fails with an error body quoting the URL, the way a hosted
    // endpoint's gateway does. The path carries the "API key".
    stub = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const { method } = JSON.parse(body) as { method: string };
        if (method === "eth_getLogs") {
          res.statusCode = 502;
          res.end(`bad gateway for ${rpcUrl}`);
          return;
        }
        fetch(anvil.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body }).then(async (r) => res.end(await r.text()), () => ((res.statusCode = 502), res.end()));
      });
    });
    await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
    rpcUrl = `http://127.0.0.1:${(stub.address() as { port: number }).port}/v2/SECRETKEY`;
  }, 60_000);
  afterAll(async () => {
    await new Promise<void>((r) => (stub ? stub.close(() => r()) : r()));
    await anvil?.stop();
  });

  test("the failure is logged with its code and neither the RPC URL, its key nor the agent key appears", async () => {
    const free = await new Promise<number>((resolve) => { const s = createNetServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
    const env = { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot, PCBX_AGENT_KEY: KEY, PCBX_API_URL: "http://127.0.0.1:1", PCBX_CHAIN_RPC_URL: rpcUrl, PCBX_JOBBOARD_ADDRESS: contract } as Record<string, string>;
    const child: ChildProcess = spawn(process.execPath, [main, "--name", "mill.fabswarm.eth", "--simulate", "--port", String(free)], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout!.on("data", (d: Buffer) => (out += d));
    child.stderr!.on("data", (d: Buffer) => (out += d));
    try {
      for (let i = 0; i < 300 && !/listening/.test(out) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
      expect(out).toMatch(/listening/);
      expect(out).toMatch(/resume failed: RPC_ERROR/);
      expect(out).not.toContain("SECRETKEY");
      expect(out).not.toContain(KEY.slice(2));
    } finally {
      await new Promise<void>((r) => { if (child.exitCode !== null) return r(); child.once("exit", () => r()); child.kill("SIGTERM"); });
    }
  }, 30_000);
});
