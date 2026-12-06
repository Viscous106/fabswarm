import { DEFAULT_ORDER, JLC_STYLE_CARD, JLC_STYLE_RULES, MILL_CARD as MILL_V2, MILL_RULES, type BoardEvent } from "@fabswarm/core";
import { describe, expect, it } from "vitest";
import { asPayment, quotesOf } from "../lib/events.ts";
import { buildNameBook } from "../lib/names.ts";
import { applyX402, buildReceipts, latestRefusal, noQuotesMessage, quoteHeadline, reasonText, type CardVersion, type ReceiptInput } from "../lib/quotes.ts";
import { CLIENT, SIGNATURE_MILL, SIGNATURE_SIM } from "./fixtures/addresses.ts";
import { EVENTS, eventsOf } from "./fixtures/events.ts";
import { T0 } from "./fixtures/jobs.ts";
import { MILL_CARD, NAME_RECORDS, SIM_CARD, WINNER_FEATURES } from "./fixtures/registry.ts";

const book = buildNameBook(NAME_RECORDS);
const job1 = eventsOf(1);

function input(over: Partial<ReceiptInput> = {}): ReceiptInput {
  return {
    quotes: quotesOf(job1),
    payments: job1.flatMap((e) => {
      const p = asPayment(e);
      return p ? [p] : [];
    }),
    history: {
      "sim.fabswarm.eth": [{ block: 1, card: SIM_CARD }],
      "mill.fabswarm.eth": [{ block: 1, card: MILL_CARD }],
    },
    features: WINNER_FEATURES,
    book,
    order: null, // v1 cards price the board alone; the v2 tests pass an order
    jobRules: null,
    mfrRules: {},
    ...over,
  };
}

describe("buildReceipts: each quote, recomputed from the manufacturer's own rate card and the measured board", () => {
  const receipts = buildReceipts(input());
  const [sim, mill] = receipts;

  it("lists the cheapest quote first", () => {
    expect(receipts.map((r) => r.manufacturer.name)).toEqual(["sim.fabswarm.eth", "mill.fabswarm.eth"]);
  });

  it("refuses the SIMULATED manufacturer: quoted more than its own card says", () => {
    expect(sim).toMatchObject({ verdict: "refused", quoted: 54348000n, expected: 38820000, cheapest: true });
    expect(sim?.manufacturer.simulated).toBe(true);
    expect(sim?.reasons).toEqual([{ code: "AMOUNT", text: "the quoted amount is not rate card × board" }]);
    expect(sim?.payment).toBeNull();
  });

  it("works out how much too much: the difference and the factor", () => {
    expect(sim?.overcharge?.delta).toBe(15528000n);
    expect(sim?.overcharge?.ratio).toBeCloseTo(1.4, 10);
  });

  it("shows the arithmetic: base, area, holes, extra layers", () => {
    expect(sim?.arithmetic).toEqual({
      block: 1,
      total: 38820000,
      lines: [
        { key: "base", label: "base", calc: null, tinybars: 30000000 },
        { key: "area", label: "area", calc: "812 mm² × 0.01 HBAR per cm²", tinybars: 8120000 },
        { key: "holes", label: "holes", calc: "14 holes × 0.0005 HBAR", tinybars: 700000 },
        { key: "layers", label: "extra layers", calc: "0 layers × 0.3 HBAR", tinybars: 0 },
      ],
    });
  });

  it("pays the honest manufacturer: quote equals card × board, and a ledger payment backs it", () => {
    expect(mill).toMatchObject({ verdict: "paid", quoted: 67640000n, expected: 67640000, cheapest: false, overcharge: null });
    expect(mill?.payment).toEqual({ txId: "L-7", amount: 67640000 });
    expect(mill?.arithmetic?.total).toBe(67640000);
    expect(mill?.arithmetic?.lines.map((l) => l.tinybars)).toEqual([50000000, 16240000, 1400000, 0]);
  });

  it("an accepted quote with no payment yet is accepted, not paid", () => {
    const unpaid = buildReceipts(input({ payments: [] }));
    expect(unpaid.find((r) => r.manufacturer.name === "mill.fabswarm.eth")?.verdict).toBe("accepted");
  });

  it("a payment for a different amount does not count as the quote being paid", () => {
    const wrong = input().payments.map((p) => (p.to === NAME_RECORDS[0]!.address ? { ...p, amount: 1 } : p));
    expect(buildReceipts(input({ payments: wrong })).find((r) => r.manufacturer.name === "mill.fabswarm.eth")?.verdict).toBe("accepted");
  });

  it("keeps the signature and the signer so anyone can re-verify the refusal", () => {
    expect(sim?.signature).toBe(SIGNATURE_SIM);
    expect(sim?.signer).toBe(CLIENT);
  });

  it("does not call a lone quote the cheapest", () => {
    const lone = buildReceipts(input({ quotes: quotesOf(job1).slice(1) }));
    expect(lone).toHaveLength(1);
    expect(lone[0]?.cheapest).toBe(false);
  });
});

describe("buildReceipts when the data is not all there", () => {
  it("uses the rate card version that reproduces the logged amount, even if the card changed since", () => {
    const changed: CardVersion[] = [
      { block: 1, card: SIM_CARD },
      { block: 2, card: { ...SIM_CARD, base: 99_000_000 } },
    ];
    const [sim] = buildReceipts(input({ history: { "sim.fabswarm.eth": changed, "mill.fabswarm.eth": [{ block: 1, card: MILL_CARD }] } }));
    expect(sim?.arithmetic?.block).toBe(1);
    expect(sim?.arithmetic?.total).toBe(38820000);
  });

  it("says so when no published card reproduces the logged amount", () => {
    const [sim] = buildReceipts(input({ history: { "sim.fabswarm.eth": [{ block: 1, card: { ...SIM_CARD, base: 1 } }] } }));
    expect(sim?.arithmetic).toBeNull();
    expect(sim?.note).toBe("no published rate card for sim.fabswarm.eth gives 0.3882 HBAR for this board");
  });

  it("says so when there is no rate card at all", () => {
    const [sim] = buildReceipts(input({ history: {} }));
    expect(sim?.arithmetic).toBeNull();
    expect(sim?.note).toBe("sim.fabswarm.eth has no rate card in the registry");
  });

  it("says so when the board's report is missing", () => {
    const [sim] = buildReceipts(input({ features: null }));
    expect(sim?.arithmetic).toBeNull();
    expect(sim?.note).toBe("the winning board's report could not be read, so the price cannot be recomputed here");
  });

  it("shows a malformed amount as sent and never calls it an overcharge", () => {
    const odd: BoardEvent = {
      seq: 99, type: "QuoteLog", jobId: 1, ts: T0,
      data: { jobId: 1, manufacturer: "sim.fabswarm.eth", ok: false, amount: "not-a-number", expected: 0, reasons: ["MALFORMED"], signer: CLIENT, ts: T0, signature: SIGNATURE_SIM },
    };
    const [r] = buildReceipts(input({ quotes: quotesOf([odd]) }));
    expect(r).toMatchObject({ verdict: "refused", quoted: null, quotedRaw: "not-a-number", overcharge: null, cheapest: false });
  });

  it("a quote under its own card is not an overcharge", () => {
    const low: BoardEvent = {
      seq: 99, type: "QuoteLog", jobId: 1, ts: T0,
      data: { jobId: 1, manufacturer: "mill.fabswarm.eth", ok: true, amount: "60000000", expected: 67640000, reasons: [], signer: CLIENT, ts: T0, signature: SIGNATURE_SIM },
    };
    expect(buildReceipts(input({ quotes: quotesOf([low]) }))[0]?.overcharge).toBeNull();
  });

  it("copes with a manufacturer the registry does not list", () => {
    const ghost: BoardEvent = {
      seq: 99, type: "QuoteLog", jobId: 1, ts: T0,
      data: { jobId: 1, manufacturer: "ghost.fabswarm.eth", ok: false, amount: "5", expected: 4, reasons: ["PAY_TO", "NEW_CODE"], signer: CLIENT, ts: T0, signature: SIGNATURE_SIM },
    };
    const [r] = buildReceipts(input({ quotes: quotesOf([ghost]) }));
    expect(r?.manufacturer).toMatchObject({ name: "ghost.fabswarm.eth", listed: false });
    expect(r?.payment).toBeNull();
    expect(r?.reasons.map((x) => x.code)).toEqual(["PAY_TO", "NEW_CODE"]);
    expect(r?.reasons[1]?.text).toBe("NEW_CODE");
  });

  it("returns nothing when there were no quotes", () => {
    expect(buildReceipts(input({ quotes: [] }))).toEqual([]);
  });

  it("works from the whole event log too: only this job's quotes are passed in", () => {
    expect(quotesOf(EVENTS, 1)).toHaveLength(2);
  });
});

describe("reasonText: what each of verifyQuote's reasons means", () => {
  it("explains every reason core can give", () => {
    for (const code of ["MALFORMED", "ASSET", "JOB", "LAYOUT_HASH", "REPORT_HASH", "REPORT_INVALID", "CARD_HASH", "CARD_STALE", "AMOUNT", "PAY_TO", "RULES"]) {
      expect(reasonText(code)).not.toBe(code);
    }
  });
  it("passes an unknown reason through unchanged", () => {
    expect(reasonText("SOMETHING_NEW")).toBe("SOMETHING_NEW");
  });
});

describe("quoteHeadline: the sentence over the receipts", () => {
  const receipts = buildReceipts(input());

  it("says the cheapest quote was refused and the honest one paid", () => {
    expect(quoteHeadline(receipts)).toBe(
      "sim.fabswarm.eth was the cheapest quote and was refused. mill.fabswarm.eth matched its rate card and was paid.",
    );
  });

  it("says an accepted quote has not been paid yet", () => {
    expect(quoteHeadline(buildReceipts(input({ payments: [] })))).toBe(
      "sim.fabswarm.eth was the cheapest quote and was refused. mill.fabswarm.eth matched its rate card and has not been paid yet.",
    );
  });

  it("does not say cheapest when the refused quote was not the lowest", () => {
    const [sim, mill] = receipts;
    const flipped = [{ ...sim!, cheapest: false }, mill!];
    expect(quoteHeadline(flipped)).toBe("sim.fabswarm.eth was refused. mill.fabswarm.eth matched its rate card and was paid.");
  });

  it("has nothing to say with no quotes", () => {
    expect(quoteHeadline([])).toBeNull();
  });
});

describe("latestRefusal: the newest refused quote across all jobs, for the front page", () => {
  it("finds the SIMULATED manufacturer's refusal in the fixtures", () => {
    expect(latestRefusal(EVENTS, book)).toMatchObject({
      jobId: 1,
      manufacturer: { name: "sim.fabswarm.eth", simulated: true },
      quoted: "54348000",
      expected: 38820000,
    });
  });
  it("is null when nothing was refused", () => {
    expect(latestRefusal(EVENTS.filter((e) => !(e.type === "QuoteLog" && e.data.ok === false)), book)).toBeNull();
    expect(latestRefusal([], book)).toBeNull();
  });
});

describe("buildReceipts with v2 cards: the order is priced as a fab prices it, and checked", () => {
  const log = (seq: number, manufacturer: string, ok: boolean, amount: string, expected: number, reasons: string[]): BoardEvent => ({
    seq, type: "QuoteLog", jobId: 1, ts: T0 + seq,
    data: { jobId: 1, manufacturer, ok, amount, expected, reasons, signer: CLIENT, ts: T0 + seq, signature: manufacturer.startsWith("sim") ? SIGNATURE_SIM : SIGNATURE_MILL },
  });
  const v2 = (events: BoardEvent[], over: Partial<ReceiptInput> = {}) =>
    buildReceipts(
      input({
        quotes: quotesOf(events),
        payments: [],
        history: { "sim.fabswarm.eth": [{ block: 1, card: JLC_STYLE_CARD }], "mill.fabswarm.eth": [{ block: 1, card: MILL_V2 }] },
        order: DEFAULT_ORDER,
        jobRules: MILL_RULES,
        mfrRules: { "sim.fabswarm.eth": JLC_STYLE_RULES, "mill.fabswarm.eth": MILL_RULES },
        ...over,
      }),
    );

  it("rebuilds each price from core's own lines: the fab's special offer, the mill's setup, milling and drilling", () => {
    const [sim, mill] = v2([log(1, "sim.fabswarm.eth", false, "56000000", 40_000_000, ["AMOUNT"]), log(2, "mill.fabswarm.eth", true, "97856000", 97_856_000, [])]);
    expect(sim!.verdict).toBe("refused");
    expect(sim!.arithmetic?.lines).toEqual([{ key: "offer", label: "special price", calc: "5 boards up to 102 x 102 mm", tinybars: 40_000_000 }]);
    expect(sim!.cheapest).toBe(true);
    expect(mill!.arithmetic?.total).toBe(97_856_000);
    expect(mill!.arithmetic?.lines.map((l) => [l.key, l.tinybars])).toEqual([["engineering", 60_000_000], ["board", 30_856_000], ["holes", 7_000_000]]);
    expect(mill!.issues).toEqual([]);
  });

  it("shows the order check: an ENIG order is an extra at the fab and impossible at the mill", () => {
    const order = { ...DEFAULT_ORDER, finish: "enig" as const };
    const receipts = v2([log(1, "sim.fabswarm.eth", false, "303800000", 217_000_000, ["AMOUNT"]), log(2, "mill.fabswarm.eth", false, "97856000", 0, ["RULES"])], { order });
    const by = (name: string) => receipts.find((r) => r.manufacturer.name === name);
    const [sim, mill] = [by("sim.fabswarm.eth"), by("mill.fabswarm.eth")]; // receipts are sorted by amount: look them up by name
    expect(sim!.issues).toEqual([{ code: "OPTION_FEE", severity: "extra", message: "ENIG finish costs extra" }]);
    expect(sim!.arithmetic?.lines.find((l) => l.key === "finish")).toMatchObject({ label: "ENIG finish", tinybars: 177_000_000 });
    expect(mill!.arithmetic).toBeNull();
    expect(mill!.reasons).toEqual([{ code: "RULES", text: "this manufacturer cannot make this order (its capability or its options)" }]);
  });

  it("without the draft or the job's rules a v2 price cannot be rebuilt, and the receipt says why", () => {
    const [mill] = v2([log(2, "mill.fabswarm.eth", true, "97856000", 97_856_000, [])], { order: null });
    expect(mill!.arithmetic).toBeNull();
    expect(mill!.note).toMatch(/draft or rules file could not be read/);
  });
});

describe("noQuotesMessage: the Quote check's empty state follows the job's state", () => {
  it("a printed job does not promise quotes 'once the job is finalized': its verdicts were logged elsewhere", () => {
    for (const state of ["Printing", "Done"]) {
      const m = noQuotesMessage(state);
      expect(m.title).toBe("No quote verdicts on this API");
      expect(m.text).not.toMatch(/once the job is finalized/i);
      expect(m.text).toMatch(/another copy of the market API/);
    }
  });
  it("refunded, finalized and open jobs each say what is true for them", () => {
    expect(noQuotesMessage("Refunded").text).toMatch(/bounty went back to the client/);
    expect(noQuotesMessage("Finalized").text).toMatch(/The job is finalized/);
    for (const state of ["Commit", "Reveal", "Scoring"]) expect(noQuotesMessage(state).text).toMatch(/Once the job is finalized/);
  });
});

describe("applyX402: an x402 print is paid before the print, recorded on the board's PrintStarted (job 7, ISS-009)", () => {
  const MILL = "0x843c5e9052b5e05db890c54a4be0ed15c41ebe2a";
  const SIM = "0x5d0478aba6621e8fd80830c1f9c3e15a108efe36";
  const r = (over: Record<string, unknown>) =>
    ({ manufacturer: { kind: "name", address: MILL, name: "mill.fabswarm.eth", label: "mill.fabswarm.eth", role: "manufacturer", listed: true, simulated: false }, verdict: "accepted", quoted: 69638000n, payment: null, escrow: null, cheapest: false, ...over }) as unknown as Parameters<typeof applyX402>[0][number];
  const X402 = "0.0.9185802@1796501317.877334868";
  const started = (ref: string, manufacturer = MILL) => [{ type: "PrintStarted", manufacturer, ref }, { type: "PrintDone", manufacturer, ref: `0x${"30".repeat(32)}` }];

  it("an accepted quote whose manufacturer started the print with a Hedera transaction id is paid, linked to it", () => {
    const [out] = applyX402([r({})], started(X402));
    expect(out).toMatchObject({ verdict: "paid", x402: true, payment: { txId: X402, amount: 69638000 } });
    expect(quoteHeadline([out!])).toBe("mill.fabswarm.eth matched its rate card and was paid with x402, settled before the print.");
  });

  it("leaves alone: a 0x reference (escrow lock or native transfer), a refused quote, another manufacturer, a quote already paid or escrowed", () => {
    expect(applyX402([r({})], started(`0x${"60".repeat(32)}`))[0]!.verdict).toBe("accepted");
    expect(applyX402([r({ verdict: "refused" })], started(X402))[0]!.verdict).toBe("refused");
    expect(applyX402([r({})], started(X402, SIM))[0]!.verdict).toBe("accepted");
    expect(applyX402([r({ payment: { txId: "L-1", amount: 1 } })], started(X402))[0]!.x402).toBeUndefined();
    expect(applyX402([r({ escrow: { lockId: 4, state: "Delivered" } })], started(X402))[0]!.verdict).toBe("accepted");
  });
});
