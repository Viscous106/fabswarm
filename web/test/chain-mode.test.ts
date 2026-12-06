// The website in chain mode: the API's derived Payment events (services/api/src/chain/derive.ts) must read right, the
// contract address must read as the escrow it is, and nothing may pretend the (empty) local ledger holds the balances.
import { describe, expect, it } from "vitest";
import type { BoardEvent } from "@fabswarm/core";
import { createApi } from "../lib/api.ts";
import { checkService } from "../lib/control/health.ts";
import { createControlLoaders } from "../lib/control/loaders.ts";
import { buildFlow } from "../lib/flow.ts";
import { createLoaders } from "../lib/loaders.ts";
import { classifyPayment } from "../lib/money.ts";
import { shortTx } from "../lib/format.ts";
import { modeText } from "../lib/mode.ts";
import { buildNameBook, describeAddress } from "../lib/names.ts";
import { buildTimeline } from "../lib/timeline.ts";
import { CLIENT, D3, MILL, VERIFIER } from "./fixtures/addresses.ts";
import { fakeApi, fakeData } from "./fixtures/fakeApi.ts";
import { FULL_JOB, T0 } from "./fixtures/jobs.ts";
import { NAME_RECORDS } from "./fixtures/registry.ts";

const CONTRACT = "0x5fbdb2315678afecb367f032d93f642f64180aa3";
const CHAIN = { mode: "chain" as const, chainId: 31337, contract: CONTRACT, ok: true, lagging: null, indexedBlock: 12, head: 12 };
const book = buildNameBook(NAME_RECORDS, { escrowAddresses: [CONTRACT] });
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;

let seq = 0;
const pay = (jobId: number, dt: number, txId: string, from: string, to: string, amount: number, reason: string, memo: Record<string, unknown> | null = null): BoardEvent => ({
  seq: ++seq, type: "Payment", jobId, ts: T0 + dt, data: { txId, txRef: txId, from, to, amount, reason, memo },
});
// What derive.ts writes for a job whose winner could not be paid at once, and who then withdrew.
const EVENTS: BoardEvent[] = [
  pay(1, 0, tx(1), CLIENT, CONTRACT, 500_000_000, "bounty"),
  pay(1, 14, tx(2), D3, VERIFIER, 10_000_000, "402-payment", { jobId: 1, quoteHash: "0x" + "ab".repeat(32) }),
  pay(1, 31, tx(3), CONTRACT, CONTRACT, 500_000_000, "payout-deferred", { jobId: 1, owedTo: D3 }),
  pay(1, 50, tx(4), CLIENT, MILL, 40_000_000, "402-payment", { jobId: 1, quoteHash: "0x" + "cd".repeat(32) }),
  pay(0, 90, tx(5), CONTRACT, D3, 500_000_000, "withdrawal"),
];

describe("classifyPayment: the chain's two extra reasons", () => {
  it("payout-deferred is its own kind, not 'other' and not a payment for services", () => {
    expect(classifyPayment({ reason: "payout-deferred", from: CONTRACT, to: CONTRACT }, book)).toMatchObject({ kind: "deferred", title: expect.stringMatching(/deferred/i) });
  });
  it("withdrawal is its own kind", () => {
    expect(classifyPayment({ reason: "withdrawal", from: CONTRACT, to: D3 }, book)).toMatchObject({ kind: "withdrawal", title: expect.stringMatching(/withdr/i) });
  });
});

describe("the contract address is the escrow", () => {
  it("is described as escrow, whatever the casing, and is listed (no 'unlisted' tag)", () => {
    expect(describeAddress(book, CONTRACT)).toMatchObject({ kind: "escrow", listed: true, name: null });
    expect(describeAddress(book, CONTRACT.toUpperCase().replace("0X", "0x"))).toMatchObject({ kind: "escrow" });
    expect(describeAddress(book, CONTRACT).label).toMatch(/escrow/);
  });
  it("without the contract address it stays an unlisted raw address (a stranger is never named escrow)", () => {
    expect(describeAddress(buildNameBook(NAME_RECORDS), CONTRACT)).toMatchObject({ kind: "address", listed: false });
  });
});

describe("buildFlow on chain events", () => {
  const flow = buildFlow(EVENTS, book);
  it("shows the bounty as client to escrow, and labels the deferred payout and the withdrawal", () => {
    const g1 = flow.find((g) => g.jobId === 1)!;
    expect(g1.rows.map((r) => r.title)).toEqual([expect.stringMatching(/Bounty escrowed/), "Verification fee", expect.stringMatching(/deferred/i), "Print payment"]);
    expect(g1.rows[0]!.to).toMatchObject({ kind: "escrow" });
    const w = flow.find((g) => g.jobId === 0)!.rows[0]!;
    expect(w.title).toMatch(/withdr/i);
    expect(w.from).toMatchObject({ kind: "escrow" });
    expect(w.to?.name).toBe("d3.fabswarm.eth");
  });
  it("counts only the fee and the print as paid for services (the deferred payout is not)", () => {
    expect(flow.find((g) => g.jobId === 1)!.paidOut).toBe(50_000_000);
  });
  it("marks the job-0 group as not tied to a job (a withdrawal is not funding)", () => {
    expect(flow.find((g) => g.jobId === 0)!.rows.every((r) => r.mark !== "+")).toBe(true);
  });
});

describe("the timeline shows the chain transaction hash of every payment", () => {
  it("carries the full 0x hash as the proof of each payment step", () => {
    const steps = buildTimeline(FULL_JOB, EVENTS, { names: book });
    const proofs = steps.filter((s) => s.kind === "payment").map((s) => s.proof?.value);
    expect(proofs).toEqual([tx(1), tx(2), tx(3), tx(4)]);
  });
});

describe("api.chain(): what /health says about the mode", () => {
  const apiFor = (status: number, body: unknown) => createApi({ apiUrl: "http://api.test" }, (async () => Response.json(body, { status })) as typeof fetch);
  it("is null for a phase-1 API", async () => {
    expect(await apiFor(200, { ok: true }).chain()).toBeNull();
  });
  it("gives the contract and chain of a chain-mode API, also while it is catching up (503)", async () => {
    expect(await apiFor(200, { ok: true, mode: "chain", chainId: 31337, contract: CONTRACT, indexedBlock: 12, head: 12 }).chain()).toMatchObject({ chainId: 31337, contract: CONTRACT, ok: true, lagging: null });
    expect(await apiFor(503, { ok: false, lagging: "indexer is 300 blocks behind", mode: "chain", chainId: 31337, contract: CONTRACT, indexedBlock: 1, head: 301 }).chain()).toMatchObject({ ok: false, lagging: "indexer is 300 blocks behind" });
  });
  it("is null for an answer that is not JSON", async () => {
    const api = createApi({ apiUrl: "http://api.test" }, (async () => new Response("<html>", { status: 502 })) as typeof fetch);
    expect(await api.chain()).toBeNull();
  });
});

describe("the loaders in chain mode", () => {
  const chainApi = (calls: string[]) => ({ ...fakeApi(fakeData(), calls), chain: async () => CHAIN });
  it("loadFlow names the contract escrow, reports the mode, and never reads the empty local ledger for balances", async () => {
    const calls: string[] = [];
    const page = await createLoaders(chainApi(calls), { publicApiUrl: "http://x", rootName: "fabswarm.eth" }).loadFlow();
    expect(page.chain).toMatchObject({ contract: CONTRACT });
    expect(page.balances).toEqual([]);
    expect(calls).not.toContain("balances");
  });
  it("phase 1: chain is null and the ledger balances are still shown", async () => {
    const page = await createLoaders(fakeApi(), { publicApiUrl: "http://x", rootName: "fabswarm.eth" }).loadFlow();
    expect(page.chain).toBeNull();
    expect(page.balances.length).toBeGreaterThan(0);
  });
});

describe("the control panel's overview in chain mode", () => {
  it("reports the chain, shows no ledger balance for the client, and does not read the local ledger", async () => {
    const calls: string[] = [];
    const api = { ...fakeApi(fakeData(), calls), chain: async () => CHAIN };
    const o = await createControlLoaders(api, { rootName: "fabswarm.eth", apiUrl: "http://api.test" }, async () => new Response("{}")).loadOverview({ nowSec: T0, clientAddress: CLIENT });
    expect(o.chain).toMatchObject({ chainId: 31337 });
    expect(o.clientBalance).toBeNull();
    expect(calls).not.toContain("balances");
  });

  it("with a chain reader, shows the client's balance read from the chain (as /flow does), never from the ledger", async () => {
    const calls: string[] = [];
    const asked: string[][] = [];
    const api = { ...fakeApi(fakeData(), calls), chain: async () => CHAIN };
    const chainBalances = async (addresses: string[]) => (asked.push(addresses), { block: 9, balances: [{ address: addresses[0]!, balance: 4_329_459_597, exact: true }] });
    const o = await createControlLoaders(api, { rootName: "fabswarm.eth", apiUrl: "http://api.test", chainBalances }, async () => new Response("{}")).loadOverview({ nowSec: T0, clientAddress: CLIENT });
    expect(o.clientBalance).toBe(4_329_459_597);
    expect(asked).toEqual([[CLIENT.toLowerCase()]]);
    expect(calls).not.toContain("balances");
  });

  it("a chain reader that fails leaves the balance unknown with its reason, and the overview still loads", async () => {
    const api = { ...fakeApi(fakeData(), []), chain: async () => CHAIN };
    const chainBalances = async () => { throw new Error("the chain node did not answer the balance query"); };
    const o = await createControlLoaders(api, { rootName: "fabswarm.eth", apiUrl: "http://api.test", chainBalances }, async () => new Response("{}")).loadOverview({ nowSec: T0, clientAddress: CLIENT });
    expect(o.clientBalance).toBeNull();
    expect(o.clientBalanceNote).toMatch(/did not answer/);
  });
});

describe("the service strip tells 'indexer catching up' from 'API down'", () => {
  const target = { id: "api", label: "API", url: "http://localhost:8787", simulated: false, note: null };
  const reply = (status: number, body: unknown) => async () => Response.json(body, { status });
  it("503 with mode chain and a lagging reason: not up, but catching up, with the reason", async () => {
    const r = await checkService(target, reply(503, { ok: false, mode: "chain", lagging: "indexer is 300 blocks behind" }) as typeof fetch, 500);
    expect(r).toMatchObject({ up: false, catchingUp: true });
    expect(r.detail).toBe("indexer catching up (indexer is 300 blocks behind)");
  });
  it("a plain 503, or a 503 that is not chain mode, is just down", async () => {
    expect(await checkService(target, reply(503, { ok: false }) as typeof fetch, 500)).toMatchObject({ up: false, detail: "HTTP 503" });
    expect((await checkService(target, reply(503, { ok: false }) as typeof fetch, 500)).catchingUp).toBeFalsy();
  });
});

describe("modeText: what /stack and /control say about the mode", () => {
  it("phase 1 says local ledger and local board", () => {
    const t = modeText(null);
    expect(t.name).toMatch(/phase 1/i);
    expect(t.control).toMatch(/ledger/i);
  });
  it("chain mode names the chain id and contract and says there is no explorer and no faucet", () => {
    const t = modeText(CHAIN);
    expect(t.name).toMatch(/chain mode/i);
    expect(t.name).toContain("31337");
    expect(t.contract).toBe(CONTRACT);
    expect(t.control).toMatch(/chain/i);
    expect(t.control).not.toMatch(/demo ledger funds/i);
  });
});

describe("modeText.footer: the footer must not claim 'no chain' when there is one", () => {
  it("phase 1 keeps its sentence", () => {
    expect(modeText(null).footer).toMatch(/^Phase 1: the job board, the ledger and the registry are local, and no chain is involved\./);
  });
  it("chain mode says there is a chain and where the registry lives", () => {
    const f = modeText(CHAIN).footer;
    expect(f).toMatch(/^Chain mode/);
    expect(f).toContain("31337");
    expect(f).not.toMatch(/no chain is involved/);
  });
});

describe("shortTx: a 66-character chain hash must not overflow a table row", () => {
  it("shortens a 0x transaction hash and leaves a phase-1 ledger id alone", () => {
    const h = "0x9a4f4dc4610770c7d5860b7fc73a74b646583bcc836c0a768100ba000580b3e0";
    expect(shortTx(h)).toBe("0x9a4f4dc461…00580b3e0".replace("00580b3e0", h.slice(-8)));
    expect(shortTx(h).length).toBeLessThan(24);
    expect(shortTx("L-7")).toBe("L-7");
  });
});

