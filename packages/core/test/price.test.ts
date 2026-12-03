import { describe, expect, test } from "vitest";
import { price } from "../src/price.ts";
import type { Features, RateCard } from "../src/schemas.ts";

// HLD §9.4 demo numbers (all tinybars)
const mill: RateCard = { v: 1, base: 50_000_000, perCm2: 2_000_000, perHole: 100_000, perExtraLayer: 30_000_000 };
const sim: RateCard = { v: 1, base: 30_000_000, perCm2: 1_000_000, perHole: 50_000, perExtraLayer: 30_000_000 };
const board: Features = { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 };

describe("price", () => {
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
});
