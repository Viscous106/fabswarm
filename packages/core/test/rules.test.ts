import { describe, expect, test } from "vitest";
import { mergeRules } from "../src/rules.ts";
import type { Rules } from "../src/schemas.ts";

const a1: Rules = { v: 1, layers: 1, minTrack: 40, minClearance: 40, minDrill: 80, edgeClearance: 100, maxWidth: 10000, maxHeight: 7500 };
const wider: Rules = { v: 1, layers: 2, minTrack: 50, minClearance: 30, minDrill: 60, edgeClearance: 120, maxWidth: 8000, maxHeight: 9000 };
const noLimit = { maxWidth: 20000, maxHeight: 20000 };

describe("mergeRules", () => {
  test("takes the largest of each minimum", () => {
    const r = mergeRules([a1, wider], noLimit);
    expect([r.minTrack, r.minClearance, r.minDrill, r.edgeClearance]).toEqual([50, 40, 80, 120]);
  });

  test("takes the smallest size maximum, including the draft limits", () => {
    expect(mergeRules([a1, wider], noLimit)).toMatchObject({ maxWidth: 8000, maxHeight: 7500 });
    expect(mergeRules([a1], { maxWidth: 6000, maxHeight: 4000 })).toMatchObject({ maxWidth: 6000, maxHeight: 4000 });
  });

  test("takes the smallest layer count", () => {
    expect(mergeRules([a1, wider], noLimit).layers).toBe(1);
  });

  test("returns a v1 rules object", () => {
    expect(mergeRules([a1], noLimit).v).toBe(1);
  });

  test("throws when no manufacturer is given", () => {
    expect(() => mergeRules([], noLimit)).toThrow(/no manufacturers/);
  });
});
