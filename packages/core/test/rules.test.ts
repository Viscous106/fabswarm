import { describe, expect, test } from "vitest";
import { canMake, mergeRules } from "../src/rules.ts";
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

describe("canMake: can a manufacturer with these capabilities make a board built to the job's rules?", () => {
  test("yes when the job is exactly as strict as the machine, or stricter", () => {
    expect(canMake(a1, a1)).toBe(true);
    expect(canMake({ ...a1, minTrack: 50, minClearance: 45, minDrill: 90, edgeClearance: 120, maxWidth: 9000, maxHeight: 7000 }, a1)).toBe(true);
  });

  test("no when any single minimum is looser than the machine can cut", () => {
    for (const k of ["minTrack", "minClearance", "minDrill", "edgeClearance"] as const) expect(canMake({ ...a1, [k]: a1[k] - 1 }, a1), k).toBe(false);
  });

  test("no when the job's board is bigger than the machine's bed, or needs more layers", () => {
    expect(canMake({ ...a1, maxWidth: a1.maxWidth + 1 }, a1)).toBe(false);
    expect(canMake({ ...a1, maxHeight: a1.maxHeight + 1 }, a1)).toBe(false);
    expect(canMake({ ...a1, layers: 2 }, a1)).toBe(false);
    expect(canMake(a1, { ...a1, layers: 2 })).toBe(true);
  });
});

describe("mergeRules with a declared spec (the draft's optional limits)", () => {
  test("left out, the job takes the strictest of the manufacturers, exactly as before", () => {
    expect(mergeRules([a1, wider], { maxWidth: 6000, maxHeight: 4000 })).toEqual({
      v: 1, layers: 1, minTrack: 50, minClearance: 40, minDrill: 80, edgeClearance: 120, maxWidth: 6000, maxHeight: 4000,
    });
  });

  test("a declared layers, minTrack, minClearance or minDrill replaces the merged value, finer or coarser", () => {
    const r = mergeRules([a1, wider], { maxWidth: 6000, maxHeight: 4000, layers: 2, minTrack: 15, minClearance: 60, minDrill: 30 });
    expect(r).toEqual({ v: 1, layers: 2, minTrack: 15, minClearance: 60, minDrill: 30, edgeClearance: 120, maxWidth: 6000, maxHeight: 4000 });
    // a spec finer than a machine makes is a job that machine cannot make: it refuses with the reason
    expect(canMake(r, a1)).toBe(false);
  });

  test("each declared field overrides only itself", () => {
    expect(mergeRules([a1, wider], { ...noLimit, minDrill: 100 })).toMatchObject({ layers: 1, minTrack: 50, minClearance: 40, minDrill: 100 });
    expect(mergeRules([a1, wider], { ...noLimit, layers: 2 })).toMatchObject({ layers: 2, minTrack: 50, minClearance: 40, minDrill: 80 });
  });
});
