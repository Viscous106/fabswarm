import { describe, expect, test } from "vitest";
import { checkOrder, rejects, type OrderCheckInput } from "../src/order.ts";
import { DEFAULT_ORDER, type Features } from "../src/schemas.ts";
import { JLC_STYLE_RULES, JLC_STYLE_CARD, MILL_CARD, MILL_RULES } from "../src/cards.ts";

const board: Features = { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 };
const codes = (i: OrderCheckInput) => checkOrder(i).map((x) => `${x.severity}:${x.code}`);
const mill = (over: Partial<OrderCheckInput> = {}): OrderCheckInput => ({ card: MILL_CARD, features: board, order: DEFAULT_ORDER, jobRules: MILL_RULES, mfrRules: MILL_RULES, ...over });
const fab = (over: Partial<OrderCheckInput> = {}): OrderCheckInput => ({ card: JLC_STYLE_CARD, features: board, order: DEFAULT_ORDER, jobRules: MILL_RULES, mfrRules: JLC_STYLE_RULES, ...over });

describe("checkOrder: rejected outright, like a fab cancels files beyond its capability", () => {
  test("a standard order the machine can make has no issues", () => {
    expect(checkOrder(mill())).toEqual([]);
    expect(checkOrder(fab())).toEqual([]);
  });

  test("job rules finer than the machine (track, clearance, drill, edge, layers, size) are named one by one", () => {
    const r = checkOrder(mill({ jobRules: { ...MILL_RULES, minTrack: 20, minDrill: 50, layers: 2 } }));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ code: "CAPABILITY", severity: "reject" });
    expect(r[0]!.message).toMatch(/track 0.20 mm \(makes 0.40\).*drill 0.50 mm \(makes 0.80\).*2 layers \(makes 1\)/);
  });

  test("a board with more copper layers than the machine makes", () => {
    expect(codes(mill({ features: { ...board, layers: 2 } }))).toContain("reject:LAYERS");
  });

  test("board size outside the limits, accepted either way round", () => {
    expect(codes(fab({ features: { ...board, width: 250, height: 2000 } }))).toContain("reject:SIZE_MIN");
    expect(codes(mill({ features: { ...board, width: 7000, height: 9500 } }))).toEqual([]); // fits rotated
    expect(codes(mill({ features: { ...board, width: 11000, height: 3000 } }))).toContain("reject:SIZE_MAX");
  });

  test("the mill takes the small boards that win: down to 5 x 5 mm, either way round", () => {
    // pin header + 1206 side by side, the tightest winning layout of the demo draft: 9.9 x 13.8 mm
    expect(codes(mill({ features: { ...board, width: 990, height: 1380 } }))).toEqual([]);
    expect(codes(mill({ features: { ...board, width: 620, height: 1380 } }))).toEqual([]); // one pin header alone
    expect(codes(mill({ features: { ...board, width: 500, height: 500 } }))).toEqual([]);
    expect(codes(mill({ features: { ...board, width: 499, height: 1380 } }))).toContain("reject:SIZE_MIN");
    expect(codes(mill({ features: { ...board, width: 1380, height: 499 } }))).toContain("reject:SIZE_MIN");
  });

  test("more boards than the manufacturer takes per order", () => {
    expect(codes(mill({ order: { ...DEFAULT_ORDER, qty: 11 } }))).toEqual(["reject:QTY_MAX"]);
  });

  test("an option that is not on the card: the mill makes bare copper only", () => {
    const r = checkOrder(mill({ order: { ...DEFAULT_ORDER, finish: "enig", mask: "green" } }));
    expect(r.map((x) => x.code)).toEqual(["OPTION", "OPTION"]);
    expect(r.map((x) => x.message)).toEqual(["ENIG finish is not offered", "green solder mask is not offered"]);
  });
});

describe("checkOrder: allowed at extra cost, like a fab's advanced options", () => {
  test("options with a fee and small holes are listed as extras, not rejects", () => {
    const r = checkOrder(fab({ order: { ...DEFAULT_ORDER, finish: "enig", copper: 2 }, jobRules: { ...MILL_RULES, minDrill: 20, layers: 2 }, mfrRules: JLC_STYLE_RULES }));
    expect(rejects(r)).toEqual([]);
    expect(r.map((x) => `${x.severity}:${x.code}`)).toEqual(["extra:OPTION_FEE", "extra:OPTION_FEE", "extra:SMALL_DRILL"]);
  });

  test("when the special offer does not apply, the reason is given", () => {
    const r = checkOrder(fab({ order: { ...DEFAULT_ORDER, qty: 20 } }));
    expect(r).toEqual([{ code: "NO_OFFER", severity: "extra", message: "no special price: the offer is for 5 or 10 boards, not 20" }]);
  });

  test("a v1 card only checks capability", () => {
    const v1 = { v: 1, base: 1, perCm2: 1, perHole: 1, perExtraLayer: 1 } as const;
    expect(checkOrder(mill({ card: v1, order: { ...DEFAULT_ORDER, finish: "enig", qty: 999 } }))).toEqual([]);
  });
});

describe("checkOrder: the optional order-form fields (silk, tg, via, etest, outlineTol, mark)", () => {
  const set = { silk: "white", tg: 150, via: "tented", etest: "flying-probe", outlineTol: 10, mark: "remove" } as const;

  test("left out, they add no issue (the manufacturer's standard)", () => {
    expect(checkOrder(mill())).toEqual([]);
    expect(checkOrder(fab({ order: { ...DEFAULT_ORDER, mask: "green" } }))).toEqual([]);
  });

  test("set on a card without that group, each is rejected as not offered, one by one", () => {
    for (const [k, v] of Object.entries(set)) {
      const r = checkOrder(mill({ order: { ...DEFAULT_ORDER, [k]: v } }));
      expect(r, k).toHaveLength(1);
      expect(r[0], k).toMatchObject({ code: "OPTION", severity: "reject" });
      expect(r[0]!.message, k).toMatch(/is not offered$/);
    }
    expect(checkOrder(mill({ order: { ...DEFAULT_ORDER, tg: 150 } }))[0]!.message).toBe("TG150-160 material is not offered");
    expect(checkOrder(mill({ order: { ...DEFAULT_ORDER, mark: "remove" } }))[0]!.message).toBe("order number removed is not offered");
  });

  test("a value missing from a group the card does list is not offered either", () => {
    const card = { ...JLC_STYLE_CARD, options: { ...JLC_STYLE_CARD.options, tg: { "130": { fee: 0, offer: true } } } };
    expect(codes(fab({ card, order: { ...DEFAULT_ORDER, tg: 130 } }))).toEqual([]);
    expect(codes(fab({ card, order: { ...DEFAULT_ORDER, tg: 170 } }))).toEqual(["reject:OPTION"]);
  });

  test("a paid option is allowed with a surcharge", () => {
    const card = { ...JLC_STYLE_CARD, options: { ...JLC_STYLE_CARD.options, tg: { "150": { fee: 50_000_000, offer: false } } } };
    const r = checkOrder(fab({ card, order: { ...DEFAULT_ORDER, tg: 150 } }));
    expect(r.map((x) => `${x.severity}:${x.code}`)).toEqual(["extra:OPTION_FEE", "extra:NO_OFFER"]);
    expect(r[0]!.message).toBe("TG150-160 material costs extra");
    expect(r[1]!.message).toMatch(/TG150-160 material is not covered by the offer/);
  });

  test("a v1 card has no order form: any optional field set is rejected, the rest is checked as before", () => {
    const v1 = { v: 1 as const, base: 50_000_000, perCm2: 2_000_000, perHole: 100_000, perExtraLayer: 30_000_000 };
    expect(checkOrder(mill({ card: v1 }))).toEqual([]);
    const r = checkOrder(mill({ card: v1, order: { ...DEFAULT_ORDER, silk: "white", outlineTol: 10 } }));
    expect(r).toEqual([
      { code: "OPTION", severity: "reject", message: "white silkscreen is not offered: this card has no order form" },
      { code: "OPTION", severity: "reject", message: "outline tolerance +-0.1 mm is not offered: this card has no order form" },
    ]);
  });
});
