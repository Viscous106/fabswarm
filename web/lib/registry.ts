// Reading the registry's JSON records (rules, rate cards) and describing them for the manufacturer page.
// Every record is untrusted text: it is parsed with core's strict schemas, and what does not parse is kept as
// raw text, never dropped, so a malformed card is visible.
import { hashJson, RateCard, Rules, type Hex } from "@pcbx/core";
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
  card: RateCard | null; // null: the stored value is not a valid v1 card
}

export function parseCardHistory(history: readonly { block: number; value: string }[]): CardHistoryEntry[] {
  return [...history].sort((a, b) => a.block - b.block).map((h) => ({ block: h.block, raw: h.value, card: parseRateCard(h.value) }));
}

const CARD_FIELDS = ["base", "perCm2", "perHole", "perExtraLayer"] as const;

export function cardChanges(prev: RateCard | null, next: RateCard): { field: string; from: number; to: number }[] {
  if (prev === null) return [];
  return CARD_FIELDS.filter((f) => prev[f] !== next[f]).map((f) => ({ field: f, from: prev[f], to: next[f] }));
}

export interface CardRow {
  key: (typeof CARD_FIELDS)[number];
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

export function describeRateCard(card: RateCard): CardRow[] {
  return CARD_FIELDS.map((key) => ({ key, ...CARD_LABELS[key], hbar: formatHbar(card[key]), tinybars: formatTinybars(card[key]) }));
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
