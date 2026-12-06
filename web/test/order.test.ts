import { DEFAULT_ORDER } from "@fabswarm/core";
import { describe, expect, it } from "vitest";
import { describeOrder, describeSpec, NO_SPEC } from "../lib/order.ts";

describe("describeOrder", () => {
  it("reads the five required fields as before", () => {
    expect(describeOrder(DEFAULT_ORDER)).toBe("5 boards, 1.6 mm, 1 oz copper, bare copper (no finish), no solder mask");
  });

  it("appends the optional fields that are set, in the form's order", () => {
    const o = { ...DEFAULT_ORDER, mark: "remove", silk: "white", tg: 150, via: "plugged", etest: "fixture", outlineTol: 10 } as const;
    expect(describeOrder(o)).toBe(
      "5 boards, 1.6 mm, 1 oz copper, bare copper (no finish), no solder mask, white silkscreen, TG150-160 material, plugged vias, fixture e-test, outline tolerance +-0.1 mm, order number removed",
    );
  });

  it("names the new finishes and mask colours", () => {
    expect(describeOrder({ ...DEFAULT_ORDER, finish: "hard-gold", mask: "matte-green" })).toContain("hard gold finish, matte green solder mask");
  });
});

describe("describeSpec", () => {
  it("says what the job takes when the draft declares no spec", () => {
    expect(describeSpec({ maxWidth: 6000, maxHeight: 4000 })).toBe(NO_SPEC);
  });
  it("lists the declared limits", () => {
    expect(describeSpec({ maxWidth: 6000, maxHeight: 4000, layers: 2, minTrack: 15, minClearance: 15, minDrill: 30 })).toBe("2 layers, min track 0.15 mm, min spacing 0.15 mm, min hole 0.3 mm");
  });
});
