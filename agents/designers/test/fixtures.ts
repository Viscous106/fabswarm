import { Draft, Rules } from "@fabswarm/core";

const LIB = "0x7e45f8ec0dccad64f6decf24d121ca18aeb424e80566da33081f50b71e507234";
export const draft = Draft.parse({
  v: 1, title: "Sensor breakout", library: LIB,
  parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }],
  nets: [{ name: "VCC", pins: ["J1.1", "R1.1"] }, { name: "LED_A", pins: ["R1.2", "D1.1"] }, { name: "GND", pins: ["J1.4", "D1.2"] }],
  limits: { maxWidth: 6000, maxHeight: 4000 },
});
export const rules = Rules.parse({ v: 1, layers: 1, minTrack: 40, minClearance: 40, minDrill: 80, edgeClearance: 100, maxWidth: 6000, maxHeight: 4000 });
