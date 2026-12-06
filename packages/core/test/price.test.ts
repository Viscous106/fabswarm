import { describe, expect, test } from "vitest";
import { OPTION_KEYS, optionLabel, price, priceLines, type OptionKey, type PriceContext } from "../src/price.ts";
import {
  DEFAULT_ORDER, ETESTS, FINISHES, MARKS, MASKS, OUTLINE_TOLS, RateCard as RateCardSchema, SILKS, TGS, THICKNESSES, VIAS,
  type Features, type Order, type RateCard,
} from "../src/schemas.ts";
import { JLC_STYLE_CARD, MILL_CARD, MILL_RULES } from "../src/cards.ts";

// HLD section 9.4 demo numbers (all tinybars)
const mill: RateCard = { v: 1, base: 50_000_000, perCm2: 2_000_000, perHole: 100_000, perExtraLayer: 30_000_000 };
const sim: RateCard = { v: 1, base: 30_000_000, perCm2: 1_000_000, perHole: 50_000, perExtraLayer: 30_000_000 };
const board: Features = { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 };

describe("price, v1 card", () => {
  test("mill card on the demo board is 67,640,000 tinybars with its breakdown", () => {
    expect(price(mill, board)).toEqual({
      total: 67_640_000,
      breakdown: { base: 50_000_000, area: 16_240_000, holes: 1_400_000, extraLayers: 0 },
    });
  });

  test("sim card on the demo board is 38,820,000 tinybars", () => {
    expect(price(sim, board).total).toBe(38_820_000);
  });

  test("the area term rounds up to a whole tinybar", () => {
    const card: RateCard = { v: 1, base: 0, perCm2: 1, perHole: 0, perExtraLayer: 0 };
    expect(price(card, { ...board, areaMm2: 1 }).breakdown.area).toBe(1);
  });

  test("a second copper layer adds perExtraLayer once", () => {
    expect(price(mill, { ...board, layers: 2 }).total).toBe(67_640_000 + 30_000_000);
  });

  test("throws instead of losing precision on unsafe arithmetic", () => {
    const huge: RateCard = { v: 1, base: 0, perCm2: Number.MAX_SAFE_INTEGER, perHole: 0, perExtraLayer: 0 };
    expect(() => price(huge, board)).toThrow(/unsafe/);
  });

  test("the receipt lines add up to the total", () => {
    expect(priceLines(mill, board).reduce((s, l) => s + l.tinybars, 0)).toBe(67_640_000);
  });
});

// A board of w x h mm with a 1-layer, 0.8 mm-drill job unless stated.
const sq = (w: number, h = w, holes = 0): Features => ({ areaMm2: w * h, width: w * 100, height: h * 100, holes, layers: 2 });
const ctx = (order: Partial<Order> = {}, minDrill = 30): PriceContext => ({
  order: { ...DEFAULT_ORDER, finish: "hasl", mask: "green", ...order },
  rules: { ...MILL_RULES, layers: 2, minDrill },
});
const usd = (t: number) => t / 10_000_000;

describe("price, v2 card priced like JLCPCB (USD = tinybars / 10,000,000)", () => {
  test("the reference cards are valid v2 rate cards", () => {
    expect(RateCardSchema.safeParse(JLC_STYLE_CARD).success).toBe(true);
    expect(RateCardSchema.safeParse(MILL_CARD).success).toBe(true);
  });

  // Each row: board size, quantity, the web price JLCPCB showed on 2 Dec 2026, what the card gives.
  test.each([
    [100, 5, 4.0, 4.0],
    [100, 10, 5.0, 5.0],
    [100, 20, 23.3, 23.3],
    [100, 50, 48.1, 48.1],
    [100, 100, 85.4, 85.4],
    [100, 200, 160.0, 160.0],
    [100, 500, 383.8, 383.8],
    [150, 5, 14.9, 14.8563],
    [200, 5, 23.3, 23.3],
  ])("%i x %i mm x %i boards: JLCPCB showed $%f, the card gives $%f", (mm, qty, _observed, expected) => {
    expect(usd(price(JLC_STYLE_CARD, sq(mm), ctx({ qty })).total)).toBeCloseTo(expected, 4);
  });

  test("the special offer covers boards up to 102 x 102 mm either way round, and only the listed quantities", () => {
    expect(price(JLC_STYLE_CARD, sq(102), ctx()).breakdown.offer).toBe(40_000_000);
    expect(price(JLC_STYLE_CARD, sq(103), ctx()).breakdown.offer).toBe(0);
    expect(price(JLC_STYLE_CARD, sq(30, 102), ctx()).breakdown.offer).toBe(40_000_000);
    expect(price(JLC_STYLE_CARD, sq(50), ctx({ qty: 15 })).breakdown.offer).toBe(0);
  });

  test("options add their fee; an option that does not keep the offer moves the order to the tier price", () => {
    const enig = price(JLC_STYLE_CARD, sq(100), ctx({ finish: "enig" }));
    expect(usd(enig.total)).toBeCloseTo(4 + 17.7, 6);
    expect(enig.breakdown.offer).toBe(40_000_000);
    const thick = price(JLC_STYLE_CARD, sq(100), ctx({ thickness: 200 }));
    expect(thick.breakdown.offer).toBe(0);
    expect(usd(thick.total)).toBeCloseTo(4 + 0.05 * 96.5 + 29, 6); // engineering + area + the 2.0 mm fee
    expect(usd(price(JLC_STYLE_CARD, sq(100), ctx({ copper: 2, finish: "hasl-lf" })).total)).toBeCloseTo(4 + 36.4 + 1.3, 6);
  });

  test("small holes cost extra when the job allows them, whatever the file contains (the declared spec)", () => {
    expect(price(JLC_STYLE_CARD, sq(100), ctx({}, 25)).breakdown.smallDrill).toBe(173_700_000);
    expect(price(JLC_STYLE_CARD, sq(100), ctx({}, 30)).breakdown.smallDrill).toBe(0);
  });

  test("the mill: setup per order, milling by area, drilling by hole, bare boards only", () => {
    const p = price(MILL_CARD, { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 }, { order: DEFAULT_ORDER, rules: MILL_RULES });
    expect(p.breakdown).toMatchObject({ offer: 0, engineering: 60_000_000, board: 30_856_000, holes: 7_000_000 });
    expect(p.total).toBe(97_856_000);
    // the demo's cheater: a JLC-style card prices the same order at the $4 offer, x1.4 = 0.56 HBAR, still below the mill
    expect(price(JLC_STYLE_CARD, { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 }, { order: DEFAULT_ORDER, rules: MILL_RULES }).total * 1.4).toBeLessThan(p.total);
  });

  test("the board fee rounds up to a whole tinybar and is exact for large orders", () => {
    const card = { ...MILL_CARD, tiers: [{ minQty: 1, engineering: 0, perM2: 1 }], perHole: 0 };
    expect(price(card, sq(10), { order: DEFAULT_ORDER, rules: MILL_RULES }).breakdown.board).toBe(1); // 500 mm2 * 1 / 1e6 -> 1
    // 0.36 m2 x 100,000 boards: areaMm2 * qty * perM2 = 2.7e19, past 2^53 before the division by 1e6
    const big = price(JLC_STYLE_CARD, sq(600), ctx({ qty: 100_000 }));
    expect(Number.isSafeInteger(big.total)).toBe(true);
    expect(big.breakdown.board).toBe(26_856_000_000_000); // 36,000 m2 x 746,000,000 tinybars per m2
  });

  test("an option the card does not offer cannot be priced (checkOrder rejects the order first)", () => {
    expect(() => price(MILL_CARD, sq(50), ctx({ finish: "enig" }))).toThrow(/not offered/);
  });

  test("a v2 card needs the order and the job's rules", () => {
    // @ts-expect-error the overloads refuse this at compile time; this checks the run-time guard behind them
    expect(() => price(JLC_STYLE_CARD, sq(50))).toThrow(/order/);
  });

  test("the receipt lines add up to the total and explain each part", () => {
    for (const [card, f, c] of [
      [JLC_STYLE_CARD, sq(150), ctx({ finish: "enig" }, 25)],
      [JLC_STYLE_CARD, sq(100), ctx()],
      [MILL_CARD, { ...sq(34, 24, 14), layers: 1 }, { order: DEFAULT_ORDER, rules: MILL_RULES }],
    ] as const) {
      const lines = priceLines(card, f, c);
      expect(lines.reduce((s, l) => s + l.tinybars, 0)).toBe(price(card, f, c).total);
      expect(lines.every((l) => l.label.length > 0 && l.detail.length > 0)).toBe(true);
    }
    expect(priceLines(JLC_STYLE_CARD, sq(150), ctx()).find((l) => l.key === "engineering")?.detail).toMatch(/larger than 102 x 102 mm/);
  });
});

// Pinned before the optional order fields (silk, tg, via, etest, outlineTol, mark) were added: an order that sets none of
// them must price exactly as before, with the same breakdown keys in the same order (the quote header carries them).
describe("price: orders that set no optional field keep today's exact price and breakdown", () => {
  const demo: Features = { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 };
  const dflt: PriceContext = { order: DEFAULT_ORDER, rules: MILL_RULES };
  test.each([
    ["the mill, demo board, default order", MILL_CARD, demo, dflt,
      '{"total":97856000,"breakdown":{"offer":0,"engineering":60000000,"board":30856000,"thickness":0,"copper":0,"finish":0,"mask":0,"smallDrill":0,"holes":7000000,"extraLayers":0}}'],
    ["the sim card, demo board, default order", JLC_STYLE_CARD, demo, dflt,
      '{"total":40000000,"breakdown":{"offer":40000000,"engineering":0,"board":0,"thickness":0,"copper":0,"finish":0,"mask":0,"smallDrill":0,"holes":0,"extraLayers":0}}'],
    ["the sim card, 150 mm ENIG with small holes", JLC_STYLE_CARD, sq(150), ctx({ finish: "enig" }, 25),
      '{"total":499262500,"breakdown":{"offer":0,"engineering":40000000,"board":108562500,"thickness":0,"copper":0,"finish":177000000,"mask":0,"smallDrill":173700000,"holes":0,"extraLayers":0}}'],
  ] as const)("%s", (_name, card, f, c, literal) => {
    expect(JSON.stringify(price(card, f, c))).toBe(literal);
  });
});

describe("price: the optional order-form fields", () => {
  const fee = (f: number, offer = true) => ({ fee: f, offer });
  const card: RateCard = {
    ...JLC_STYLE_CARD,
    options: {
      ...JLC_STYLE_CARD.options,
      silk: { white: fee(0), black: fee(0) },
      tg: { "130": fee(0), "150": fee(50_000_000, false) },
      via: { tented: fee(0), "epoxy-filled": fee(300_000_000, false) },
      etest: { "flying-probe": fee(0) },
      outlineTol: { "20": fee(0), "10": fee(100_000_000) },
      mark: { remove: fee(15_000_000), barcode: fee(20_000_000) },
    },
  };

  test("a field set adds its breakdown key (even at no fee) and its fee; a field left out adds neither", () => {
    const old = price(card, sq(50), ctx());
    expect(Object.keys(old.breakdown)).toEqual(["offer", "engineering", "board", "thickness", "copper", "finish", "mask", "smallDrill", "holes", "extraLayers"]);
    const white = price(card, sq(50), ctx({ silk: "white" }));
    expect(white.breakdown.silk).toBe(0);
    expect(white.total).toBe(old.total);
    const marked = price(card, sq(50), ctx({ mark: "remove" }));
    expect(marked.breakdown.mark).toBe(15_000_000);
    expect(marked.total).toBe(old.total + 15_000_000);
    expect(priceLines(card, sq(50), ctx({ mark: "remove" })).find((l) => l.key === "mark")).toEqual({ key: "mark", label: "order number removed", detail: "option", tinybars: 15_000_000 });
  });

  test("a new option that does not keep the offer moves the order to the tier price, and says why", () => {
    const p = price(card, sq(50), ctx({ tg: 150 }));
    expect(p.breakdown.offer).toBe(0);
    expect(p.breakdown.tg).toBe(50_000_000);
    expect(priceLines(card, sq(50), ctx({ tg: 150 })).find((l) => l.key === "engineering")?.detail).toMatch(/TG150-160 material is not covered by the offer/);
  });

  test("every field set gives 16 breakdown keys, the quote check's limit, and the lines add up", () => {
    const all = ctx({ silk: "black", tg: 130, via: "tented", etest: "flying-probe", outlineTol: 10, mark: "barcode" });
    const p = price(card, sq(50), all);
    expect(Object.keys(p.breakdown)).toHaveLength(16);
    expect(priceLines(card, sq(50), all).reduce((s, l) => s + l.tinybars, 0)).toBe(p.total);
  });

  test("a set field the card does not offer cannot be priced", () => {
    expect(() => price(MILL_CARD, sq(50), { order: { ...DEFAULT_ORDER, silk: "white" }, rules: MILL_RULES })).toThrow(/white silkscreen is not offered/);
  });

  test("optionLabel names every value of every option", () => {
    const lists = { thickness: THICKNESSES, copper: [1, 2], finish: FINISHES, mask: MASKS, silk: SILKS, tg: TGS, via: VIAS, etest: ETESTS, outlineTol: OUTLINE_TOLS, mark: MARKS } as const;
    expect(Object.keys(lists)).toEqual([...OPTION_KEYS]);
    const labels = Object.entries(lists).flatMap(([k, vs]) => vs.map((v) => optionLabel(k as OptionKey, String(v))));
    expect(new Set(labels).size).toBe(labels.length);
    expect(optionLabel("mask", "matte-black")).toBe("matte black solder mask");
    expect(optionLabel("finish", "immersion-silver")).toBe("immersion silver finish");
    expect(optionLabel("tg", "150")).toBe("TG150-160 material");
    expect(optionLabel("outlineTol", "20")).toBe("outline tolerance +-0.2 mm");
  });
});
