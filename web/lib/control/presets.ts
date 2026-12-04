// The drafts the owner can post with one click. Each uses only footprints of the pinned library
// (pipeline/library/manifest.json, mirrored by core's LIBRARY_FOOTPRINTS), and the tests check that every one passes
// core's Draft schema. Lengths are hundredths of a millimetre (6000 = 60 mm).
import { DEFAULT_ORDER, Draft, type Hex, type Order } from "@fabswarm/core";

export interface Preset {
  id: string;
  title: string; // the draft's own title
  blurb: string; // one line for the picker
  parts: { ref: string; fp: Draft["parts"][number]["fp"] }[];
  nets: { name: string; pins: string[] }[];
  limits: { maxWidth: number; maxHeight: number };
}

export const DEFAULT_PRESET = "sensor-led";

export const PRESETS: readonly Preset[] = [
  {
    id: "sensor-led",
    title: "Sensor breakout with status LED",
    blurb: "A 4-pin header, a resistor and an LED. The demo's own draft: 3 parts, 3 nets.",
    parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }],
    nets: [{ name: "VCC", pins: ["J1.1", "R1.1"] }, { name: "LED_A", pins: ["R1.2", "D1.1"] }, { name: "GND", pins: ["J1.4", "D1.2"] }],
    limits: { maxWidth: 6000, maxHeight: 4000 },
  },
  {
    id: "dual-led",
    title: "Dual status LED indicator",
    blurb: "A 3-pin header drives two LEDs through two resistors. 5 parts, 4 nets.",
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
    limits: { maxWidth: 6000, maxHeight: 4000 },
  },
  {
    id: "rc-filter",
    title: "RC low-pass filter breakout",
    blurb: "A 4-pin header, one resistor and one capacitor. The smallest board of the three: 3 parts, 3 nets.",
    parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "C1", fp: "C_1206" }],
    nets: [
      { name: "IN", pins: ["J1.1", "R1.1"] },
      { name: "OUT", pins: ["R1.2", "C1.1", "J1.2"] },
      { name: "GND", pins: ["J1.4", "C1.2"] },
    ],
    limits: { maxWidth: 6000, maxHeight: 4000 },
  },
];

// The default order is left out of the draft, so a default draft is byte-for-byte (and hash-for-hash) the one the
// autopilot script and the end-to-end test post.
export function buildDraft(id: string, library: Hex, order: Order = DEFAULT_ORDER): Draft {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`unknown preset ${JSON.stringify(id)}`);
  const isDefault = (Object.keys(DEFAULT_ORDER) as (keyof Order)[]).every((k) => order[k] === DEFAULT_ORDER[k]);
  return Draft.parse({ v: 1, title: p.title, library, parts: p.parts, nets: p.nets, limits: p.limits, ...(isDefault ? {} : { order }) });
}
