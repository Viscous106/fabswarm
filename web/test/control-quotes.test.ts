import type { QuoteEntry } from "@fabswarm/agent-kit";
import { describe, expect, it } from "vitest";
import { quotesOf } from "../lib/events.ts";
import { buildNameBook } from "../lib/names.ts";
import { buildReceipts, type Receipt } from "../lib/quotes.ts";
import { bestVerified, chooseQuote, quoteRows, summarizeQuotes } from "../lib/control/quoteTable.ts";
import { CLIENT, SIGNATURE_MILL, SIGNATURE_SIM } from "./fixtures/addresses.ts";
import { eventsOf } from "./fixtures/events.ts";
import { T0 } from "./fixtures/jobs.ts";
import { MILL_CARD, NAME_RECORDS, SIM_CARD, WINNER_FEATURES } from "./fixtures/registry.ts";
import type { BoardEvent } from "@fabswarm/core";

const book = buildNameBook(NAME_RECORDS);
const history = { "sim.fabswarm.eth": [{ block: 1, card: SIM_CARD }], "mill.fabswarm.eth": [{ block: 1, card: MILL_CARD }] };
const receiptsOf = (events: BoardEvent[], payments = true): Receipt[] => {
  const quotes = quotesOf(events);
  return buildReceipts({ quotes, payments: payments ? events.flatMap((e) => (e.type === "Payment" ? [{ txId: String(e.data.txId), from: String(e.data.from), to: String(e.data.to), amount: Number(e.data.amount), reason: String(e.data.reason), memo: null }] : [])) : [], history, features: WINNER_FEATURES, book, order: null, jobRules: null, mfrRules: {} });
};
const quoteLog = (seq: number, manufacturer: string, ok: boolean, amount: string, expected: number, reasons: string[]): BoardEvent => ({
  seq, type: "QuoteLog", jobId: 1, ts: T0 + seq,
  data: { jobId: 1, manufacturer, ok, amount, expected, reasons, signer: CLIENT, ts: T0 + seq, signature: manufacturer.startsWith("sim") ? SIGNATURE_SIM : SIGNATURE_MILL },
});
const unpaid = receiptsOf(eventsOf(1).filter((e) => e.type !== "Payment" || e.data.reason !== "402-payment"), false);

describe("quoteRows: the comparison table the owner clicks 'Pay' in", () => {
  it("shows what each manufacturer quoted, what its own card says, and the verdict", () => {
    const rows = quoteRows(unpaid, "Finalized");
    const sim = rows.find((r) => r.manufacturer.name === "sim.fabswarm.eth")!;
    const mill = rows.find((r) => r.manufacturer.name === "mill.fabswarm.eth")!;
    expect(sim).toMatchObject({ quoted: 54348000n, expected: 38820000, verdict: "refused", payable: false, best: false });
    expect(sim.reasons).toEqual([{ code: "AMOUNT", text: "the quoted amount is not rate card × board" }]);
    expect(sim.manufacturer.simulated).toBe(true);
    expect(mill).toMatchObject({ quoted: 67640000n, expected: 67640000, verdict: "accepted", payable: true, best: true });
  });

  it("never offers to pay a refused quote, even when it is the cheapest", () => {
    const rows = quoteRows(unpaid, "Finalized");
    expect(rows[0]?.manufacturer.name).toBe("sim.fabswarm.eth"); // cheapest listed first
    expect(rows.filter((r) => r.payable).map((r) => r.manufacturer.name)).toEqual(["mill.fabswarm.eth"]);
  });

  it("offers nothing once the print is paid or running, or the job is not finalized", () => {
    for (const state of ["Printing", "Done", "Commit", "Scoring", "Refunded"] as const) {
      expect(quoteRows(unpaid, state).some((r) => r.payable), state).toBe(false);
    }
  });

  it("a paid quote shows its payment", () => {
    const paid = quoteRows(receiptsOf(eventsOf(1)), "Done");
    expect(paid.find((r) => r.manufacturer.name === "mill.fabswarm.eth")).toMatchObject({ verdict: "paid", payable: false, payment: { txId: "L-7" } });
  });

  it("keeps only the newest verdict per manufacturer when the owner asked more than once", () => {
    const events = [
      quoteLog(1, "mill.fabswarm.eth", false, "99999999", 67640000, ["AMOUNT"]),
      quoteLog(2, "mill.fabswarm.eth", true, "67640000", 67640000, []),
      quoteLog(3, "sim.fabswarm.eth", false, "54348000", 38820000, ["AMOUNT"]),
    ];
    const rows = quoteRows(receiptsOf(events, false), "Finalized");
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.manufacturer.name === "mill.fabswarm.eth")).toMatchObject({ verdict: "accepted", quoted: 67640000n });
  });

  it("best is the cheapest VERIFIED quote", () => {
    const events = [
      quoteLog(1, "mill.fabswarm.eth", true, "67640000", 67640000, []),
      quoteLog(2, "sim.fabswarm.eth", true, "60000000", 60000000, []),
      quoteLog(3, "other.fabswarm.eth", false, "1000", 70000000, ["AMOUNT"]),
    ];
    const rows = quoteRows(receiptsOf(events, false), "Finalized");
    expect(bestVerified(rows)).toBe("sim.fabswarm.eth");
    expect(rows.filter((r) => r.best)).toHaveLength(1);
  });

  it("no verified quote means no best", () => {
    expect(bestVerified(quoteRows(receiptsOf([quoteLog(1, "sim.fabswarm.eth", false, "54348000", 38820000, ["AMOUNT"])], false), "Finalized"))).toBeNull();
    expect(bestVerified([])).toBeNull();
  });
});

const entry = (manufacturer: string, amount: string | null, ok: boolean | null, expected = 0, reasons: string[] = [], error?: string): QuoteEntry =>
  ({
    manufacturer, amount, req: null, verdict: ok === null ? null : ({ ok, expected, reasons } as QuoteEntry["verdict"]),
    ...(error ? { error } : {}),
  }) as QuoteEntry;

describe("chooseQuote: the autopilot's rule, the cheapest quote that verified", () => {
  it("skips a cheaper quote that failed verification", () => {
    const pick = chooseQuote([entry("sim.fabswarm.eth", "54348000", false, 38820000, ["AMOUNT"]), entry("mill.fabswarm.eth", "67640000", true, 67640000)]);
    expect(pick?.manufacturer).toBe("mill.fabswarm.eth");
  });
  it("picks the cheaper of two verified quotes", () => {
    expect(chooseQuote([entry("a", "70000000", true), entry("b", "60000000", true), entry("c", "65000000", true)])?.manufacturer).toBe("b");
  });
  it("compares amounts as numbers, not as text", () => {
    expect(chooseQuote([entry("a", "9000000", true), entry("b", "10000000", true)])?.manufacturer).toBe("a");
  });
  it("is null when nothing verified, nothing was quoted, or the amount is missing", () => {
    expect(chooseQuote([])).toBeNull();
    expect(chooseQuote([entry("a", "1", false)])).toBeNull();
    expect(chooseQuote([entry("a", null, null, 0, [], "no endpoint")])).toBeNull();
    expect(chooseQuote([entry("a", null, true)])).toBeNull();
  });
});

describe("summarizeQuotes: what the click on 'Get quotes' reports", () => {
  it("one line per manufacturer: quoted, recomputed, verdict; and the reason when there is no quote", () => {
    const s = summarizeQuotes([
      entry("sim.fabswarm.eth", "54348000", false, 38820000, ["AMOUNT"]), entry("mill.fabswarm.eth", "67640000", true, 67640000), entry("x.fabswarm.eth", null, null, 0, [], "x.fabswarm.eth has no agent-endpoint[web] record in the registry"),
    ]);
    expect(s).toEqual([
      "sim.fabswarm.eth quoted 0.54348 HBAR, its rate card says 0.3882: REFUSED (AMOUNT)",
      "mill.fabswarm.eth quoted 0.6764 HBAR, its rate card says 0.6764: verified",
      "x.fabswarm.eth gave no quote: x.fabswarm.eth has no agent-endpoint[web] record in the registry",
    ]);
  });
});
