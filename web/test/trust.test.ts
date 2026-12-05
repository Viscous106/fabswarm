import { describe, expect, it } from "vitest";
import { toEventSelector } from "viem";
import { createLoaders } from "../lib/loaders.ts";
import { chainTrustFrom, chainTrustFromEnv, ChainTrustError, lockSentence, lockSteps, ratingSentence, type EscrowLock } from "../lib/trust.ts";
import { fakeApi, fakeData } from "./fixtures/fakeApi.ts";
import { applyEscrow, quoteHeadline, type Receipt } from "../lib/quotes.ts";

const RATINGS = "0x00000000000000000000000000000000000000aa";
const ESCROW = "0x00000000000000000000000000000000000000ee";
const MILL = "0x00000000000000000000000000000000000000a1";
const SIM = "0x00000000000000000000000000000000000000a2";
const CLIENT = "0x00000000000000000000000000000000000000c1";
const CHAIN = { mode: "chain" as const, chainId: 296, contract: "0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d", ok: true, lagging: null, indexedBlock: 1, head: 1, units: "hedera" as const };

type Call = { address: string; functionName: string; args?: readonly unknown[] };
// A stand-in for the two contracts: MILL has two ratings (5 on a 3x bounty, 1 on a 1x bounty), SIM none; three locks,
// two of them for job 7.
function fakeClient(calls: Call[] = []) {
  const lock = (jobId: number, state: number, deliveredAt: number) => ({
    client: CLIENT, deliverBy: 2000n, reviewSeconds: 600, payee: MILL, deliveredAt: BigInt(deliveredAt), state, jobId: BigInt(jobId), amount: 69_638_000n,
  });
  const locks: Record<string, ReturnType<typeof lock>> = { "1": lock(7, 4, 1500), "2": lock(8, 1, 0), "3": lock(7, 2, 1800) };
  return {
    readContract: async (c: Call) => {
      calls.push(c);
      if (c.address === RATINGS && c.functionName === "scoreOf") {
        const who = String(c.args![0]);
        expect(c.args![1]).toBe(1); // the manufacturer role
        return who === MILL ? { count: 2n, sum: 6n, weight: 400n, weightedSum: 1600n } : { count: 0n, sum: 0n, weight: 0n, weightedSum: 0n };
      }
      if (c.address === ESCROW && c.functionName === "lockCount") return 3n;
      if (c.address === ESCROW && c.functionName === "getLock") return locks[String(c.args![0])];
      throw new Error(`unexpected call ${c.functionName} on ${c.address}`);
    },
  };
}

describe("chainTrustFrom: ratings and escrow locks straight from the contracts", () => {
  it("rates each quoted manufacturer once and keeps only this job's locks, in tinybars", async () => {
    const calls: Call[] = [];
    const read = chainTrustFrom({ client: fakeClient(calls) as never, ratings: RATINGS, escrow: ESCROW, mirror: null });
    const t = await read(7, [MILL, MILL.toUpperCase().replace("0X", "0x"), SIM, "not-an-address"], CHAIN);
    expect(t.ratings).toEqual([
      { address: MILL, count: 2, average: 4, priceFactor: 0.95 }, // weighted 4 of 5: competes 5% cheaper
      { address: SIM, count: 0, average: null, priceFactor: 1 },
    ]);
    expect(t.locks.map((l) => [l.lockId, l.state, l.amount, l.releasableAt])).toEqual([
      [1, "Released", 69_638_000, 2100],
      [3, "Delivered", 69_638_000, 2400],
    ]);
    expect(t).toMatchObject({ totalLocks: 3, scanned: 3, ratingsAddress: RATINGS, escrowAddress: ESCROW });
    expect(calls.filter((c) => c.functionName === "scoreOf")).toHaveLength(2);
  });
  it("scans only the newest locks when there are many, and says so", async () => {
    const read = chainTrustFrom({ client: fakeClient() as never, escrow: ESCROW, maxScan: 1, mirror: null });
    const t = await read(7, [], CHAIN);
    expect(t.locks.map((l) => l.lockId)).toEqual([3]);
    expect(t).toMatchObject({ scanned: 1, totalLocks: 3, ratings: [] });
  });
  it("refuses units that would misprice the amounts, and bad addresses", async () => {
    const read = chainTrustFrom({ client: fakeClient() as never, escrow: ESCROW, mirror: null });
    await expect(read(7, [], { ...CHAIN, units: "scaled" as never })).rejects.toThrow(ChainTrustError);
    expect(() => chainTrustFrom({ client: fakeClient() as never, ratings: "0x12" })).toThrow(/PCBX_RATINGS_ADDRESS/);
  });
  it("from the environment: null without an RPC URL or without either contract; a node failure never shows the URL", async () => {
    expect(chainTrustFromEnv({})).toBeNull();
    expect(chainTrustFromEnv({ PCBX_CHAIN_RPC_URL: "http://127.0.0.1:9" })).toBeNull();
    const bad = chainTrustFromEnv({ PCBX_CHAIN_RPC_URL: "http://127.0.0.1:9", PCBX_ESCROW_ADDRESS: "nope" })!;
    await expect(bad(1, [], CHAIN)).rejects.toThrow(/PCBX_ESCROW_ADDRESS/); // a note on the page, not a crash at start
    const read = chainTrustFromEnv({ PCBX_CHAIN_RPC_URL: "http://127.0.0.1:9/secret-api-key-123", PCBX_ESCROW_ADDRESS: ESCROW })!;
    const e = await read(1, [], CHAIN).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ChainTrustError);
    expect((e as Error).message).not.toMatch(/secret-api-key|127\.0\.0\.1/);
  }, 20_000);
});

describe("the sentences on the panel", () => {
  const base: EscrowLock = { lockId: 1, payee: MILL, client: CLIENT, amount: 1, state: "Locked", deliverBy: 2000, deliveredAt: null, reviewSeconds: 600, releasableAt: null };
  it("say what happened and what can happen next", () => {
    expect(lockSentence(base, 1000)).toMatch(/must mark the board delivered by 1970-01-01 00:33 UTC/);
    expect(lockSentence(base, 2001)).toMatch(/anyone can now return the money/);
    const delivered = { ...base, state: "Delivered" as const, deliveredAt: 1500, releasableAt: 2100 };
    expect(lockSentence(delivered, 1600)).toMatch(/dispute until 1970-01-01 00:35 UTC/);
    expect(lockSentence(delivered, 2100)).toMatch(/anyone can release/);
    expect(lockSentence({ ...base, state: "Disputed" }, 0)).toMatch(/verifier decides/);
    expect(lockSentence({ ...base, state: "Released" }, 0)).toMatch(/manufacturer was paid/);
    expect(lockSentence({ ...base, state: "Refunded" }, 0)).toMatch(/back to the client/);
    expect(ratingSentence({ address: MILL, count: 1, average: 5, priceFactor: 0.9 })).toBe("5.0 of 5 from 1 rating");
    expect(ratingSentence({ address: MILL, count: 0, average: null, priceFactor: 1 })).toMatch(/not rated yet/);
  });
});

describe("loadJob with a trust reader", () => {
  const chainApi = () => ({ ...fakeApi(fakeData(), []), chain: async () => CHAIN });
  it("asks about the job's quoted manufacturers; without chain mode it never asks", async () => {
    let asked: { jobId: number; mfrs: string[] } | null = null;
    const chainTrust = async (jobId: number, mfrs: string[]) => {
      asked = { jobId, mfrs };
      return { ratingsAddress: RATINGS, escrowAddress: null, ratings: [], locks: [], scanned: 0, totalLocks: 0 };
    };
    const page = await createLoaders(chainApi(), { publicApiUrl: "http://x", rootName: "fabswarm.eth", chainTrust }).loadJob(1);
    expect(asked!.jobId).toBe(1);
    expect(page!.trust?.ratingsAddress).toBe(RATINGS);
    expect(page!.trustNote).toBeNull();
    asked = null;
    const off = await createLoaders(fakeApi(fakeData(), []), { publicApiUrl: "http://x", rootName: "fabswarm.eth", chainTrust }).loadJob(1);
    expect(asked).toBeNull();
    expect(off!.trust).toBeNull();
  });
  it("a failing node becomes a note on the page", async () => {
    const page = await createLoaders(chainApi(), {
      publicApiUrl: "http://x", rootName: "fabswarm.eth", chainTrust: async () => { throw new ChainTrustError("the chain node did not answer the trust query"); },
    }).loadJob(1);
    expect(page!.trust).toBeNull();
    expect(page!.trustNote).toMatch(/did not answer/);
  });
});

describe("applyEscrow: an escrowed print counts as paid once its lock is released", () => {
  const party = (address: string, label: string) => ({ kind: "name" as const, address, name: label, label, role: "manufacturer" as const, listed: true, simulated: false });
  const receipt = (over: Partial<Receipt>): Receipt =>
    ({ seq: 1, at: 0, manufacturer: party(MILL, "mill.fabswarm.eth"), verdict: "accepted", quoted: 69_638_000n, quotedRaw: "69638000", expected: 69_638_000, overcharge: null, cheapest: false, reasons: [], arithmetic: null, note: null, issues: [], signer: "", signature: "", payment: null, ...over }) as Receipt;
  const LOCK_TX = `0x${"1e".repeat(32)}`;
  it("Released for the quoted amount: paid, linked to the lock tx; the headline says through the escrow", () => {
    const [r] = applyEscrow([receipt({})], [{ lockId: 2, payee: MILL.toUpperCase().replace("0X", "0x"), amount: 69_638_000, state: "Released", lockTx: LOCK_TX }]);
    expect(r).toMatchObject({ verdict: "paid", escrow: { lockId: 2, state: "Released" }, payment: { txId: LOCK_TX, amount: 69_638_000 } });
    expect(quoteHeadline([r!])).toBe("mill.fabswarm.eth matched its rate card and was paid through the escrow, after delivery.");
  });
  it("Locked or Delivered: still accepted, marked as in escrow; another amount, payee or a refused quote is untouched", () => {
    const [d] = applyEscrow([receipt({})], [{ lockId: 3, payee: MILL, amount: 69_638_000, state: "Delivered" }]);
    expect(d).toMatchObject({ verdict: "accepted", escrow: { lockId: 3, state: "Delivered" } });
    expect(quoteHeadline([d!])).toMatch(/payment is in escrow \(Delivered\)/);
    const locks = [{ lockId: 4, payee: MILL, amount: 1, state: "Released" as const }, { lockId: 5, payee: SIM, amount: 69_638_000, state: "Released" as const }];
    expect(applyEscrow([receipt({})], locks)[0]).toMatchObject({ verdict: "accepted", payment: null });
    expect(applyEscrow([receipt({ verdict: "refused" })], [{ lockId: 6, payee: MILL, amount: 69_638_000, state: "Released" }])[0]!.verdict).toBe("refused");
  });
});

describe("lock event links from the Hedera mirror node", () => {
  const D_TX = `0x${"de".repeat(32)}`;
  const R_TX = `0x${"5e".repeat(32)}`;
  it("finds each lock's Delivered and Released transactions inside the lock's own time window", async () => {
    const urls: string[] = [];
    const f = async (u: string) => {
      urls.push(u);
      const tx = u.includes(`topic0=${toEventSelector("Delivered(uint256,bytes32)")}`) ? D_TX : R_TX;
      return { ok: true, json: async () => ({ logs: [{ transaction_hash: tx }] }) };
    };
    const read = chainTrustFrom({ client: fakeClient() as never, escrow: ESCROW, mirror: "https://mirror.example/", fetch: f, now: () => 3000 });
    const t = await read(7, [], CHAIN);
    const released = t.locks.find((l) => l.lockId === 1)!;
    expect(released).toMatchObject({ deliveredTx: D_TX, settledTx: R_TX });
    expect(lockSteps({ ...released, lockTx: `0x${"1e".repeat(32)}` }).map((x) => x[0])).toEqual(["Locked", "Delivered", "Released"]);
    expect(urls.find((u) => u.includes("topic1=0x" + "0".repeat(63) + "1") && u.includes("lte:1620"))).toMatch(/^https:\/\/mirror\.example\/api\/v1\/contracts\/0x0+ee\/results\/logs\?topic0=0x[0-9a-f]{64}&topic1=0x0{63}1&timestamp=gte:1380&timestamp=lte:1620/);
    expect(t.locks.find((l) => l.lockId === 3)!.settledTx).toBeNull(); // delivered, not settled: no release query
  });
  it("a failing mirror node only drops the links", async () => {
    const read = chainTrustFrom({ client: fakeClient() as never, escrow: ESCROW, mirror: "https://mirror.example", fetch: async () => { throw new Error("down"); } });
    const t = await read(7, [], CHAIN);
    expect(t.locks.map((l) => [l.state, l.deliveredTx, l.settledTx])).toEqual([["Released", null, null], ["Delivered", null, null]]);
  });
  it("the paid receipt links the release, not the lock, when the release is known", () => {
    const party = { kind: "name" as const, address: MILL, name: "mill.fabswarm.eth", label: "mill.fabswarm.eth", role: "manufacturer" as const, listed: true, simulated: false };
    const r = { seq: 1, at: 0, manufacturer: party, verdict: "accepted", quoted: 5n, quotedRaw: "5", expected: 5, overcharge: null, cheapest: false, reasons: [], arithmetic: null, note: null, issues: [], signer: "", signature: "", payment: null } as unknown as Receipt;
    const [p] = applyEscrow([r], [{ lockId: 1, payee: MILL, amount: 5, state: "Released", lockTx: `0x${"1e".repeat(32)}`, settledTx: R_TX }]);
    expect(p!.payment!.txId).toBe(R_TX);
  });
});
