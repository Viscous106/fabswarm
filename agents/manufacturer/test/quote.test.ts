import { describe, expect, test } from "vitest";
import { DEFAULT_ORDER, hashJson, JLC_STYLE_CARD, MILL_CARD, MILL_RULES, price, QuoteRequirements, type RateCard, type Report } from "@fabswarm/core";
import { buildQuote, type QuoteInput } from "../src/quote.ts";

const H = (b: string) => `0x${b.repeat(32)}` as const;
const mill: RateCard = { v: 1, base: 50_000_000, perCm2: 2_000_000, perHole: 100_000, perExtraLayer: 30_000_000 };
const sim: RateCard = { v: 1, base: 30_000_000, perCm2: 1_000_000, perHole: 50_000, perExtraLayer: 30_000_000 };
const report = { features: { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 } } as Report;
const input = (over: Partial<QuoteInput> = {}): QuoteInput => ({
  jobId: 7, layoutHash: H("11"), reportHash: H("22"), report, card: mill, cardBlock: 3, payTo: "0x00000000000000000000000000000000000000a1", cheat: 1, network: "local", asset: "HBAR",
  order: DEFAULT_ORDER, jobRules: MILL_RULES, ...over,
});

describe("buildQuote", () => {
  test("the honest mill quotes exactly its rate card on the demo board", () => {
    const q = buildQuote(input());
    expect(q.amount).toBe("67640000");
    expect(q.extra).toEqual({ jobId: 7, layoutHash: H("11"), reportHash: H("22"), rateCardHash: hashJson(mill), rateCardBlock: 3, breakdown: price(mill, report.features).breakdown });
    expect(QuoteRequirements.safeParse(q).success).toBe(true);
  });

  test("the cheating sim charges x1.4 over its own card but still publishes the honest breakdown", () => {
    const q = buildQuote(input({ card: sim, cheat: 1.4 }));
    expect(q.amount).toBe("54348000");
    expect(q.extra.breakdown).toEqual(price(sim, report.features).breakdown);
    expect(Object.values(q.extra.breakdown).reduce((a, b) => a + b, 0)).toBe(38_820_000);
  });

  test("the same inputs give a deep-equal quote: no time, no randomness", () => {
    expect(buildQuote(input())).toEqual(buildQuote(input()));
  });

  test("the amount is a whole number of tinybars for any cheat factor", () => {
    for (const cheat of [1, 1.4, 1.333333, 0.5]) expect(buildQuote(input({ cheat })).amount).toMatch(/^(0|[1-9][0-9]*)$/);
  });

  test("a cheat factor that is not a positive finite number is refused", () => {
    for (const cheat of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => buildQuote(input({ cheat }))).toThrow(/cheat/);
  });

  test("a v2 card prices the draft's order: the mill for 5 bare boards", () => {
    const q = buildQuote(input({ card: MILL_CARD }));
    expect(q.amount).toBe("97856000");
    expect(q.extra.breakdown).toMatchObject({ engineering: 60_000_000, board: 30_856_000, holes: 7_000_000 });
    expect(QuoteRequirements.safeParse(q).success).toBe(true);
  });

  test("a v2 card prices a different order differently: 10 ENIG boards from the JLC-style fab", () => {
    const order = { ...DEFAULT_ORDER, qty: 10, finish: "enig" as const };
    const q = buildQuote(input({ card: JLC_STYLE_CARD, order }));
    expect(q.amount).toBe(String(50_000_000 + 177_000_000)); // the $5 offer for 10 + the $17.70 ENIG fee
    expect(q.extra.breakdown).toEqual(price(JLC_STYLE_CARD, report.features, { order, rules: MILL_RULES }).breakdown);
  });
});
