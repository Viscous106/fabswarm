// Pins the canonical hashes of what is already posted, quoted and published today: the demo's draft (autopilot and
// e2e), the three website presets' default drafts, the two reference rate cards and the default rules. A change to the
// schemas (new optional order fields, new card option groups) must leave every one byte-identical.
import { describe, expect, test } from "vitest";
import { canonicalize, hashJson, type Hex } from "../src/canonical.ts";
import { JLC_STYLE_CARD, JLC_STYLE_RULES, MILL_CARD, MILL_RULES } from "../src/cards.ts";
import { mergeRules } from "../src/rules.ts";
import { DEFAULT_ORDER, Draft, RateCardV2, Rules } from "../src/schemas.ts";

// The library hash the registry seed publishes (services/api/registry.seed.json, eth.fabswarm.library).
const LIB = "0x7e45f8ec0dccad64f6decf24d121ca18aeb424e80566da33081f50b71e507234" as Hex;
const LIMITS = { maxWidth: 6000, maxHeight: 4000 };

// scripts/src/autopilot.ts demoDraft, which is also web/lib/control/presets.ts "sensor-led" with the default order.
const demoDraft = (): Draft =>
  Draft.parse({
    v: 1, title: "Sensor breakout with status LED", library: LIB,
    parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }],
    nets: [{ name: "VCC", pins: ["J1.1", "R1.1"] }, { name: "LED_A", pins: ["R1.2", "D1.1"] }, { name: "GND", pins: ["J1.4", "D1.2"] }],
    limits: LIMITS,
  });

// web/lib/control/presets.ts buildDraft(id, library) with the default order (left out of the draft).
const presetDrafts: Record<string, () => Draft> = {
  "sensor-led": demoDraft,
  "dual-led": () =>
    Draft.parse({
      v: 1, title: "Dual status LED indicator", library: LIB,
      parts: [
        { ref: "J1", fp: "PinHeader_1x03_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "R2", fp: "R_1206" },
        { ref: "D1", fp: "LED_1206" }, { ref: "D2", fp: "LED_1206" },
      ],
      nets: [
        { name: "VCC", pins: ["J1.1", "R1.1", "R2.1"] },
        { name: "LED1_A", pins: ["R1.2", "D1.1"] },
        { name: "LED2_A", pins: ["R2.2", "D2.1"] },
        { name: "GND", pins: ["J1.3", "D1.2", "D2.2"] },
      ],
      limits: LIMITS,
    }),
  "rc-filter": () =>
    Draft.parse({
      v: 1, title: "RC low-pass filter breakout", library: LIB,
      parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "C1", fp: "C_1206" }],
      nets: [
        { name: "IN", pins: ["J1.1", "R1.1"] },
        { name: "OUT", pins: ["R1.2", "C1.1", "J1.2"] },
        { name: "GND", pins: ["J1.4", "C1.2"] },
      ],
      limits: LIMITS,
    }),
};

describe("hash stability: what exists today keeps its exact bytes", () => {
  test("the demo draft (autopilot, e2e)", () => {
    const d = demoDraft();
    expect(canonicalize(d)).toBe(
      '{"library":"0x7e45f8ec0dccad64f6decf24d121ca18aeb424e80566da33081f50b71e507234","limits":{"maxHeight":4000,"maxWidth":6000},"nets":[{"name":"VCC","pins":["J1.1","R1.1"]},{"name":"LED_A","pins":["R1.2","D1.1"]},{"name":"GND","pins":["J1.4","D1.2"]}],"parts":[{"fp":"PinHeader_1x04_P2.54","ref":"J1"},{"fp":"R_1206","ref":"R1"},{"fp":"LED_1206","ref":"D1"}],"title":"Sensor breakout with status LED","v":1}',
    );
    expect(hashJson(d)).toBe("0x5dba6999cf556435bbff8a34f292c86ce00f4c0810f73cfbc6da6b640074f011");
  });

  test("the three website presets' default drafts", () => {
    expect(Object.fromEntries(Object.entries(presetDrafts).map(([id, f]) => [id, hashJson(f())]))).toEqual({
      "sensor-led": "0x5dba6999cf556435bbff8a34f292c86ce00f4c0810f73cfbc6da6b640074f011",
      "dual-led": "0x2de65a2a4cf1cf5b3d06aa00ca9eb7f829b65ab2f9e1cce844ae2840ee82b643",
      "rc-filter": "0x89c808d47a4f51fcdbcf11559b00ac2345e6499ef3a3dd7d5a73b16c71d0a376",
    });
  });

  test("the demo draft with the default order written out is a different draft (the order is left out by default)", () => {
    expect(hashJson({ ...demoDraft(), order: DEFAULT_ORDER })).toBe("0x543edb4ac8a71e6b271b60fc512a8e71b516c564bd6725a421a30387b1685493");
  });

  test("the reference rate cards, as published and after parsing", () => {
    expect(hashJson(MILL_CARD)).toBe("0x11058cabe7c09cfa404c161a776cc8b4d3e8cb7ee12300a53a451e56ae0fcafe");
    expect(hashJson(JLC_STYLE_CARD)).toBe("0xb98a2de08a4680cd04d981e3cd22f81518caf3c355cb6ab32dfc2f67f3a6c309");
    expect(hashJson(RateCardV2.parse(MILL_CARD))).toBe(hashJson(MILL_CARD));
    expect(hashJson(RateCardV2.parse(JLC_STYLE_CARD))).toBe(hashJson(JLC_STYLE_CARD));
  });

  test("the default rules: each manufacturer's and the demo job's merged rules", () => {
    expect(hashJson(MILL_RULES)).toBe("0xf8068a2f47ab67f9e2be85188b6f824fd6602c221eeec1612efdce2cadb36136");
    expect(hashJson(JLC_STYLE_RULES)).toBe("0x4008ea65980ab700400e217e61d10ada8353dcf45cbe84b599fa6e56bcb4835f");
    const job = mergeRules([MILL_RULES, JLC_STYLE_RULES], demoDraft().limits);
    expect(canonicalize(Rules.parse(job))).toBe('{"edgeClearance":100,"layers":1,"maxHeight":4000,"maxWidth":6000,"minClearance":40,"minDrill":80,"minTrack":40,"v":1}');
    expect(hashJson(job)).toBe("0x93757425b59c930b66b55e0c221d2a0b23d5c259694370ac3b6c46a122827712");
  });
});
