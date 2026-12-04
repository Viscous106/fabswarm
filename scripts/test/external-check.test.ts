// External-chain mode (`PCBX_CHAIN_EXTERNAL=1 make demo-chain`): the readiness checks as pure functions, then against a real anvil that
// stands in for the remote chain (this test starts it itself, deploys the contract itself and funds the actors itself: the checks
// under test never deploy and never fund).
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HEDERA_UNITS, LOCAL_DEV_CHAIN_IDS, NATIVE_UNITS, SCALED_UNITS } from "@fabswarm/adapter-evm";
import { ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "@fabswarm/adapter-evm/testing";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { FUNDING } from "../src/chain-setup.ts";
import { checkExternal, contractProblems, ExternalConfigError, fundingRows, mainnetProblem, minimumBalance, parseExternalEnv, recommendedBalance, renderFunding, rpcFailure, startBlockProblem } from "../src/external-check.ts";
import { generateEnv, parseActors, parseEnv } from "../src/keys.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const ADDR = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const goodEnv = { PCBX_CHAIN_RPC_URL: "https://testnet.hashio.io/api", PCBX_JOBBOARD_ADDRESS: ADDR, PCBX_CHAIN_START_BLOCK: "123", PCBX_CHAIN_UNITS: "hedera" };
const envText = generateEnv();
const actors = () => parseActors(parseEnv(envText), "fabswarm.eth");
const problems = (env: Record<string, string | undefined>): string[] => {
  try {
    parseExternalEnv(env);
  } catch (e) {
    expect(e).toBeInstanceOf(ExternalConfigError);
    return (e as ExternalConfigError).problems;
  }
  return [];
};

describe("parseExternalEnv", () => {
  test("a complete Hedera configuration parses: units by name, block as a bigint, the address lower-cased", () => {
    const c = parseExternalEnv(goodEnv);
    expect(c.rpcUrl).toBe("https://testnet.hashio.io/api");
    expect(c.contract).toBe(ADDR.toLowerCase());
    expect(c.startBlock).toBe(123n);
    expect(c.unitsName).toBe("hedera");
    expect(c.units).toEqual(HEDERA_UNITS);
    expect(c.chainId).toBeUndefined();
    expect(parseExternalEnv({ ...goodEnv, PCBX_CHAIN_UNITS: "native", PCBX_CHAIN_ID: "296" })).toMatchObject({ units: NATIVE_UNITS, chainId: 296 });
  });

  test("every missing or malformed variable is named, all at once, and the RPC URL is never echoed", () => {
    const p = problems({ PCBX_CHAIN_RPC_URL: "ftp://secret-key@host/path", PCBX_JOBBOARD_ADDRESS: "0x123", PCBX_CHAIN_START_BLOCK: "-1", PCBX_CHAIN_UNITS: "tinybars", PCBX_CHAIN_ID: "abc" });
    expect(p.join("\n")).toMatch(/PCBX_CHAIN_RPC_URL/);
    expect(p.join("\n")).toMatch(/PCBX_JOBBOARD_ADDRESS/);
    expect(p.join("\n")).toMatch(/PCBX_CHAIN_START_BLOCK/);
    expect(p.join("\n")).toMatch(/PCBX_CHAIN_UNITS .*native, hedera, scaled|PCBX_CHAIN_UNITS.*tinybars/);
    expect(p.join("\n")).toMatch(/PCBX_CHAIN_ID/);
    expect(p.join("\n")).not.toContain("secret-key");
    const missing = problems({});
    expect(missing.length).toBe(3); // the RPC URL, the contract and the units; the start block depends on the chain
    expect(missing.join("\n")).toMatch(/PCBX_CHAIN_RPC_URL/);
    expect(missing.join("\n")).toMatch(/PCBX_JOBBOARD_ADDRESS/);
    expect(missing.join("\n")).toMatch(/PCBX_CHAIN_UNITS/);
  });

  test("the start block is optional here (anvil needs none) and checked against the chain id later", () => {
    const { PCBX_CHAIN_START_BLOCK: _omit, ...noBlock } = goodEnv;
    expect(parseExternalEnv(noBlock).startBlock).toBeUndefined();
    expect(problems({ ...goodEnv, PCBX_CHAIN_START_BLOCK: "1.5" }).join()).toMatch(/PCBX_CHAIN_START_BLOCK/);
    expect(problems({ ...goodEnv, PCBX_CHAIN_START_BLOCK: "" }).join()).toMatch(/PCBX_CHAIN_START_BLOCK/);
  });
});

describe("PCBX_MIN_BALANCE", () => {
  test("optional, a non-negative integer in port units (tinybars on Hedera)", () => {
    expect(parseExternalEnv(goodEnv).minBalanceUnits).toBeUndefined();
    expect(parseExternalEnv({ ...goodEnv, PCBX_MIN_BALANCE: "50000000" }).minBalanceUnits).toBe(50_000_000);
    expect(parseExternalEnv({ ...goodEnv, PCBX_MIN_BALANCE: "0" }).minBalanceUnits).toBe(0);
    for (const bad of ["-1", "0.5", "1e8", "x", ""]) expect(problems({ ...goodEnv, PCBX_MIN_BALANCE: bad }).join(), bad).toMatch(/PCBX_MIN_BALANCE/);
  });

  test("the defaults: gas for a few transactions in the chain's units, the verifier needing more than a designer", () => {
    const m = (id: Parameters<typeof minimumBalance>[0], u = HEDERA_UNITS, o?: number) => minimumBalance(id, u, o);
    expect(m("verifier")).toBeGreaterThan(m("d1"));
    expect(m("d1")).toBe(m("d3"));
    expect(m("client")).toBeGreaterThan(m("verifier")); // the client also pays the bounty
    expect(m("sim")).toBeGreaterThan(0n);
    for (const id of ["client", "d1", "verifier", "mill", "sim"] as const) expect(m(id), id).toBeLessThan(recommendedBalance(id, HEDERA_UNITS));
    expect(m("mill")).toBe(BigInt(20_000_000) * HEDERA_UNITS.rpcPerUnit); // in weibars on Hedera: tinybars x 10^10
    expect(m("mill", HEDERA_UNITS, 7)).toBe(70_000_000_000n); // the override applies to everybody
    expect(m("client", NATIVE_UNITS)).toBeGreaterThan(10n ** 14n); // native: a gas allowance on top of the port units
  });

  test("an explicit PCBX_MIN_BALANCE replaces the defaults entirely, the native gas allowance included: 0 means any non-empty balance", () => {
    for (const u of [HEDERA_UNITS, SCALED_UNITS, NATIVE_UNITS]) {
      expect(minimumBalance("client", u, 0), String(u.rpcPerUnit)).toBe(0n);
      expect(minimumBalance("client", u, 7)).toBe(7n * u.rpcPerUnit); // exactly the number, in port units (one wei each on native units)
    }
    const a = actors();
    const dust = Object.fromEntries(a.map((x) => [x.id, 1n]));
    for (const u of [HEDERA_UNITS, NATIVE_UNITS]) {
      expect(fundingRows(a, dust, u, 0).every((r) => r.status === "low"), String(u.rpcPerUnit)).toBe(true); // nothing fails but empty
      expect(fundingRows(a, dust, u).every((r) => r.status === "short")).toBe(true); // the defaults refuse dust
      expect(fundingRows(a, { ...dust, mill: 0n }, u, 0).find((r) => r.id === "mill")!.status).toBe("empty");
    }
  });
});

describe("startBlockProblem", () => {
  test("required on every chain but 31337; the deployment block, never genesis", () => {
    expect(startBlockProblem(296, undefined)).toMatch(/PCBX_CHAIN_START_BLOCK is required on chain 296/);
    expect(startBlockProblem(31337, undefined)).toBeUndefined();
    expect(startBlockProblem(296, 123n)).toBeUndefined();
    expect(startBlockProblem(296, 0n)).toMatch(/genesis|deployment block/);
  });

  test("the local dev chain ids come from the adapter, not a second copy of 31337", () => {
    for (const id of LOCAL_DEV_CHAIN_IDS) expect(startBlockProblem(id, undefined)).toBeUndefined();
    expect(startBlockProblem(Math.max(...LOCAL_DEV_CHAIN_IDS) + 1, undefined)).toMatch(/is required/);
  });
});

describe("mainnetProblem", () => {
  test("Hedera mainnet (295) is refused unless PCBX_ALLOW_MAINNET is exactly 1, and the message says how", () => {
    for (const env of [{}, { PCBX_ALLOW_MAINNET: "" }, { PCBX_ALLOW_MAINNET: "0" }, { PCBX_ALLOW_MAINNET: "true" }]) {
      expect(mainnetProblem(295, env), JSON.stringify(env)).toMatch(/chain 295.*mainnet.*real HBAR.*PCBX_ALLOW_MAINNET=1/i);
    }
    expect(mainnetProblem(295, { PCBX_ALLOW_MAINNET: "1" })).toBeUndefined();
  });
  test("testnet, previewnet, the local node and anvil are not mainnet", () => {
    for (const id of [296, 297, 298, 31337, 11155111]) expect(mainnetProblem(id, {})).toBeUndefined();
  });
});

describe("contractProblems", () => {
  const v = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc";
  test("no code at the address, an unreadable verifier(), a different verifier, and the good case", () => {
    expect(contractProblems({ contract: ADDR, code: "0x", verifierOnChain: undefined, verifierActor: v })).toEqual([expect.stringMatching(/no contract code at 0x7099.*PCBX_JOBBOARD_ADDRESS/i)]);
    expect(contractProblems({ contract: ADDR, code: undefined, verifierOnChain: undefined, verifierActor: v })[0]).toMatch(/no contract code/i);
    expect(contractProblems({ contract: ADDR, code: "0x6080", verifierOnChain: undefined, verifierActor: v })[0]).toMatch(/verifier\(\)/);
    const wrong = contractProblems({ contract: ADDR, code: "0x6080", verifierOnChain: ADDR, verifierActor: v });
    expect(wrong).toHaveLength(1);
    expect(wrong[0]).toMatch(new RegExp(`${ADDR.toLowerCase()}`));
    expect(wrong[0]).toMatch(new RegExp(v));
    expect(wrong[0]).toMatch(/redeploy|deploy/i);
    expect(contractProblems({ contract: ADDR, code: "0x6080", verifierOnChain: v.toUpperCase().replace("0X", "0x"), verifierActor: v })).toEqual([]);
  });
});

describe("fundingRows / renderFunding", () => {
  test("empty, low and ok by balance; the table names the address and never a key", () => {
    const a = actors();
    const want = (id: (typeof a)[number]["id"]) => BigInt(FUNDING[id]) * HEDERA_UNITS.rpcPerUnit;
    const balances = Object.fromEntries(a.map((x) => [x.id, want(x.id)]));
    balances.client = 0n;
    balances.d1 = want("d1") - 1n;
    const rows = fundingRows(a, balances, HEDERA_UNITS);
    expect(rows.find((r) => r.id === "client")!.status).toBe("empty");
    expect(rows.find((r) => r.id === "d1")!.status).toBe("low");
    expect(rows.find((r) => r.id === "mill")!.status).toBe("ok");
    const text = renderFunding(rows, HEDERA_UNITS);
    const line = text.split("\n").find((l) => l.startsWith("client"))!;
    expect(line).toContain(a.find((x) => x.id === "client")!.address);
    expect(line).toMatch(/EMPTY/);
    expect(line).toMatch(/HBAR/);
    for (const x of a) expect(text).not.toContain(x.key.slice(2));
  });

  test("below the minimum is `short` (fails); between the minimum and the recommended amount is `low` (warns)", () => {
    const a = actors();
    const bal = Object.fromEntries(a.map((x) => [x.id, recommendedBalance(x.id, HEDERA_UNITS)]));
    bal.verifier = minimumBalance("verifier", HEDERA_UNITS) - 1n;
    bal.d1 = minimumBalance("d1", HEDERA_UNITS); // exactly the minimum passes
    bal.mill = 1n; // dust
    const rows = fundingRows(a, bal, HEDERA_UNITS);
    const st = (id: string) => rows.find((r) => r.id === id)!.status;
    expect(st("verifier")).toBe("short");
    expect(st("mill")).toBe("short");
    expect(st("d1")).toBe("low");
    expect(st("d2")).toBe("ok");
    expect(fundingRows(a, { ...bal, mill: 0n }, HEDERA_UNITS).find((r) => r.id === "mill")!.status).toBe("empty");
    expect(fundingRows(a, { ...bal, mill: 1n }, HEDERA_UNITS, 0).find((r) => r.id === "mill")!.status).toBe("low"); // a zero minimum: only exactly empty fails
    const line = renderFunding(rows, HEDERA_UNITS).split("\n").find((l) => l.startsWith("verifier"))!;
    expect(line).toMatch(/SHORT/);
  });

  test("a native chain shows ETH and wants gas money on top of the port-unit funding", () => {
    const a = actors();
    const rows = fundingRows(a, Object.fromEntries(a.map((x) => [x.id, 1n])), NATIVE_UNITS);
    expect(rows.every((r) => r.want > BigInt(FUNDING[r.id]))).toBe(true);
    expect(renderFunding(rows, NATIVE_UNITS)).toMatch(/ETH/);
  });
});

describe("checkExternal on a chain that answers (anvil standing in for the remote chain)", () => {
  let anvil: Anvil;
  let contract: `0x${string}`;
  let startBlock: bigint;
  beforeAll(async () => {
    anvil = await startAnvil();
    const verifier = actors().find((x) => x.id === "verifier")!.address;
    const d = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: privateKeyToAccount(ANVIL_KEYS[0]!), verifier });
    contract = d.address;
    startBlock = d.blockNumber;
  }, 60_000);
  afterAll(async () => anvil?.stop());

  const fund = async (a: ReturnType<typeof actors>, units = SCALED_UNITS) => {
    const c = testClients(anvil.rpcUrl);
    for (const x of a) await c.test.setBalance({ address: x.address, value: BigInt(FUNDING[x.id]) * units.rpcPerUnit });
  };
  const cfg = (over: Record<string, string> = {}) =>
    parseExternalEnv({ PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: contract, PCBX_CHAIN_UNITS: "scaled", PCBX_CHAIN_START_BLOCK: String(startBlock), ...over });

  test("a deployed contract with the right verifier and funded actors is ready; nothing is deployed or funded by the check", async () => {
    await fund(actors());
    const c = testClients(anvil.rpcUrl);
    const before = await c.public.getBlockNumber();
    const r = await checkExternal({ cfg: cfg(), actors: actors() });
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.chainId).toBe(31337);
    expect(r.rows!.every((x) => x.status === "ok")).toBe(true);
    expect(await c.public.getBlockNumber()).toBe(before); // read-only: no block was mined by it
  }, 60_000);

  test("the start block is not needed on 31337", async () => {
    await fund(actors());
    const { PCBX_CHAIN_START_BLOCK: _omit, ...rest } = { PCBX_CHAIN_RPC_URL: anvil.rpcUrl, PCBX_JOBBOARD_ADDRESS: contract, PCBX_CHAIN_UNITS: "scaled", PCBX_CHAIN_START_BLOCK: "" };
    expect((await checkExternal({ cfg: parseExternalEnv(rest), actors: actors() })).ok).toBe(true);
  }, 60_000);

  test("an empty actor fails with a table naming who and where, listing the others as fine", async () => {
    const a = actors();
    await fund(a);
    const mill = a.find((x) => x.id === "mill")!;
    await testClients(anvil.rpcUrl).test.setBalance({ address: mill.address, value: 0n });
    const r = await checkExternal({ cfg: cfg(), actors: a });
    expect(r.ok).toBe(false);
    expect(r.rows!.filter((x) => x.status === "empty").map((x) => x.id)).toEqual(["mill"]);
    expect(r.problems.join("\n")).toContain(mill.address);
    expect(r.problems.join("\n")).toMatch(/mill/);
    expect(r.table).toContain(mill.address);
    for (const x of a) expect(r.table! + r.problems.join("\n")).not.toContain(x.key.slice(2));
  }, 60_000);

  test("a low actor (above the minimum, below the recommendation) only warns", async () => {
    const a = actors();
    await fund(a);
    await testClients(anvil.rpcUrl).test.setBalance({ address: a.find((x) => x.id === "d2")!.address, value: minimumBalance("d2", SCALED_UNITS) });
    const r = await checkExternal({ cfg: cfg(), actors: a });
    expect(r.ok).toBe(true);
    expect(r.rows!.find((x) => x.id === "d2")!.status).toBe("low");
  }, 60_000);

  test("a dust balance fails: the cycle would stop partway. PCBX_MIN_BALANCE moves the bar", async () => {
    const a = actors();
    await fund(a);
    const v = a.find((x) => x.id === "verifier")!;
    await testClients(anvil.rpcUrl).test.setBalance({ address: v.address, value: 1n });
    const r = await checkExternal({ cfg: cfg(), actors: a });
    expect(r.ok).toBe(false);
    expect(r.rows!.find((x) => x.id === "verifier")!.status).toBe("short");
    expect(r.problems.join("\n")).toContain(v.address);
    expect(r.problems.join("\n")).toMatch(/verifier .*at least/);
    expect(r.table).toMatch(/SHORT/);
    expect((await checkExternal({ cfg: cfg({ PCBX_MIN_BALANCE: "0" }), actors: a })).ok).toBe(true); // an explicit zero accepts dust
    // a high bar fails everybody that is below it
    const high = await checkExternal({ cfg: cfg({ PCBX_MIN_BALANCE: "100000000000" }), actors: a });
    expect(high.ok).toBe(false);
  }, 60_000);

  test("no code at the address", async () => {
    await fund(actors());
    const r = await checkExternal({ cfg: cfg({ PCBX_JOBBOARD_ADDRESS: ADDR }), actors: actors() });
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/no contract code/i);
  }, 60_000);

  test("a contract whose verifier is somebody else's", async () => {
    await fund(actors());
    const other = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: privateKeyToAccount(ANVIL_KEYS[0]!), verifier: privateKeyToAccount(ANVIL_KEYS[2]!).address });
    const r = await checkExternal({ cfg: cfg({ PCBX_JOBBOARD_ADDRESS: other.address }), actors: actors() });
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/verifier/i);
    expect(r.problems.join("\n")).toContain(privateKeyToAccount(ANVIL_KEYS[2]!).address.toLowerCase());
  }, 60_000);

  test("units that do not fit the chain: hedera on anvil is refused by the shared rule", async () => {
    await fund(actors());
    const r = await checkExternal({ cfg: cfg({ PCBX_CHAIN_UNITS: "hedera" }), actors: actors() });
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/PCBX_CHAIN_UNITS=hedera/);
  }, 60_000);

  test("PCBX_CHAIN_ID must match what the node says", async () => {
    const r = await checkExternal({ cfg: cfg({ PCBX_CHAIN_ID: "296" }), actors: actors() });
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/PCBX_CHAIN_ID=296.*31337/);
  }, 60_000);

  test("an unreachable node is one clear problem, with no URL in it", async () => {
    const r = await checkExternal({ cfg: parseExternalEnv({ ...goodEnv, PCBX_CHAIN_RPC_URL: "http://127.0.0.1:1/very-secret-path" }), actors: actors() });
    expect(r.ok).toBe(false);
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatch(/did not answer/);
    expect(r.problems[0]).not.toContain("very-secret-path");
  }, 60_000);
});

describe("checkExternal on a chain that is not anvil", () => {
  let server: Server | undefined;
  const serve = (chainIdHex: string) =>
    new Promise<string>((resolve) => {
      server = createServer((req, res) => {
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => {
          const j = JSON.parse(body) as { id: number; method: string };
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(j.method === "eth_chainId" ? { jsonrpc: "2.0", id: j.id, result: chainIdHex } : { jsonrpc: "2.0", id: j.id, error: { code: -32000, message: "this stub only knows eth_chainId" } }));
        });
      }).listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as { port: number }).port}`));
    });
  afterAll(() => server?.close());

  test("chain 296 without a start block, and `scaled` on it, are refused before the contract is read", async () => {
    const url = await serve("0x128");
    const { PCBX_CHAIN_START_BLOCK: _omit, ...rest } = goodEnv;
    const noBlock = await checkExternal({ cfg: parseExternalEnv({ ...rest, PCBX_CHAIN_RPC_URL: url }), actors: actors() });
    expect(noBlock.ok).toBe(false);
    expect(noBlock.problems.join("\n")).toMatch(/PCBX_CHAIN_START_BLOCK is required on chain 296/);
    const scaled = await checkExternal({ cfg: parseExternalEnv({ ...goodEnv, PCBX_CHAIN_RPC_URL: url, PCBX_CHAIN_UNITS: "scaled" }), actors: actors() });
    expect(scaled.ok).toBe(false);
    expect(scaled.problems.join("\n")).toMatch(/scaled/);
    expect(scaled.problems.join("\n")).toMatch(/hedera/); // the shared rule names the right units
  });

  test("a node that says it is Hedera mainnet (295) is refused before anything else is read, unless PCBX_ALLOW_MAINNET=1", async () => {
    const url = await serve("0x127");
    const cfg = parseExternalEnv({ ...goodEnv, PCBX_CHAIN_RPC_URL: url });
    const refused = await checkExternal({ cfg, actors: actors(), env: {} });
    expect(refused.ok).toBe(false);
    expect(refused.problems).toHaveLength(1);
    expect(refused.problems[0]).toMatch(/mainnet.*PCBX_ALLOW_MAINNET=1/i);
    expect(refused.problems[0]).not.toContain(url); // no URL in a message
    const allowed = await checkExternal({ cfg, actors: actors(), env: { PCBX_ALLOW_MAINNET: "1" } });
    expect(allowed.problems.join("\n")).not.toMatch(/mainnet/i); // it goes on to read the contract (this stub has none)
  });

  test("`scaled` is refused on any chain but anvil, even one that takes whatever units it is told", async () => {
    const url = await serve("0xaa36a7"); // Sepolia
    const r = await checkExternal({ cfg: parseExternalEnv({ ...goodEnv, PCBX_CHAIN_RPC_URL: url, PCBX_CHAIN_UNITS: "scaled" }), actors: actors() });
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/scaled.*demo|demo.*scaled/i);
  });
});

describe("checkExternal: units and RPC trouble on a stub node", () => {
  let server: Server | undefined;
  // answers eth_chainId with `chain`; every other method gets `other` (an HTTP status, or a JSON-RPC result)
  const serve = (chain: string, other: { status: number } | { result: string }) =>
    new Promise<string>((resolve) => {
      server?.close();
      server = createServer((req, res) => {
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => {
          const j = JSON.parse(body) as { id: number; method: string };
          res.setHeader("content-type", "application/json");
          if (j.method === "eth_chainId") return res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: chain }));
          if ("status" in other) {
            res.statusCode = other.status;
            return res.end(JSON.stringify({ error: "Too Many Requests" }));
          }
          res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: other.result }));
        });
      }).listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as { port: number }).port}`));
    });
  afterAll(() => server?.close());

  test("`hedera` units are refused on a chain that is not 295-298 (Sepolia here)", async () => {
    const url = await serve("0xaa36a7", { result: "0x" });
    const r = await checkExternal({ cfg: parseExternalEnv({ ...goodEnv, PCBX_CHAIN_RPC_URL: url, PCBX_CHAIN_UNITS: "hedera" }), actors: actors() });
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/PCBX_CHAIN_UNITS=hedera.*chain 11155111.*295-298|295-298.*11155111/);
  });

  test("a rate limit on eth_getCode is an RPC problem that says so, not `no contract code`", async () => {
    const url = await serve("0x128", { status: 429 });
    const r = await checkExternal({ cfg: parseExternalEnv({ ...goodEnv, PCBX_CHAIN_RPC_URL: url }), actors: actors() });
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/rate limit|timed out|did not answer/i);
    expect(r.problems[0]).toMatch(/eth_getCode|contract/i);
    expect(r.problems.join("\n")).not.toMatch(/no contract code/i);
    expect(r.problems.join("\n")).not.toMatch(/wrong address/i);
  }, 30_000);

  test("a node that answers with an empty result for the code really means `no contract code`", async () => {
    const url = await serve("0x128", { result: "0x" });
    const r = await checkExternal({ cfg: parseExternalEnv({ ...goodEnv, PCBX_CHAIN_RPC_URL: url }), actors: actors() });
    expect(r.problems.join("\n")).toMatch(/no contract code/i);
  }, 30_000);
});

describe("rpcFailure", () => {
  test("recognises transport trouble by what viem raised, and nothing else", async () => {
    const { BaseError, HttpRequestError, TimeoutError, ContractFunctionExecutionError } = await import("viem");
    const http429 = new HttpRequestError({ url: "https://x", status: 429, body: {} });
    expect(rpcFailure(http429)).toMatch(/rate limit/i);
    expect(rpcFailure(new TimeoutError({ body: {}, url: "https://x" }))).toMatch(/timed out/i);
    expect(rpcFailure(new Error("fetch failed"))).toMatch(/did not answer/i);
    expect(rpcFailure(new Error("execution reverted"))).toBeUndefined();
    expect(rpcFailure(new ContractFunctionExecutionError(new BaseError("returned no data"), { abi: [], functionName: "verifier" }))).toBeUndefined();
  });
});

describe("the command line and scripts/demo.sh", () => {
  const dir = mkdtempSync(join(tmpdir(), "fabswarm-external-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const bashTest = process.platform === "win32" ? test.skip : test; // demo.sh is a bash script
  const envFile = join(dir, "env");
  writeFileSync(envFile, envText, { mode: 0o600 });
  const base = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", PCBX_ENV_FILE: envFile };

  test("--config-only: a bad configuration exits 1 naming the variables, and prints no key", () => {
    const r = spawnSync("node", ["scripts/src/external-check.ts", "--config-only"], { cwd: ROOT, env: { ...base, PCBX_CHAIN_UNITS: "tinybars" }, encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/PCBX_CHAIN_RPC_URL/);
    expect(r.stderr).toMatch(/PCBX_CHAIN_UNITS/);
    for (const x of actors()) expect(r.stdout + r.stderr).not.toContain(x.key.slice(2));
  });

  test("--config-only: a good configuration exits 0 without touching the network", () => {
    const r = spawnSync("node", ["scripts/src/external-check.ts", "--config-only"], { cwd: ROOT, env: { ...base, ...goodEnv, PCBX_CHAIN_RPC_URL: "http://127.0.0.1:1" }, encoding: "utf8" });
    expect(r.status).toBe(0);
  });

  bashTest("demo.sh in external mode validates the configuration first: no anvil, no docker, no deploy", () => {
    const r = spawnSync("bash", ["scripts/demo.sh"], { cwd: ROOT, env: { ...base, PCBX_CHAIN_EXTERNAL: "1", PCBX_CHAIN_UNITS: "tinybars" }, encoding: "utf8", timeout: 30_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/PCBX_CHAIN_RPC_URL/);
    expect(r.stderr).toMatch(/PCBX_CHAIN_UNITS/);
    expect(r.stderr).not.toMatch(/pipeline image|anvil|forge/i);
    for (const x of actors()) expect(r.stdout + r.stderr).not.toContain(x.key.slice(2));
  });
});
