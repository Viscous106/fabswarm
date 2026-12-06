import { describe, expect, it } from "vitest";
import { JLC_STYLE_CARD, MILL_CARD as MILL_V2 } from "@fabswarm/core";
import { cardChanges, describePriceList, describeRateCard, describeRules, parseCardHistory, parseRateCard, parseRules, rateCardHash } from "../lib/registry.ts";
import { MILL_CARD, SIM_CARD } from "./fixtures/registry.ts";

const rules = { v: 1, layers: 1, minTrack: 40, minClearance: 40, minDrill: 80, edgeClearance: 100, maxWidth: 10000, maxHeight: 7500 };

describe("parseRateCard and parseRules read what the registry stores as JSON text", () => {
  it("parses a valid v1 rate card", () => {
    expect(parseRateCard(JSON.stringify(MILL_CARD))).toEqual(MILL_CARD);
  });
  it("rejects anything that is not exactly a v1 card", () => {
    expect(parseRateCard(null)).toBeNull();
    expect(parseRateCard("not json")).toBeNull();
    expect(parseRateCard(JSON.stringify({ ...MILL_CARD, extra: 1 }))).toBeNull();
    expect(parseRateCard(JSON.stringify({ ...MILL_CARD, base: -1 }))).toBeNull();
    expect(parseRateCard(JSON.stringify({ ...MILL_CARD, perCm2: 1.5 }))).toBeNull();
  });
  it("parses valid rules and rejects broken ones", () => {
    expect(parseRules(JSON.stringify(rules))).toEqual(rules);
    expect(parseRules(JSON.stringify({ ...rules, layers: 3 }))).toBeNull();
    expect(parseRules(null)).toBeNull();
  });
});

describe("rateCardHash", () => {
  it("is the keccak of the canonical card: the rateCardHash a quote carries", () => {
    // pinned by packages/core/test-vectors.json: the mill card from the HLD
    expect(rateCardHash(MILL_CARD)).toMatch(/^0x20fa9e1c[0-9a-f]{56}$/);
  });
  it("differs for a different card", () => {
    expect(rateCardHash(SIM_CARD)).not.toBe(rateCardHash(MILL_CARD));
  });
});

describe("parseCardHistory", () => {
  const history = [
    { block: 2, value: JSON.stringify({ ...MILL_CARD, perCm2: 2500000 }) },
    { block: 1, value: JSON.stringify(MILL_CARD) },
    { block: 3, value: "garbage" },
  ];
  it("orders by block, oldest first, and keeps what could not be read as unreadable", () => {
    const v = parseCardHistory(history);
    expect(v.map((x) => x.block)).toEqual([1, 2, 3]);
    expect(v[0]?.card).toEqual(MILL_CARD);
    expect(v[2]).toMatchObject({ block: 3, card: null, raw: "garbage" });
  });
});

describe("cardChanges: what a new version of a card changed", () => {
  it("lists the fields that differ", () => {
    expect(cardChanges(MILL_CARD, { ...MILL_CARD, perCm2: 2500000, base: 60000000 })).toEqual([
      { field: "base", from: "0.5 HBAR", to: "0.6 HBAR" },
      { field: "perCm2", from: "0.02 HBAR", to: "0.025 HBAR" },
    ]);
  });
  it("is empty for an identical card, and for the first version", () => {
    expect(cardChanges(MILL_CARD, { ...MILL_CARD })).toEqual([]);
    expect(cardChanges(null, MILL_CARD)).toEqual([]);
  });
});

describe("describeRateCard and describeRules turn records into labelled values", () => {
  it("shows the card in HBAR with the exact tinybars", () => {
    expect(describeRateCard(MILL_CARD)).toEqual([
      { key: "base", label: "base", unit: "per board", hbar: "0.5", tinybars: "50,000,000" },
      { key: "perCm2", label: "area", unit: "per cm²", hbar: "0.02", tinybars: "2,000,000" },
      { key: "perHole", label: "holes", unit: "per hole", hbar: "0.001", tinybars: "100,000" },
      { key: "perExtraLayer", label: "extra layers", unit: "per layer beyond the first", hbar: "0.3", tinybars: "30,000,000" },
    ]);
  });
  it("shows the rules in millimetres", () => {
    expect(describeRules(rules as never)).toEqual([
      { key: "layers", label: "copper layers", value: "1" },
      { key: "minTrack", label: "min track width", value: "0.40 mm" },
      { key: "minClearance", label: "min clearance", value: "0.40 mm" },
      { key: "minDrill", label: "min drill", value: "0.80 mm" },
      { key: "edgeClearance", label: "edge clearance", value: "1.00 mm" },
      { key: "maxWidth", label: "max width", value: "100.00 mm" },
      { key: "maxHeight", label: "max height", value: "75.00 mm" },
    ]);
  });
});

describe("v2 cards: read like a fab's price list", () => {
  it("parses the seeded v2 cards", () => {
    expect(parseRateCard(JSON.stringify(JLC_STYLE_CARD))).toEqual(JLC_STYLE_CARD);
    expect(parseRateCard(JSON.stringify(MILL_V2))).toEqual(MILL_V2);
  });

  it("the JLC-style card: its special offer, its price by quantity, what each option costs and what it takes", () => {
    const l = describePriceList(JLC_STYLE_CARD);
    expect(l.offer).toEqual({
      title: "Special price, boards up to 102 x 102 mm",
      rows: [
        { label: "5 boards", value: "0.4 HBAR", note: "kept only while every option chosen keeps it" },
        { label: "10 boards", value: "0.5 HBAR", note: "kept only while every option chosen keeps it" },
      ],
    });
    expect(l.tiers.map((t) => [t.label, t.value])).toEqual([
      ["1 to 49 boards", "0.4 HBAR + 9.65 HBAR per m2"],
      ["50+ boards", "1.08 HBAR + 7.46 HBAR per m2"],
    ]);
    const finish = l.options.find((g) => g.group === "Surface finish")!.rows;
    expect(finish.find((r) => r.label === "ENIG finish")).toEqual({ label: "ENIG finish", value: "+ 1.77 HBAR", note: null });
    expect(finish.find((r) => r.label === "HASL finish")!.value).toBe("included");
    const thickness = l.options.find((g) => g.group === "Board thickness")!.rows;
    expect(thickness.find((r) => r.label === "2.0 mm thick")).toEqual({ label: "2.0 mm thick", value: "+ 2.9 HBAR", note: "loses the special price" });
    expect(l.limits.map((r) => r.value)).toEqual(["3 x 3 mm", "670 x 600 mm", "up to 100,000"]);
    expect(l.surcharges).toEqual([{ label: "holes below 0.3 mm", value: "+ 1.737 HBAR", note: "when the job allows them" }]);
  });

  it("the mill: no offer, one tier, bare boards only, drilling per hole", () => {
    const l = describePriceList(MILL_V2);
    expect(l.offer).toBeNull();
    expect(l.options.map((g) => g.rows.map((r) => r.label))).toEqual([["1.6 mm thick"], ["1 oz copper"], ["bare copper (no finish)"], ["no solder mask"]]);
    expect(l.surcharges).toEqual([{ label: "drilling", value: "0.001 HBAR", note: "per hole, per board" }]);
  });

  it("the optional option groups are listed only when the card has them", () => {
    const groups = (c: typeof MILL_V2) => describePriceList(c).options.map((g) => g.group);
    expect(groups(MILL_V2)).toEqual(["Board thickness", "Copper weight", "Surface finish", "Solder mask"]);
    const card = { ...MILL_V2, options: { ...MILL_V2.options, silk: { white: { fee: 0, offer: true } }, tg: { "150": { fee: 5_000_000, offer: false } }, mark: { remove: { fee: 1_000_000, offer: true } } } };
    expect(groups(card)).toEqual(["Board thickness", "Copper weight", "Surface finish", "Solder mask", "Silkscreen", "Material TG", "Order number mark"]);
    const l = describePriceList(card);
    expect(l.options.find((g) => g.group === "Silkscreen")!.rows).toEqual([{ label: "white silkscreen", value: "included", note: null }]);
    expect(l.options.find((g) => g.group === "Material TG")!.rows).toEqual([{ label: "TG150-160 material", value: "+ 0.05 HBAR", note: "loses the special price" }]);
    expect(l.options.find((g) => g.group === "Order number mark")!.rows[0]!.label).toBe("order number removed");
  });

  it("changes between v2 versions name the nested field, in HBAR or mm", () => {
    const next = { ...MILL_V2, tiers: [{ ...MILL_V2.tiers[0]!, engineering: 70_000_000 }], limits: { ...MILL_V2.limits, maxWidth: 12000 } };
    expect(cardChanges(MILL_V2, next)).toEqual([
      { field: "limits.maxWidth", from: "100.00 mm", to: "120.00 mm" },
      { field: "tiers[0].engineering", from: "0.6 HBAR", to: "0.7 HBAR" },
    ]);
  });

  it("a v1 card replaced by a v2 card lists what appeared and vanished", () => {
    const c = cardChanges(MILL_CARD, MILL_V2);
    expect(c.find((x) => x.field === "base")).toEqual({ field: "base", from: "0.5 HBAR", to: "absent" });
    expect(c.find((x) => x.field === "tiers[0].engineering")).toEqual({ field: "tiers[0].engineering", from: "absent", to: "0.6 HBAR" });
  });
});
