import { describe, expect, test } from "vitest";
import { z } from "zod";
import { canonicalize } from "../src/canonical.ts";
import { JLC_STYLE_CARD, MILL_CARD } from "../src/cards.ts";
import {
  DEFAULT_ORDER, Draft, ETESTS, FINISHES, LIBRARY_FOOTPRINTS, LIBRARY_PADS, MARKS, MASKS, Order, OUTLINE_TOLS, RateCard, Report, Rules,
  SILKS, TGS, VIAS,
} from "../src/schemas.ts";

const hld91 = {
  v: 1,
  title: "Sensor breakout",
  library: `0x${"ab".repeat(32)}`,
  parts: [
    { ref: "J1", fp: "PinHeader_1x04_P2.54" },
    { ref: "R1", fp: "R_1206" },
    { ref: "D1", fp: "LED_1206" },
  ],
  nets: [
    { name: "VCC", pins: ["J1.1", "R1.1"] },
    { name: "LED_A", pins: ["R1.2", "D1.1"] },
    { name: "GND", pins: ["J1.4", "D1.2"] },
  ],
  limits: { maxWidth: 6000, maxHeight: 4000 },
};

describe("Draft", () => {
  test("accepts the HLD §9.1 example", () => {
    expect(Draft.safeParse(hld91).success).toBe(true);
  });

  test("rejects a footprint that is not in the pinned library", () => {
    const bad = { ...hld91, parts: [...hld91.parts, { ref: "U1", fp: "QFN-48" }] };
    expect(Draft.safeParse(bad).success).toBe(false);
  });

  test("rejects a pin whose part ref does not exist", () => {
    const bad = { ...hld91, nets: [...hld91.nets, { name: "X", pins: ["Q9.1", "R1.1"] }] };
    const r = Draft.safeParse(bad);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/Q9/);
  });

  test("rejects a pin used in two nets", () => {
    const bad = { ...hld91, nets: [...hld91.nets, { name: "DUP", pins: ["J1.1", "D1.2"] }] };
    const r = Draft.safeParse(bad);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/J1\.1/);
  });

  test("rejects duplicate part refs", () => {
    const bad = { ...hld91, parts: [...hld91.parts, { ref: "R1", fp: "R_1206" }] };
    expect(Draft.safeParse(bad).success).toBe(false);
  });

  test("rejects unknown keys, so hashed drafts can't carry hidden fields", () => {
    expect(Draft.safeParse({ ...hld91, extra: 1 }).success).toBe(false);
  });

  test("rejects a non-integer length", () => {
    expect(Draft.safeParse({ ...hld91, limits: { maxWidth: 60.5, maxHeight: 4000 } }).success).toBe(false);
  });
});

describe("other schemas", () => {
  test("LIBRARY_FOOTPRINTS lists the pinned library names", () => {
    expect(LIBRARY_FOOTPRINTS).toContain("R_1206");
    expect(LIBRARY_FOOTPRINTS).toContain("PinHeader_1x08_P2.54");
    expect(LIBRARY_FOOTPRINTS).toHaveLength(13);
  });

  test("Rules accepts the A1 profile and rejects 3 layers", () => {
    const a1 = { v: 1, layers: 1, minTrack: 40, minClearance: 40, minDrill: 80, edgeClearance: 100, maxWidth: 10000, maxHeight: 7500 };
    expect(Rules.safeParse(a1).success).toBe(true);
    expect(Rules.safeParse({ ...a1, layers: 3 }).success).toBe(false);
  });

  test("RateCard accepts the §9.4 mill card and rejects a negative price", () => {
    const card = { v: 1, base: 50000000, perCm2: 2000000, perHole: 100000, perExtraLayer: 30000000 };
    expect(RateCard.safeParse(card).success).toBe(true);
    expect(RateCard.safeParse({ ...card, base: -1 }).success).toBe(false);
  });

  test("Report accepts the §9.3 shape", () => {
    const h = `0x${"cd".repeat(32)}`;
    const report = {
      v: 1, jobId: 7, designer: "0x000000000000000000000000000000000000dead",
      layoutHash: h, draftHash: h, rulesHash: h, image: "sha256:abc",
      checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true },
      features: { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 },
      pass: true,
    };
    expect(Report.safeParse(report).success).toBe(true);
    expect(Report.safeParse({ ...report, checks: { ...report.checks, geometry: undefined } }).success).toBe(false);
  });

  test("Report rejects mixed-case hex, so one hash or address has exactly one byte form", () => {
    const h = `0x${"cd".repeat(32)}`;
    const base = {
      v: 1, jobId: 7, designer: "0x000000000000000000000000000000000000dead",
      layoutHash: h, draftHash: h, rulesHash: h, image: "sha256:abc",
      checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true },
      features: { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 },
      pass: true,
    };
    expect(Report.safeParse({ ...base, designer: "0x000000000000000000000000000000000000dEaD" }).success).toBe(false);
    expect(Report.safeParse({ ...base, layoutHash: `0x${"CD".repeat(32)}` }).success).toBe(false);
  });
});

describe("Draft: things that would make every layout fail", () => {
  test("rejects a pin number beyond the footprint's pad count", () => {
    const bad = { ...hld91, nets: [...hld91.nets, { name: "X", pins: ["R1.3", "J1.2"] }] };
    const r = Draft.safeParse(bad);
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/R1\.3/);
  });

  test("rejects pin 0 and leading zeros", () => {
    expect(Draft.safeParse({ ...hld91, nets: [...hld91.nets, { name: "X", pins: ["J1.0", "J1.2"] }] }).success).toBe(false);
    expect(Draft.safeParse({ ...hld91, nets: [...hld91.nets, { name: "X", pins: ["J1.01", "J1.2"] }] }).success).toBe(false);
    expect(Draft.safeParse({ ...hld91, nets: [...hld91.nets, { name: "X", pins: ["J01.2", "J1.3"] }] }).success).toBe(false);
  });

  test("rejects two nets with the same name", () => {
    const bad = { ...hld91, nets: [...hld91.nets, { name: "GND", pins: ["J1.2", "J1.3"] }] };
    expect(Draft.safeParse(bad).success).toBe(false);
  });

  test("rejects a net name with quotes, whitespace or brackets", () => {
    for (const name of ['a"b', "a b", "a\nb", "a(b)"]) {
      expect(Draft.safeParse({ ...hld91, nets: [...hld91.nets, { name, pins: ["J1.2", "J1.3"] }] }).success).toBe(false);
    }
  });

  test("rejects an uppercase library hash", () => {
    expect(Draft.safeParse({ ...hld91, library: `0x${"AB".repeat(32)}` }).success).toBe(false);
  });

  test("LIBRARY_PADS gives every footprint its pad count", () => {
    expect(Object.keys(LIBRARY_PADS).sort()).toEqual([...LIBRARY_FOOTPRINTS].sort());
    expect([LIBRARY_PADS.R_1206, LIBRARY_PADS["PinHeader_1x08_P2.54"], LIBRARY_PADS.TO92, LIBRARY_PADS.DIP8]).toEqual([2, 8, 3, 8]);
  });

  test("Draft converts to JSON Schema, which the MCP tools need for their inputs", () => {
    expect(() => z.toJSONSchema(Draft, { io: "input" })).not.toThrow();
  });
});

describe("Order: the optional fab order-form fields", () => {
  const base = { qty: 5, thickness: 160, copper: 1, finish: "hasl", mask: "green" } as const;
  const full = { ...base, silk: "white", tg: 150, via: "tented", etest: "flying-probe", outlineTol: 10, mark: "remove" } as const;

  test("are optional: an order without them parses to exactly its input", () => {
    expect(Order.parse(base)).toEqual(base);
    expect(Object.keys(Order.parse(base))).toEqual(Object.keys(base));
    expect(Order.parse(full)).toEqual(full);
  });

  test("the five original fields stay required and DEFAULT_ORDER sets none of the new ones", () => {
    for (const k of ["qty", "thickness", "copper", "finish", "mask"] as const) {
      const { [k]: _gone, ...rest } = base;
      expect(Order.safeParse(rest).success, k).toBe(false);
    }
    expect(DEFAULT_ORDER).toEqual({ qty: 5, thickness: 160, copper: 1, finish: "none", mask: "none" });
  });

  test("every listed value parses; anything else is refused", () => {
    for (const silk of SILKS) expect(Order.safeParse({ ...base, silk }).success).toBe(true);
    for (const tg of TGS) expect(Order.safeParse({ ...base, tg }).success).toBe(true);
    for (const via of VIAS) expect(Order.safeParse({ ...base, via }).success).toBe(true);
    for (const etest of ETESTS) expect(Order.safeParse({ ...base, etest }).success).toBe(true);
    for (const outlineTol of OUTLINE_TOLS) expect(Order.safeParse({ ...base, outlineTol }).success).toBe(true);
    for (const mark of MARKS) expect(Order.safeParse({ ...base, mark }).success).toBe(true);
    for (const finish of ["immersion-silver", "immersion-tin", "hard-gold"] as const) expect(Order.safeParse({ ...base, finish }).success).toBe(true);
    for (const mask of ["matte-black", "matte-green"] as const) expect(Order.safeParse({ ...base, mask }).success).toBe(true);
    for (const bad of [{ silk: "red" }, { tg: 160 }, { tg: "150" }, { via: "filled" }, { etest: "none" }, { outlineTol: 5 }, { mark: "keep" }, { colour: "red" }]) {
      expect(Order.safeParse({ ...base, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });

  test("the lists are append-only: the original values keep their place", () => {
    expect(FINISHES.slice(0, 5)).toEqual(["none", "osp", "hasl", "hasl-lf", "enig"]);
    expect(MASKS.slice(0, 8)).toEqual(["none", "green", "red", "yellow", "blue", "white", "black", "purple"]);
  });

  test("a key set to undefined has no byte form: canonical JSON refuses it, so writers must leave the key out", () => {
    expect(() => canonicalize({ ...base, silk: undefined })).toThrow(/undefined/);
    expect(() => canonicalize(Draft.parse({ ...hld91, order: { ...base, tg: undefined } }))).toThrow(/undefined/);
    expect(canonicalize(Draft.parse({ ...hld91, order: base }))).not.toMatch(/silk|tg|via|etest|outlineTol|mark/);
  });
});

describe("Draft: the optional declared spec and the order's cross-checks", () => {
  test("limits take an optional layers, minTrack, minClearance and minDrill; nothing else", () => {
    const limits = { maxWidth: 6000, maxHeight: 4000, layers: 2, minTrack: 15, minClearance: 15, minDrill: 30 };
    expect(Draft.parse({ ...hld91, limits }).limits).toEqual(limits);
    expect(Draft.parse(hld91).limits).toEqual({ maxWidth: 6000, maxHeight: 4000 });
    expect(Draft.safeParse({ ...hld91, limits: { ...hld91.limits, layers: 3 } }).success).toBe(false);
    expect(Draft.safeParse({ ...hld91, limits: { ...hld91.limits, minTrack: 0 } }).success).toBe(false);
    expect(Draft.safeParse({ ...hld91, limits: { ...hld91.limits, minTrack: 12.5 } }).success).toBe(false);
    expect(Draft.safeParse({ ...hld91, limits: { ...hld91.limits, edgeClearance: 20 } }).success).toBe(false);
  });

  const order = { qty: 5, thickness: 160, copper: 1, finish: "hasl", mask: "green" } as const;
  const msgs = (d: unknown) => {
    const r = Draft.safeParse(d);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  test("tented and plugged vias need a solder mask", () => {
    expect(msgs({ ...hld91, order: { ...order, via: "tented" } })).toEqual([]);
    for (const via of ["tented", "plugged"] as const) expect(msgs({ ...hld91, order: { ...order, mask: "none", via } })).toEqual([`${via} vias need a solder mask (mask is "none")`]);
    for (const via of ["untented", "epoxy-filled", "copper-filled"] as const) expect(msgs({ ...hld91, order: { ...order, mask: "none", via } })).toEqual([]);
  });

  test("a via finish on a board declared single-sided is refused", () => {
    expect(msgs({ ...hld91, limits: { ...hld91.limits, layers: 1 }, order: { ...order, via: "untented" } })).toEqual(["a single-sided board has no vias"]);
    expect(msgs({ ...hld91, limits: { ...hld91.limits, layers: 2 }, order: { ...order, via: "untented" } })).toEqual([]);
    expect(msgs({ ...hld91, limits: { ...hld91.limits, layers: 1 }, order })).toEqual([]);
  });
});

describe("RateCardV2: the optional option groups", () => {
  const fee = { fee: 0, offer: true };
  test("a card may list silk, tg, via, etest, outlineTol and mark; the reference cards list none and parse unchanged", () => {
    const card = {
      ...JLC_STYLE_CARD,
      options: {
        ...JLC_STYLE_CARD.options,
        silk: { white: fee, black: fee }, tg: { "130": fee, "170": { fee: 1, offer: false } }, via: { tented: fee },
        etest: { "flying-probe": fee }, outlineTol: { "20": fee, "10": fee }, mark: { remove: fee, barcode: fee },
      },
    };
    expect(RateCard.parse(card)).toEqual(card);
    expect(RateCard.parse(JLC_STYLE_CARD)).toEqual(JLC_STYLE_CARD);
    expect(RateCard.parse(MILL_CARD)).toEqual(MILL_CARD);
  });

  test("an unknown value or group is refused", () => {
    expect(RateCard.safeParse({ ...MILL_CARD, options: { ...MILL_CARD.options, tg: { "160": fee } } }).success).toBe(false);
    expect(RateCard.safeParse({ ...MILL_CARD, options: { ...MILL_CARD.options, outlineTol: { "5": fee } } }).success).toBe(false);
    expect(RateCard.safeParse({ ...MILL_CARD, options: { ...MILL_CARD.options, colour: {} } }).success).toBe(false);
    expect(RateCard.safeParse({ ...MILL_CARD, options: { ...MILL_CARD.options, thickness: { "150": fee } } }).success).toBe(false);
  });
});
