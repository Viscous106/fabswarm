import type { BoardEvent } from "@fabswarm/core";
import { describe, expect, it } from "vitest";
import { asPayment, asQuote, lastSeq, quotesOf } from "../lib/events.ts";
import { CLIENT, SIGNATURE_SIM } from "./fixtures/addresses.ts";
import { EVENTS } from "./fixtures/events.ts";
import { T0 } from "./fixtures/jobs.ts";

const base = { seq: 1, jobId: 1, ts: T0 };

describe("asPayment", () => {
  it("reads a Payment event", () => {
    const e = EVENTS.find((x) => x.type === "Payment" && (x.data as { txId: string }).txId === "L-2")!;
    expect(asPayment(e)).toMatchObject({ txId: "L-2", from: CLIENT, to: "escrow:job:1", amount: 500_000_000, reason: "bounty" });
  });
  it("refuses other event types and malformed data", () => {
    expect(asPayment({ ...base, type: "Committed", data: {} })).toBeNull();
    expect(asPayment({ ...base, type: "Payment", data: { txId: "L-1", from: "a", to: "b", amount: "5", reason: "x" } })).toBeNull();
    expect(asPayment({ ...base, type: "Payment", data: { txId: "L-1", from: "a", to: "b", amount: -5, reason: "x" } })).toBeNull();
    expect(asPayment({ ...base, type: "Payment", data: { txId: 1, from: "a", to: "b", amount: 5, reason: "x" } })).toBeNull();
  });
});

describe("asQuote", () => {
  const data = {
    jobId: 1, manufacturer: "sim.fabswarm.eth", ok: false, amount: "54348000", expected: 38820000, reasons: ["AMOUNT"], signer: CLIENT, ts: T0, signature: SIGNATURE_SIM,
  };
  it("reads a QuoteLog event, keeping the signature apart from the entry", () => {
    const q = asQuote({ ...base, type: "QuoteLog", data });
    expect(q?.entry).toMatchObject({ manufacturer: "sim.fabswarm.eth", ok: false, amount: "54348000", expected: 38820000, reasons: ["AMOUNT"] });
    expect(q?.signature).toBe(SIGNATURE_SIM);
    expect(q?.seq).toBe(1);
  });
  it("refuses a log with no signature or a bad entry", () => {
    expect(asQuote({ ...base, type: "QuoteLog", data: { ...data, signature: undefined } })).toBeNull();
    expect(asQuote({ ...base, type: "QuoteLog", data: { ...data, expected: -1 } })).toBeNull();
    expect(asQuote({ ...base, type: "Payment", data })).toBeNull();
  });
});

describe("quotesOf and lastSeq", () => {
  it("lists the quote logs of one job", () => {
    expect(quotesOf(EVENTS, 1).map((q) => q.entry.manufacturer)).toEqual(["sim.fabswarm.eth", "mill.fabswarm.eth"]);
    expect(quotesOf(EVENTS, 2)).toEqual([]);
    expect(quotesOf(EVENTS).length).toBe(2);
  });
  it("finds the last sequence number, or 0 for an empty log", () => {
    expect(lastSeq(EVENTS)).toBe(EVENTS.at(-1)!.seq);
    expect(lastSeq([])).toBe(0);
    const unordered: BoardEvent[] = [{ ...base, seq: 9, type: "Refunded", data: {} }, { ...base, seq: 3, type: "Refunded", data: {} }];
    expect(lastSeq(unordered)).toBe(9);
  });
});
