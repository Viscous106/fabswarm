// Reading the registry's JSON records (rules, rate cards) and describing them for the manufacturer page.
// Every record is untrusted text: it is parsed with core's strict schemas, and what does not parse is kept as
// raw text, never dropped, so a malformed card is visible.
import { hashJson, optionLabel, RateCard, Rules, type Hex, type RateCardV1, type RateCardV2 } from "@fabswarm/core";
import { formatLength } from "./format.ts";
import { formatHbar, formatTinybars } from "./money.ts";

function parse<T>(schema: { safeParse(x: unknown): { success: true; data: T } | { success: false } }, raw: string | null): T | null {
  if (raw === null) return null;
  try {
    const r = schema.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

export const parseRateCard = (raw: string | null): RateCard | null => parse<RateCard>(RateCard, raw);
export const parseRules = (raw: string | null): Rules | null => parse<Rules>(Rules, raw);

// The rateCardHash a quote carries: keccak256 of the canonical card.
export const rateCardHash = (card: RateCard): Hex => hashJson(card);

export interface CardHistoryEntry {
  block: number;
  raw: string;
  card: RateCard | null; // null: the stored value is not a valid rate card (v1 or v2)
}

export function parseCardHistory(history: readonly { block: number; value: string }[]): CardHistoryEntry[] {
  return [...history].sort((a, b) => a.block - b.block).map((h) => ({ block: h.block, raw: h.value, card: parseRateCard(h.value) }));
}

const CARD_FIELDS = ["base", "perCm2", "perHole", "perExtraLayer"] as const;

// What changed between two versions of a card, already formatted for reading: money in HBAR, lengths in mm.
// Works across versions (a v1 card replaced by a v2 one lists every field that appeared, vanished or moved).
export function cardChanges(prev: RateCard | null, next: RateCard): { field: string; from: string; to: string }[] {
  if (prev === null) return [];
  const a = flatten(prev);
  const b = flatten(next);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k !== "v" && a[k] !== b[k]).sort();
  return keys.map((k) => ({ field: k, from: show(k, a[k]), to: show(k, b[k]) }));
}

function flatten(x: unknown, path = "", out: Record<string, number | boolean | null> = {}): Record<string, number | boolean | null> {
  if (x === null || typeof x === "number" || typeof x === "boolean") out[path] = x;
  else if (Array.isArray(x)) x.forEach((v, i) => flatten(v, `${path}[${i}]`, out));
  else if (typeof x === "object") for (const [k, v] of Object.entries(x as Record<string, unknown>)) flatten(v, path ? `${path}.${k}` : k, out);
  return out;
}

const LENGTH = /(maxWidth|maxHeight|minWidth|minHeight|below)$/;
const COUNT = /(qty|minQty|maxQty|maxQty)$/i;
function show(path: string, v: number | boolean | null | undefined): string {
  if (v === undefined) return "absent";
  if (v === null) return "none";
  if (typeof v === "boolean") return v ? "keeps the offer" : "loses the offer";
  if (LENGTH.test(path)) return `${formatLength(v)}`;
  if (COUNT.test(path)) return String(v);
  return `${formatHbar(v)} HBAR`;
}

export interface CardRow {
  key: string;
  label: string;
  unit: string;
  hbar: string;
  tinybars: string;
}

const CARD_LABELS: Record<(typeof CARD_FIELDS)[number], { label: string; unit: string }> = {
  base: { label: "base", unit: "per board" },
  perCm2: { label: "area", unit: "per cm²" },
  perHole: { label: "holes", unit: "per hole" },
  perExtraLayer: { label: "extra layers", unit: "per layer beyond the first" },
};

// A v1 card: four prices. A v2 card: read like a fab's price list.
export function describeRateCard(card: RateCardV1): CardRow[] {
  return CARD_FIELDS.map((key) => ({ key, ...CARD_LABELS[key], hbar: formatHbar(card[key]), tinybars: formatTinybars(card[key]) }));
}

export interface PriceListRow {
  label: string;
  value: string; // in HBAR, or a size, or "not offered"
  note: string | null;
}

export interface PriceList {
  offer: { title: string; rows: PriceListRow[] } | null;
  tiers: PriceListRow[];
  options: { group: string; rows: PriceListRow[] }[];
  limits: PriceListRow[];
  surcharges: PriceListRow[];
}

const OPTION_GROUPS = [
  ["thickness", "Board thickness"],
  ["copper", "Copper weight"],
  ["finish", "Surface finish"],
  ["mask", "Solder mask"],
  // Optional groups: shown only when the card has them (a card without a group does not offer it).
  ["silk", "Silkscreen"],
  ["tg", "Material TG"],
  ["via", "Via finish"],
  ["etest", "Electrical test"],
  ["outlineTol", "Outline tolerance"],
  ["mark", "Order number mark"],
] as const;

const mmNum = (h: number): string => (h / 100).toFixed(2).replace(/\.?0+$/, "");
const size = (w: number, h: number): string => `${mmNum(w)} x ${mmNum(h)} mm`;

export function describePriceList(card: RateCardV2): PriceList {
  const money = (t: number) => (t === 0 ? "included" : `+ ${formatHbar(t)} HBAR`);
  return {
    offer: card.offer
      ? {
          title: `Special price, boards up to ${size(card.offer.maxWidth, card.offer.maxHeight)}`,
          rows: card.offer.prices.map((p) => ({ label: `${p.qty} boards`, value: `${formatHbar(p.price)} HBAR`, note: "kept only while every option chosen keeps it" })),
        }
      : null,
    tiers: card.tiers.map((t, i) => {
      const next = card.tiers[i + 1];
      const range = next ? `${t.minQty} to ${next.minQty - 1} boards` : `${t.minQty}+ boards`;
      return { label: range, value: `${formatHbar(t.engineering)} HBAR + ${formatHbar(t.perM2)} HBAR per m2`, note: "engineering fee per order, plus board area x quantity" };
    }),
    options: OPTION_GROUPS.flatMap(([key, group]) => {
      const fees = card.options[key] as Record<string, { fee: number; offer: boolean }> | undefined;
      if (fees === undefined) return [];
      return [
        {
          group,
          rows: Object.entries(fees).map(([v, o]) => ({
            label: optionLabel(key, v),
            value: money(o.fee),
            note: o.offer ? null : "loses the special price",
          })),
        },
      ];
    }),
    limits: [
      { label: "smallest board", value: size(card.limits.minWidth, card.limits.minHeight), note: null },
      { label: "largest board", value: size(card.limits.maxWidth, card.limits.maxHeight), note: "either way round" },
      { label: "boards per order", value: `up to ${card.limits.maxQty.toLocaleString("en")}`, note: null },
    ],
    surcharges: [
      ...(card.smallDrill ? [{ label: `holes below ${mmNum(card.smallDrill.below)} mm`, value: money(card.smallDrill.fee), note: "when the job allows them" }] : []),
      ...(card.perHole > 0 ? [{ label: "drilling", value: `${formatHbar(card.perHole)} HBAR`, note: "per hole, per board" }] : []),
      ...(card.perExtraLayer > 0 ? [{ label: "extra copper layer", value: `${formatHbar(card.perExtraLayer)} HBAR`, note: "per order, per layer beyond the first" }] : []),
    ],
  };
}

export interface RuleRow {
  key: keyof Omit<Rules, "v">;
  label: string;
  value: string;
}

export function describeRules(r: Rules): RuleRow[] {
  return [
    { key: "layers", label: "copper layers", value: String(r.layers) },
    { key: "minTrack", label: "min track width", value: formatLength(r.minTrack) },
    { key: "minClearance", label: "min clearance", value: formatLength(r.minClearance) },
    { key: "minDrill", label: "min drill", value: formatLength(r.minDrill) },
    { key: "edgeClearance", label: "edge clearance", value: formatLength(r.edgeClearance) },
    { key: "maxWidth", label: "max width", value: formatLength(r.maxWidth) },
    { key: "maxHeight", label: "max height", value: formatLength(r.maxHeight) },
  ];
}
