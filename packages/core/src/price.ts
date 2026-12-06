// The one price formula. The client agent, the manufacturer and the website all call this, so a quote can be
// recomputed by anyone from the rate card, the verifier's measured features and the job's declared spec.
//
// v1 (HLD section 9.4): base + ceil(areaMm2 * perCm2 / 100) + holes * perHole + (layers - 1) * perExtraLayer.
//
// v2, the way a PCB fab such as JLCPCB prices an order:
//   special offer  if the board fits the offer's size (either way round), the quantity is one the offer lists and every
//                  chosen option keeps the offer: the flat price for that quantity;
//   otherwise      the tier for the quantity (the last with minQty <= qty): engineering fee
//                  + ceil(areaMm2 * qty * perM2 / 1,000,000)  (board area in m2, priced per m2);
//   then always    + the fee of each chosen option (thickness, copper, finish, mask, and each optional field the order
//                    sets: silk, tg, via, etest, outlineTol, mark; one the order leaves out has no line and no fee)
//                  + smallDrill.fee if the job allows holes below smallDrill.below (the declared spec, as on a fab's
//                    order form, not whatever the file happens to contain)
//                  + holes * qty * perHole + (layers - 1) * perExtraLayer.
// Integers only (tinybars, hundredths of a mm, mm2); products are computed exactly and an unsafe total throws.
import type { Features, Order, RateCard, RateCardV1, RateCardV2, Rules } from "./schemas.ts";

export interface PriceContext {
  order: Order; // the draft's order (DEFAULT_ORDER when the draft has none)
  rules: Rules; // the job's rules: the spec the board is guaranteed to meet
}

export interface Price {
  total: number;
  breakdown: Record<string, number>;
}

export interface PriceLine {
  key: string;
  label: string;
  detail: string; // how the number was reached, in words and units a person can check
  tinybars: number;
}

// Without the order, only a v1 card can be priced: the overloads make a card that may be v2 (any parsed card) need the
// draft's order and the job's rules at compile time, instead of throwing at run time.
export function price(card: RateCardV1, f: Features, ctx?: PriceContext): Price;
export function price(card: RateCard, f: Features, ctx: PriceContext): Price;
export function price(card: RateCard, f: Features, ctx?: PriceContext): Price {
  if (card.v === 1) return priceV1(card, f);
  if (!ctx) throw new TypeError("price: a v2 rate card prices an order, so pass the draft's order and the job's rules");
  return priceV2(card, f, ctx).price;
}

// The same numbers as price(), one line per non-zero part, with the arithmetic spelled out.
export function priceLines(card: RateCardV1, f: Features, ctx?: PriceContext): PriceLine[];
export function priceLines(card: RateCard, f: Features, ctx: PriceContext): PriceLine[];
export function priceLines(card: RateCard, f: Features, ctx?: PriceContext): PriceLine[] {
  if (card.v === 1) {
    const b = priceV1(card, f).breakdown;
    return [
      { key: "base", label: "base", detail: "per board design", tinybars: b.base! },
      { key: "area", label: "area", detail: `${f.areaMm2} mm2 x ${hbar(card.perCm2)} HBAR per cm2`, tinybars: b.area! },
      { key: "holes", label: "holes", detail: `${f.holes} holes x ${hbar(card.perHole)} HBAR`, tinybars: b.holes! },
      { key: "extraLayers", label: "extra layers", detail: `${Math.max(0, f.layers - 1)} layers x ${hbar(card.perExtraLayer)} HBAR`, tinybars: b.extraLayers! },
    ];
  }
  if (!ctx) throw new TypeError("priceLines: a v2 rate card prices an order, so pass the draft's order and the job's rules");
  return priceV2(card, f, ctx).lines;
}

function priceV1(card: RateCardV1, f: Features): Price {
  const breakdown = {
    base: card.base,
    area: Math.floor((safe(f.areaMm2 * card.perCm2) + 99) / 100), // ceil(areaMm2 * perCm2 / 100) in integers
    holes: safe(f.holes * card.perHole),
    extraLayers: safe(Math.max(0, f.layers - 1) * card.perExtraLayer),
  };
  return { total: safe(breakdown.base + breakdown.area + breakdown.holes + breakdown.extraLayers), breakdown };
}

// The order form's fields, in the order they are checked and itemised. The first four are always set (DEFAULT_ORDER fills
// a draft without an order); the others are optional and only count when the order sets them.
export const OPTION_KEYS = ["thickness", "copper", "finish", "mask", "silk", "tg", "via", "etest", "outlineTol", "mark"] as const;
export type OptionKey = (typeof OPTION_KEYS)[number];
// The optional ones: a v1 card has no order form, so an order that sets any of them is refused by it.
export const OPTIONAL_OPTION_KEYS = ["silk", "tg", "via", "etest", "outlineTol", "mark"] as const satisfies readonly OptionKey[];

// The option a given order chose, as the key it has in a card's options (numbers are written as strings), or undefined
// when the order leaves an optional field out ("not specified": no check, no fee).
export function chosenOption(order: Order, key: OptionKey): string | undefined {
  const v = order[key];
  return v === undefined ? undefined : String(v);
}

// A group or a value missing from the card is not offered.
export function optionFee(card: RateCardV2, key: OptionKey, value: string): { fee: number; offer: boolean } | undefined {
  const group = card.options[key] as Record<string, { fee: number; offer: boolean } | undefined> | undefined;
  return group?.[value];
}

export const fitsBox = (w: number, h: number, maxW: number, maxH: number): boolean => (w <= maxW && h <= maxH) || (h <= maxW && w <= maxH);

// Whether the special offer applies, and if not, why (for the receipt).
export function offerFor(card: RateCardV2, f: Features, order: Order): { price: number } | { price: null; reason: string } {
  const o = card.offer;
  if (!o) return { price: null, reason: "no special offer on this card" };
  if (!fitsBox(f.width, f.height, o.maxWidth, o.maxHeight)) return { price: null, reason: `the board is larger than ${mm(o.maxWidth)} x ${mm(o.maxHeight)} mm` };
  const p = o.prices.find((x) => x.qty === order.qty);
  if (!p) return { price: null, reason: `the offer is for ${o.prices.map((x) => x.qty).join(" or ")} boards, not ${order.qty}` };
  const breaking = OPTION_KEYS.flatMap((k) => {
    const v = chosenOption(order, k);
    return v !== undefined && optionFee(card, k, v)?.offer === false ? [optionLabel(k, v)] : [];
  });
  if (breaking.length > 0) return { price: null, reason: `${breaking.join(", ")} is not covered by the offer` };
  return { price: p.price };
}

export function tierFor(card: RateCardV2, qty: number): RateCardV2["tiers"][number] {
  let t = card.tiers[0]!;
  for (const x of card.tiers) if (x.minQty <= qty) t = x;
  return t;
}

function priceV2(card: RateCardV2, f: Features, { order, rules }: PriceContext): { price: Price; lines: PriceLine[] } {
  const lines: PriceLine[] = [];
  const breakdown: Record<string, number> = { offer: 0, engineering: 0, board: 0, thickness: 0, copper: 0, finish: 0, mask: 0, smallDrill: 0, holes: 0, extraLayers: 0 };

  const offer = offerFor(card, f, order);
  if (offer.price !== null) {
    breakdown.offer = offer.price;
    lines.push({ key: "offer", label: "special price", detail: `${order.qty} boards up to ${mm(card.offer!.maxWidth)} x ${mm(card.offer!.maxHeight)} mm`, tinybars: offer.price });
  } else {
    const t = tierFor(card, order.qty);
    breakdown.engineering = t.engineering;
    // ceil(areaMm2 * qty * perM2 / 1e6), exactly
    const num = BigInt(f.areaMm2) * BigInt(order.qty) * BigInt(t.perM2);
    breakdown.board = toSafe((num + 999_999n) / 1_000_000n);
    const tierName = t.minQty === 1 ? "" : ` (${t.minQty}+ boards)`;
    lines.push({ key: "engineering", label: "engineering fee", detail: `per order${tierName}; ${offer.reason}`, tinybars: t.engineering });
    lines.push({
      key: "board",
      label: "board area",
      detail: `${f.areaMm2} mm2 x ${order.qty} boards = ${(f.areaMm2 * order.qty) / 1_000_000} m2 x ${hbar(t.perM2)} HBAR per m2`,
      tinybars: breakdown.board,
    });
  }

  // A field the order leaves out adds no breakdown key, so an order without the optional fields itemises exactly as before
  // (at most 16 keys in all, the quote check's limit).
  for (const k of OPTION_KEYS) {
    const v = chosenOption(order, k);
    if (v === undefined) continue;
    const o = optionFee(card, k, v);
    if (!o) throw new RangeError(`price: ${optionLabel(k, v)} is not offered by this card (checkOrder rejects this order)`);
    breakdown[k] = o.fee;
    if (o.fee > 0) lines.push({ key: k, label: optionLabel(k, v), detail: "option", tinybars: o.fee });
  }

  if (card.smallDrill && rules.minDrill < card.smallDrill.below) {
    breakdown.smallDrill = card.smallDrill.fee;
    lines.push({ key: "smallDrill", label: "small holes", detail: `the job allows holes from ${mm(rules.minDrill)} mm, below ${mm(card.smallDrill.below)} mm`, tinybars: card.smallDrill.fee });
  }

  breakdown.holes = toSafe(BigInt(f.holes) * BigInt(order.qty) * BigInt(card.perHole));
  if (breakdown.holes > 0) lines.push({ key: "holes", label: "drilling", detail: `${f.holes} holes x ${order.qty} boards x ${hbar(card.perHole)} HBAR`, tinybars: breakdown.holes });

  breakdown.extraLayers = toSafe(BigInt(Math.max(0, f.layers - 1)) * BigInt(card.perExtraLayer));
  if (breakdown.extraLayers > 0) lines.push({ key: "extraLayers", label: "extra layers", detail: `${f.layers - 1} x ${hbar(card.perExtraLayer)} HBAR`, tinybars: breakdown.extraLayers });

  const total = toSafe(Object.values(breakdown).reduce((a, b) => a + BigInt(b), 0n));
  return { price: { total, breakdown }, lines };
}

const LABELS: Record<OptionKey, (v: string) => string> = {
  thickness: (v) => `${(Number(v) / 100).toFixed(1)} mm thick`,
  copper: (v) => `${v} oz copper`,
  finish: (v) =>
    ({
      none: "bare copper (no finish)",
      osp: "OSP finish",
      hasl: "HASL finish",
      "hasl-lf": "lead-free HASL",
      enig: "ENIG finish",
      "immersion-silver": "immersion silver finish",
      "immersion-tin": "immersion tin finish",
      "hard-gold": "hard gold finish",
    })[v] ?? `${v} finish`,
  mask: (v) => (v === "none" ? "no solder mask" : v.startsWith("matte-") ? `matte ${v.slice(6)} solder mask` : `${v} solder mask`),
  silk: (v) => (v === "none" ? "no silkscreen" : `${v} silkscreen`),
  tg: (v) => ({ "130": "TG130 material", "150": "TG150-160 material", "170": "TG170 material" })[v] ?? `TG${v} material`,
  via: (v) =>
    ({
      tented: "tented vias",
      untented: "untented vias",
      plugged: "plugged vias",
      "epoxy-filled": "epoxy-filled vias",
      "copper-filled": "copper-filled vias",
    })[v] ?? `${v} vias`,
  etest: (v) => ({ "flying-probe": "flying-probe e-test", fixture: "fixture e-test" })[v] ?? `${v} e-test`,
  outlineTol: (v) => `outline tolerance +-${(Number(v) / 100).toFixed(1)} mm`,
  mark: (v) => ({ remove: "order number removed", barcode: "barcode instead of the order number" })[v] ?? `order number: ${v}`,
};
export const optionLabel = (key: OptionKey, value: string): string => LABELS[key](value);

function safe(n: number): number {
  if (!Number.isSafeInteger(n)) throw new RangeError(`price: unsafe integer arithmetic (${n})`);
  return n;
}
function toSafe(n: bigint): number {
  if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < 0n) throw new RangeError(`price: unsafe integer arithmetic (${n})`);
  return Number(n);
}
// For the receipt text only; never used in the arithmetic.
const hbar = (t: number): string => (t / 1e8).toFixed(8).replace(/\.?0+$/, "");
const mm = (h: number): string => (h / 100).toFixed(h % 100 === 0 ? 0 : 2);
