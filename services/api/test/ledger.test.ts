import { describe, expect, test } from "vitest";
import { eventsSince } from "../src/events.ts";
import { LedgerError } from "../src/ledger.ts";
import { makeApi } from "./helpers.ts";

const A = "0x00000000000000000000000000000000000000aa";
const B = "0x00000000000000000000000000000000000000bb";

describe("LocalLedger", () => {
  test("faucet then transfer moves the balances", () => {
    const { ledger } = makeApi();
    ledger.faucet(A, 1000);
    ledger.transfer(A, B, 300, "test");
    expect([ledger.balance(A), ledger.balance(B)]).toEqual([700, 300]);
  });

  test("an overdraft throws INSUFFICIENT_FUNDS and moves nothing", () => {
    const { ledger } = makeApi();
    ledger.faucet(A, 100);
    expect(() => ledger.transfer(A, B, 101, "test")).toThrow(LedgerError);
    expect([ledger.balance(A), ledger.balance(B)]).toEqual([100, 0]);
  });

  test("a credit that would overflow is refused with OVERFLOW and the ledger stays readable", () => {
    const { ledger } = makeApi();
    ledger.faucet(A, Number.MAX_SAFE_INTEGER);
    expect(() => ledger.faucet(A, 1)).toThrow(expect.objectContaining({ code: "OVERFLOW" }));
    expect(ledger.balance(A)).toBe(Number.MAX_SAFE_INTEGER);
    expect(ledger.balances()).toEqual([{ address: A, balance: Number.MAX_SAFE_INTEGER }]);
  });

  test("transaction ids count up as L-1, L-2, …", () => {
    const { ledger } = makeApi();
    expect(ledger.faucet(A, 10)).toBe("L-1");
    expect(ledger.transfer(A, B, 1, "x")).toBe("L-2");
  });

  test("every transfer appends a Payment event carrying the memo's jobId", () => {
    const { db, ledger } = makeApi();
    ledger.faucet(A, 10);
    ledger.transfer(A, "escrow:job:7", 5, "bounty", { jobId: 7 });
    const pay = eventsSince(db, 0).filter((e) => e.type === "Payment");
    expect(pay.at(-1)).toMatchObject({ jobId: 7, data: { from: A, to: "escrow:job:7", amount: 5, reason: "bounty", txId: "L-2" } });
  });

  test("addresses are stored lowercase, so checksum casing names the same account", () => {
    const { ledger } = makeApi();
    ledger.faucet("0x00000000000000000000000000000000000000AA", 10);
    expect(ledger.balance(A)).toBe(10);
  });
});

describe("ledger routes", () => {
  test("POST /ledger/transfer moves money and returns the tx id; GET /ledger/tx/:id returns it", async () => {
    const { ledger, app, json } = makeApi();
    ledger.faucet(A, 1000);
    const res = await json("/ledger/transfer", { from: A, to: B, amount: 250, reason: "pay", memo: { jobId: 1 } });
    expect(res.status).toBe(200);
    const { txId } = (await res.json()) as { txId: string };
    const tx = await (await app.request(`/ledger/tx/${txId}`)).json();
    expect(tx).toMatchObject({ id: txId, from: A, to: B, amount: 250, reason: "pay", memo: { jobId: 1 } });
  });

  test("over HTTP, money moves only between EVM addresses: escrow, faucet and empty accounts are 400 BAD_ACCOUNT", async () => {
    const { ledger, json } = makeApi();
    ledger.faucet(A, 1000);
    ledger.transfer(A, "escrow:job:1", 500, "bounty", { jobId: 1 });
    for (const body of [
      { from: "escrow:job:1", to: B, amount: 500, reason: "award" },
      { from: "faucet", to: B, amount: 1, reason: "x" },
      { from: A, to: "", amount: 1, reason: "x" },
      { from: A, to: "escrow:job:2", amount: 1, reason: "x" },
    ]) {
      const res = await json("/ledger/transfer", body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: "BAD_ACCOUNT" });
    }
    expect(ledger.balance("escrow:job:1")).toBe(500);
  });

  test("an overdraft is 409 with code INSUFFICIENT_FUNDS", async () => {
    const { json } = makeApi();
    const res = await json("/ledger/transfer", { from: A, to: B, amount: 1, reason: "pay" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: "INSUFFICIENT_FUNDS" });
  });

  test("a non-integer, zero or negative amount is 400 BAD_AMOUNT", async () => {
    const { ledger, json } = makeApi();
    ledger.faucet(A, 1000);
    for (const amount of [1.5, 0, -5, "10"]) {
      const res = await json("/ledger/transfer", { from: A, to: B, amount, reason: "pay" });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: "BAD_AMOUNT" });
    }
  });

  test("an unknown tx id is 404", async () => {
    const { app } = makeApi();
    expect((await app.request("/ledger/tx/L-999")).status).toBe(404);
  });

  test("GET /ledger/balances lists every account", async () => {
    const { ledger, app } = makeApi();
    ledger.faucet(A, 7);
    expect(await (await app.request("/ledger/balances")).json()).toEqual([{ address: A, balance: 7 }]);
  });

  test("the faucet route works only when enabled", async () => {
    const on = makeApi({ faucet: true });
    expect((await on.json("/ledger/faucet", { address: A, amount: 5 })).status).toBe(200);
    expect(on.ledger.balance(A)).toBe(5);
    const off = makeApi({ faucet: false });
    expect((await off.json("/ledger/faucet", { address: A, amount: 5 })).status).toBe(404);
  });

  test("the faucet pays only EVM addresses and at most 1,000 HBAR per call", async () => {
    const { json } = makeApi();
    const bad = await json("/ledger/faucet", { address: "escrow:job:1", amount: 5 });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ code: "BAD_ACCOUNT" });
    const big = await json("/ledger/faucet", { address: A, amount: 100_000_000_001 });
    expect(big.status).toBe(400);
    expect(await big.json()).toEqual({ code: "BAD_AMOUNT" });
    expect((await json("/ledger/faucet", { address: A, amount: 100_000_000_000 })).status).toBe(200);
  });
});
