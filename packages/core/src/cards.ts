// The reference rate cards of the demo market, one per manufacturer. The registry seed
// (services/api/registry.seed.json) publishes exactly these (a test checks it); docs/pricing.md explains every number.
// Demo exchange rate: 1 USD = 0.1 HBAR = 10,000,000 tinybars.
import type { RateCardV2, Rules } from "./schemas.ts";

const USD = (dollars: number) => Math.round(dollars * 10_000_000);

// A fab priced like JLCPCB (prices observed on jlcpcb.com on 2 Dec 2026, 2-layer FR-4, web price). Simplification:
// it also offers bare copper ("none" finish and mask) so the demo's default order can be quoted by both manufacturers.
export const JLC_STYLE_CARD: RateCardV2 = {
  v: 2,
  offer: { maxWidth: 10200, maxHeight: 10200, prices: [{ qty: 5, price: USD(4) }, { qty: 10, price: USD(5) }] },
  tiers: [
    { minQty: 1, engineering: USD(4), perM2: USD(96.5) },
    { minQty: 50, engineering: USD(10.8), perM2: USD(74.6) },
  ],
  options: {
    thickness: {
      "40": { fee: USD(29), offer: false },
      "60": { fee: 0, offer: false },
      "80": { fee: 0, offer: true },
      "100": { fee: 0, offer: true },
      "120": { fee: 0, offer: true },
      "160": { fee: 0, offer: true },
      "200": { fee: USD(29), offer: false },
    },
    copper: { "1": { fee: 0, offer: true }, "2": { fee: USD(36.4), offer: true } },
    finish: {
      none: { fee: 0, offer: true },
      osp: { fee: 0, offer: true },
      hasl: { fee: 0, offer: true },
      "hasl-lf": { fee: USD(1.3), offer: true },
      enig: { fee: USD(17.7), offer: true },
    },
    mask: {
      none: { fee: 0, offer: true },
      green: { fee: 0, offer: true },
      red: { fee: 0, offer: true },
      yellow: { fee: 0, offer: true },
      blue: { fee: 0, offer: true },
      white: { fee: 0, offer: true },
      black: { fee: 0, offer: true },
      purple: { fee: 0, offer: true },
    },
  },
  limits: { minWidth: 300, minHeight: 300, maxWidth: 67000, maxHeight: 60000, maxQty: 100_000 },
  smallDrill: { below: 30, fee: USD(17.37) },
  perHole: 0,
  perExtraLayer: 0,
};
export const JLC_STYLE_RULES: Rules = { v: 1, layers: 2, minTrack: 10, minClearance: 10, minDrill: 15, edgeClearance: 20, maxWidth: 67000, maxHeight: 60000 };

// Our mill (an Ender 3 with a spindle): bare single-sided boards, a setup fee per order, milling time by area,
// drilling by hole.
export const MILL_CARD: RateCardV2 = {
  v: 2,
  offer: null,
  tiers: [{ minQty: 1, engineering: 60_000_000, perM2: 7_600_000_000 }],
  options: {
    thickness: { "160": { fee: 0, offer: true } },
    copper: { "1": { fee: 0, offer: true } },
    finish: { none: { fee: 0, offer: true } },
    mask: { none: { fee: 0, offer: true } },
  },
  // 5 x 5 mm: the outline is milled out of larger clamped stock (on tabs), so the board itself is never clamped. The narrowest
  // board this footprint library allows is 6.2 mm (a 2.6 mm pin header plus the 1.8 mm placement margin each side), and the
  // winning boards are the smallest ones, so a 10 mm floor refused exactly the boards that win (header + 1206 side by side:
  // 9.9 mm). Placeholder until the Ender is measured (issue #25).
  limits: { minWidth: 500, minHeight: 500, maxWidth: 10000, maxHeight: 7500, maxQty: 10 },
  smallDrill: null,
  perHole: 100_000,
  perExtraLayer: 0,
};
export const MILL_RULES: Rules = { v: 1, layers: 1, minTrack: 40, minClearance: 40, minDrill: 80, edgeClearance: 100, maxWidth: 10000, maxHeight: 7500 };
