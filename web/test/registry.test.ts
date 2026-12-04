import { describe, expect, it } from "vitest";
import { cardChanges, describeRateCard, describeRules, parseCardHistory, parseRateCard, parseRules, rateCardHash } from "../lib/registry.ts";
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
      { field: "base", from: 50000000, to: 60000000 },
      { field: "perCm2", from: 2000000, to: 2500000 },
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
