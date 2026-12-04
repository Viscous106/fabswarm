// The @fabswarm/core local adapters (HTTP clients of this API) tested against the real app, in-process.
import { describe, expect, test } from "vitest";
import {
  commitment,
  hashBytes,
  hashJson,
  HttpFiles,
  HttpJobBoard,
  HttpRegistry,
  LedgerPayments,
  LedgerVerifier,
  RemoteError,
  type Address,
  type Hex,
  type PaymentRequirements,
} from "@fabswarm/core";
import { appendEvent } from "../src/events.ts";
import { makeApi, VERIFIER } from "./helpers.ts";

const BASE = "http://api.test";
const CLIENT: Address = "0x00000000000000000000000000000000000000c1";
const D1: Address = "0x00000000000000000000000000000000000000d1";
const MILL: Address = "0x00000000000000000000000000000000000000a1";
const H = (b: string) => `0x${b.repeat(32)}` as Hex;

function setup() {
  const api = makeApi({ t0: 1000 });
  const fetchApp = ((url: string, init?: RequestInit) => api.app.request(url, init)) as typeof fetch;
  return {
    ...api,
    board: new HttpJobBoard(BASE, fetchApp),
    reg: new HttpRegistry(BASE, fetchApp),
    files: new HttpFiles(BASE, fetchApp),
    payments: new LedgerPayments(BASE, fetchApp),
    verifier: new LedgerVerifier(BASE, fetchApp),
  };
}

const req = (over: Partial<PaymentRequirements> = {}): PaymentRequirements => ({
  scheme: "exact", network: "local", asset: "HBAR", amount: "5000", payTo: MILL, maxTimeoutSeconds: 60, extra: { jobId: 1 }, ...over,
});

describe("HttpJobBoard", () => {
  test("runs a whole job through the API", async () => {
    const s = setup();
    s.ledger.faucet(CLIENT, 1000);
    const { jobId } = await s.board.postJob({ client: CLIENT, draftHash: H("aa"), rulesHash: H("bb"), bounty: 100, commitDl: 1100, revealDl: 1200, scoreDl: 1300 });
    await s.board.commit({ jobId, designer: D1, commitment: commitment(jobId, D1, H("11"), H("01")) });
    s.clock.t = 1150;
    await s.board.reveal({ jobId, designer: D1, layoutHash: H("11"), salt: H("01") });
    await s.board.postScore({ jobId, designer: D1, pass: true, areaMm2: 812, reportHash: H("33"), verifier: VERIFIER });
    s.clock.t = 1300;
    expect((await s.board.finalize({ jobId, caller: CLIENT })).winner).toBe(D1);
    expect((await s.board.getJob(jobId)).state).toBe("Finalized");
    expect((await s.board.listJobs()).map((j) => j.jobId)).toEqual([jobId]);
    expect((await s.board.events(0)).map((e) => e.type)).toContain("Finalized");
  });

  test("events() returns everything after sinceSeq, paging past the API's 1000-row page", async () => {
    const s = setup();
    for (let i = 0; i < 1100; i++) appendEvent(s.db, "QuoteLog", 0, { i });
    expect(await s.board.events(0)).toHaveLength(1100);
    expect(await s.board.events(1000)).toHaveLength(100);
  });

  test("a broken board rule comes back as RemoteError with the API's code and status", async () => {
    const s = setup();
    const err = await s.board.getJob(99).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RemoteError);
    expect(err).toMatchObject({ code: "NO_JOB", status: 404 });
  });
});

describe("HttpRegistry", () => {
  test("reads text, history, block and address; missing records read as null / 0 / []", async () => {
    const s = setup();
    s.registry.setText("mill.fabswarm.eth", "agent-endpoint[web]", "http://a");
    s.registry.setText("mill.fabswarm.eth", "agent-endpoint[web]", "http://b");
    s.registry.setText("mill.fabswarm.eth", "addr", MILL);
    expect(await s.reg.getText("mill.fabswarm.eth", "agent-endpoint[web]")).toBe("http://b");
    expect(await s.reg.currentBlock("mill.fabswarm.eth", "agent-endpoint[web]")).toBe(2);
    expect(await s.reg.textHistory("mill.fabswarm.eth", "agent-endpoint[web]")).toEqual([
      { block: 1, value: "http://a" },
      { block: 2, value: "http://b" },
    ]);
    expect(await s.reg.getAddress("mill.fabswarm.eth")).toBe(MILL);
    expect(await s.reg.getText("mill.fabswarm.eth", "missing")).toBeNull();
    expect(await s.reg.currentBlock("mill.fabswarm.eth", "missing")).toBe(0);
    expect(await s.reg.getAddress("nobody.fabswarm.eth")).toBeNull();
  });
});

describe("LedgerPayments and LedgerVerifier", () => {
  test("a payment for exactly these requirements verifies", async () => {
    const s = setup();
    s.ledger.faucet(CLIENT, 10_000);
    const { paymentRef } = await s.payments.pay(req(), CLIENT);
    expect(s.ledger.balance(MILL)).toBe(5000);
    expect(s.ledger.getTx(paymentRef)?.memo).toEqual({ jobId: 1, quoteHash: hashJson(req()) });
    expect(await s.verifier.verify(paymentRef, req())).toEqual({ ok: true });
  });

  test("the same payment does not verify for different requirements", async () => {
    const s = setup();
    s.ledger.faucet(CLIENT, 10_000);
    const { paymentRef } = await s.payments.pay(req(), CLIENT);
    expect(await s.verifier.verify(paymentRef, req({ extra: { jobId: 2 } }))).toEqual({ ok: false, reason: "QUOTE_HASH" });
  });

  test("a transfer that is short or to someone else does not verify", async () => {
    const s = setup();
    s.ledger.faucet(CLIENT, 10_000);
    const short = s.ledger.transfer(CLIENT, MILL, 4999, "pay", { jobId: 1, quoteHash: hashJson(req()) });
    expect(await s.verifier.verify(short, req())).toEqual({ ok: false, reason: "AMOUNT" });
    const elsewhere = s.ledger.transfer(CLIENT, D1, 5000, "pay", { jobId: 1, quoteHash: hashJson(req()) });
    expect(await s.verifier.verify(elsewhere, req())).toEqual({ ok: false, reason: "PAY_TO" });
  });

  test("an unknown payment reference does not verify", async () => {
    const s = setup();
    expect(await s.verifier.verify("L-404", req())).toEqual({ ok: false, reason: "NO_TX" });
  });

  test("paying without funds throws RemoteError INSUFFICIENT_FUNDS", async () => {
    const s = setup();
    await expect(s.payments.pay(req(), CLIENT)).rejects.toMatchObject({ code: "INSUFFICIENT_FUNDS", status: 409 });
  });
});

describe("HttpFiles", () => {
  test("put returns the keccak hash of the bytes and get returns exactly those bytes", async () => {
    const s = setup();
    const bytes = new Uint8Array([0, 1, 2, 255, 128, 7]);
    const hash = await s.files.put(bytes);
    expect(hash).toBe(hashBytes(bytes));
    expect(Array.from(await s.files.get(hash))).toEqual(Array.from(bytes));
  });

  test("get of an unknown hash is a RemoteError NOT_FOUND", async () => {
    const s = setup();
    await expect(s.files.get(`0x${"00".repeat(32)}`)).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
  });

  test("put refuses an empty body with the API's code", async () => {
    const s = setup();
    await expect(s.files.put(new Uint8Array(0))).rejects.toMatchObject({ code: "EMPTY", status: 400 });
  });
});
