// Chain mode in the kit: network and asset are properties of the ctx (default local/HBAR), quotes and the verifier fee are
// checked against them, the status links are optional and chain-aware, doctor does not need the local ledger, and the
// budget status says it counts value only (not gas).
import { afterAll, describe, expect, test } from "vitest";
import { decodeHeader, encodeHeader, HEADERS, type Hex, type PaymentRequired } from "@fabswarm/core";
import { budgetStatus, doctor, getQuotes, payAndPrint, postJob, printStatus } from "../src/client.ts";
import { commitLayout, requestVerification, revealLayout } from "../src/designer.ts";
import { createCtx, type KitCtx, type KitLinks } from "../src/ctx.ts";
import { cleanup, DRAFT, DURATIONS, KEY_CLIENT, MILL, setup, tmpDir } from "./harness.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";

afterAll(cleanup);
const MILL_NAME = "mill.fabswarm.eth";
const CHAIN = "chain:31337";
const links: KitLinks = {
  job: (id) => `https://explorer.test/job/${id}`,
  file: (h) => `https://explorer.test/file/${h}`,
  tx: (r) => `https://explorer.test/tx/${r}`,
};

// The seller's 402 as a chain-mode seller would send it: same requirement, other network and asset.
function asChain(s: Awaited<ReturnType<typeof setup>>, path: string, network = CHAIN, asset = "ETH") {
  s.intercept = async (url, init, next) => {
    const res = await next(url, init);
    if (!url.endsWith(path) || res.status !== 402) return res;
    const required = decodeHeader<PaymentRequired>(res.headers.get(HEADERS.required)!);
    required.accepts[0]!.network = network;
    required.accepts[0]!.asset = asset;
    return new Response(res.body, { status: 402, headers: { "content-type": "application/json", [HEADERS.required]: encodeHeader(required) } });
  };
}
async function connectKit(ctx: KitCtx) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([createServer(ctx).connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
    const text = r.content.map((c) => c.text).join("\n");
    return { isError: r.isError === true, text, json: () => JSON.parse(text) as any };
  };
  return { call };
}
const withOver = (c: KitCtx, over: Partial<KitCtx>): KitCtx => ({ ...c, ...over });

describe("createCtx: network, asset, links and ports", () => {
  test("the defaults are local and HBAR with no links", () => {
    const c = createCtx({ apiUrl: "http://x", key: KEY_CLIENT, home: tmpDir() });
    expect(c.network).toBe("local");
    expect(c.asset).toBe("HBAR");
    expect(c.links).toBeUndefined();
  });

  test("network, asset and links can be given, and ports replace the HTTP ones", async () => {
    const calls: string[] = [];
    const ports = {
      board: { getJob: async (id: number) => (calls.push(`board ${id}`), {}) },
      files: {}, registry: { getText: async () => (calls.push("registry"), "x") }, payments: {},
    } as unknown as KitCtx["ports"];
    const c = createCtx({ apiUrl: "http://x", key: KEY_CLIENT, home: tmpDir(), network: CHAIN, asset: "ETH", links, ports });
    expect([c.network, c.asset, c.links]).toEqual([CHAIN, "ETH", links]);
    expect(c.ports).toBe(ports);
    await c.ports.registry.getText("a", "b");
    expect(calls).toEqual(["registry"]);
  });

  test("an explicit registry (PCBX_REGISTRY=ens) replaces the registry of supplied chain ports and leaves the rest alone", async () => {
    const calls: string[] = [];
    const ports = {
      board: { id: "chain-board" }, files: { id: "files" }, payments: { id: "chain-payments" },
      registry: { getText: async () => (calls.push("http registry"), "x") },
    } as unknown as KitCtx["ports"];
    const ens = { getText: async () => (calls.push("ens registry"), "y") } as unknown as KitCtx["ports"]["registry"];
    const c = createCtx({ apiUrl: "http://x", key: KEY_CLIENT, home: tmpDir(), network: CHAIN, asset: "ETH", ports, registry: ens });
    expect(c.ports.board).toBe(ports.board);
    expect(c.ports.payments).toBe(ports.payments);
    expect(c.ports.registry).toBe(ens);
    await c.ports.registry.getText("a", "b");
    expect(calls).toEqual(["ens registry"]);
  });
});

// A job the designer committed to and revealed, so the verifier will quote its fee.
async function revealed(s: Awaited<ReturnType<typeof setup>>) {
  const { jobId } = await postJob(s.client, DRAFT, 300_000_000, DURATIONS);
  await commitLayout(s.designer, jobId, s.writeTmp("a.kicad_pcb", "(kicad_pcb a)"));
  s.api.clock.t = 1090;
  await revealLayout(s.designer, jobId);
  return jobId;
}

describe("a quote on another network or asset", () => {
  test("a chain quote verifies when ctx.network and ctx.asset match it", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    asChain(s, ":8791/print");
    const [mill] = await getQuotes(withOver(s.client, { network: CHAIN, asset: "ETH" }), jobId);
    expect(mill!.verdict).toMatchObject({ ok: true, reasons: [] });
    expect(mill!.req).toMatchObject({ network: CHAIN, asset: "ETH" });
  });

  test("it is refused (ASSET) by a local ctx, and when only the network or only the asset differs", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    asChain(s, ":8791/print");
    for (const over of [{}, { network: CHAIN }, { asset: "ETH" }, { network: "chain:1", asset: "ETH" }]) {
      const [mill] = await getQuotes(withOver(s.client, over), jobId);
      expect(mill!.verdict?.ok, JSON.stringify(over)).toBe(false);
      expect(mill!.verdict?.reasons, JSON.stringify(over)).toContain("ASSET");
    }
  });

  test("a local quote is refused by a chain ctx", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const [mill] = await getQuotes(withOver(s.client, { network: CHAIN, asset: "ETH" }), jobId);
    expect(mill!.verdict?.reasons).toContain("ASSET");
  });

  test("payAndPrint pays nothing for a quote on another network or asset", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    asChain(s, ":8791/print");
    await expect(payAndPrint(s.client, jobId, MILL_NAME)).rejects.toThrow(/unverified quote.*ASSET/);
    await expect(payAndPrint(withOver(s.client, { network: CHAIN }), jobId, MILL_NAME)).rejects.toThrow(/unverified quote.*ASSET/);
    expect(s.transfers()).toBe(0);
    expect(s.paid(s.client, `print:${jobId}`)).toBeUndefined();
  });

  test("the verifier fee is checked against ctx.network and ctx.asset too", async () => {
    const s = await setup();
    const jobId = await revealed(s);
    asChain(s, ":8788/verify");
    await expect(requestVerification(s.designer, jobId)).rejects.toThrow(/unverified quote.*network\/asset chain:31337\/ETH is not local\/HBAR/);
    await expect(requestVerification(withOver(s.designer, { network: CHAIN }), jobId)).rejects.toThrow(/unverified quote.*is not chain:31337\/HBAR/);
    await expect(requestVerification(withOver(s.designer, { asset: "ETH" }), jobId)).rejects.toThrow(/unverified quote.*is not local\/ETH/);
    expect(s.transfers()).toBe(0);
  });

  test("a verifier fee on the ctx's chain network and asset passes the check", async () => {
    const s = await setup();
    const jobId = await revealed(s);
    asChain(s, ":8788/verify");
    // past the quote check the (local) ledger and seller are reached: the failure, if any, is not an unverified quote
    const err = await requestVerification(withOver(s.designer, { network: CHAIN, asset: "ETH" }), jobId).then(() => null, (e: Error) => e);
    // The local verifier does not accept a chain-labelled payment, so delivery is refused after the payment was made:
    // what matters here is that the quote check passed and the money moved (it would not if the check were removed).
    expect(s.transfers()).toBe(1);
    expect(String(err?.message)).toMatch(/^Paid \d+ tinybars/);
  });
});

describe("createCtx with ports needs an explicit network and asset", () => {
  const ports = { board: {}, files: {}, registry: {}, payments: {} } as unknown as KitCtx["ports"];
  const base = () => ({ apiUrl: "http://x", key: KEY_CLIENT, home: tmpDir(), ports });

  test("ports without network is refused, naming network", () => {
    expect(() => createCtx({ ...base(), asset: "ETH" })).toThrow(/network/);
  });
  test("ports without asset is refused, naming asset", () => {
    expect(() => createCtx({ ...base(), network: CHAIN })).toThrow(/asset/);
  });
  test("ports without either is refused, naming both", () => {
    expect(() => createCtx(base())).toThrow(/network.*asset|asset.*network/);
  });
  test("ports with both is accepted (and empty strings are not explicit)", () => {
    expect(createCtx({ ...base(), network: CHAIN, asset: "ETH" }).network).toBe(CHAIN);
    expect(() => createCtx({ ...base(), network: "", asset: "ETH" })).toThrow(/network/);
  });
  test("without ports the defaults still apply", () => {
    expect(() => createCtx({ apiUrl: "http://x", key: KEY_CLIENT, home: tmpDir() })).not.toThrow();
  });
});

describe("links", () => {
  test("with no links the local API is used and no transaction link is added", async () => {
    const s = await setup();
    const { jobId } = await s.finalizedJob();
    const r = await payAndPrint(s.client, jobId, MILL_NAME);
    expect(r.printStatusLink).toBe(`http://api.test/jobs/${jobId}`);
    expect(r).not.toHaveProperty("paymentLink");
    const posted = await postJob(s.client, DRAFT, 300_000_000, DURATIONS);
    expect(posted).not.toHaveProperty("txLink");
  });

  test("with links the status and transaction links are the chain-aware ones", async () => {
    const s = await setup();
    const c = withOver(s.client, { links });
    const posted = await postJob(c, DRAFT, 300_000_000, DURATIONS);
    expect(posted.txLink).toBe(`https://explorer.test/tx/${posted.txRef}`);
    const { jobId } = await s.finalizedJob();
    const r = await payAndPrint(c, jobId, MILL_NAME);
    expect(r.printStatusLink).toBe(`https://explorer.test/job/${jobId}`);
    expect(r.paymentLink).toBe(`https://explorer.test/tx/${r.paymentRef}`);
  });

  test("print_status: the photo link comes from links, and is null while there is no photo", async () => {
    const s = await setup();
    const c = withOver(s.client, { links });
    const { jobId } = await s.finalizedJob();
    await payAndPrint(c, jobId, MILL_NAME);
    expect(await printStatus(c, jobId)).toMatchObject({ photoLink: null });
    const photoHash = await s.files.put(new TextEncoder().encode("photo"));
    await s.board.markDone({ jobId, manufacturer: MILL, photoHash });
    expect(await printStatus(c, jobId)).toMatchObject({ photoHash, photoLink: `https://explorer.test/file/${photoHash}` });
    expect(await printStatus(s.client, jobId)).toMatchObject({ photoLink: `http://api.test/files/${photoHash}` });
  });

  test("commit and reveal carry a transaction link when links are set, and not otherwise", async () => {
    const s = await setup();
    const posted = await postJob(s.client, DRAFT, 300_000_000, DURATIONS);
    const layout = s.writeTmp("a.kicad_pcb", "(kicad_pcb a)");
    const d = withOver(s.designer, { links });
    const plain = await commitLayout(s.designer, posted.jobId, layout);
    expect(plain).not.toHaveProperty("txLink");
    const posted2 = await postJob(s.client, DRAFT, 300_000_000, DURATIONS);
    const c = await commitLayout(d, posted2.jobId, layout);
    expect(c.txLink).toBe(`https://explorer.test/tx/${c.txRef}`);
    s.api.clock.t = posted2.commitDl + 1;
    const rv = await revealLayout(d, posted2.jobId);
    expect(rv.txLink).toBe(`https://explorer.test/tx/${rv.txRef}`);
  });
});

describe("doctor without the local ledger", () => {
  const fundsOf = async (c: KitCtx) => (await doctor(c)).checks.find((x) => x.name === "funds")!;

  test("a chain ctx reports funds as not checked, and does not call the ledger", async () => {
    const s = await setup();
    const seen: string[] = [];
    s.intercept = async (url, init, next) => (seen.push(url), next(url, init));
    const poor = withOver(s.ctx(`0x${"33".repeat(32)}` as Hex), { network: CHAIN, asset: "ETH" }); // unfunded on the local ledger
    const funds = await fundsOf(poor);
    expect(funds).toMatchObject({ ok: true, detail: "funds: not checked (chain mode)" });
    expect(seen.some((u) => u.includes("/ledger/"))).toBe(false);
  });

  test("a local ctx pointed at an API in chain mode FAILS the funds check and says how to fix it", async () => {
    const s = await setup();
    s.intercept = async (url, init, next) => (url.endsWith("/ledger/balances") ? new Response(JSON.stringify({ code: "CHAIN_MODE" }), { status: 409 }) : next(url, init));
    const funds = await fundsOf(s.client);
    expect(funds.ok).toBe(false);
    expect(funds.detail).toMatch(/chain mode/i);
    expect(funds.fix).toMatch(/network\/asset\/ports|chainPortsFromEnv/);
  });

  test("a local ctx whose API has no ledger endpoint (404) FAILS as a missing ledger", async () => {
    const s = await setup();
    s.intercept = async (url, init, next) => (url.endsWith("/ledger/balances") ? new Response(JSON.stringify({ code: "NOT_FOUND" }), { status: 404 }) : next(url, init));
    const funds = await fundsOf(s.client);
    expect(funds.ok).toBe(false);
    expect(funds.detail).toMatch(/no ledger|404/i);
    expect(funds.fix).toBeTruthy();
  });

  test("a chain ctx is not checked even when the API answers 409 CHAIN_MODE", async () => {
    const s = await setup();
    s.intercept = async (url, init, next) => (url.endsWith("/ledger/balances") ? new Response(JSON.stringify({ code: "CHAIN_MODE" }), { status: 409 }) : next(url, init));
    expect(await fundsOf(withOver(s.client, { network: CHAIN, asset: "ETH" }))).toMatchObject({ ok: true, detail: "funds: not checked (chain mode)" });
  });

  test("a local ctx still fails an unfunded account, and a ledger that is down", async () => {
    const s = await setup();
    const poor = s.ctx(`0x${"33".repeat(32)}` as Hex);
    expect(await fundsOf(poor)).toMatchObject({ ok: false });
    s.intercept = async (url, init, next) => (url.endsWith("/ledger/balances") ? new Response("{}", { status: 500 }) : next(url, init));
    expect(await fundsOf(s.client)).toMatchObject({ ok: false, detail: expect.stringContaining("500") });
  });
});

describe("the gas caveat", () => {
  test("budget_status says the budget counts value only, not gas, and the policy still reads as before", async () => {
    const s = await setup();
    const b = budgetStatus(s.client);
    expect(b.note).toMatch(/value only.*not gas/i);
    expect(b.policy.maxPerBoard).toBe(200_000_000);
    const { call } = await connectKit(s.client);
    expect((await call("budget_status")).json().note).toMatch(/not gas/i);
  });
});
