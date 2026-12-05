import { describe, expect, test } from "vitest";
import { effectivePrice, ratingAverage } from "../src/index.ts";

const s = (count: number, weight: bigint, weightedSum: bigint) => ({ count, sum: 0, weight, weightedSum });

describe("rating against price", () => {
  test("unrated is neutral; the bounty-weighted average moves the effective price by at most 10% either way", () => {
    expect(ratingAverage(null)).toBeNull();
    expect(ratingAverage(s(0, 0n, 0n))).toBeNull();
    expect(effectivePrice(100, null)).toBe(100);
    expect(effectivePrice(100, s(1, 10n, 50n))).toBeCloseTo(90); // 5 stars
    expect(effectivePrice(100, s(1, 10n, 10n))).toBeCloseTo(110); // 1 star
    expect(ratingAverage(s(2, 400n, 1600n))).toBe(4); // (1*100 + 5*300) / 400
  });

  test("a well-rated manufacturer can beat a slightly cheaper unrated one, not a much cheaper one", () => {
    const fiveStars = s(3, 900n, 4500n);
    expect(effectivePrice(105, fiveStars)).toBeLessThan(effectivePrice(100, null));
    expect(effectivePrice(120, fiveStars)).toBeGreaterThan(effectivePrice(100, null));
  });
});
