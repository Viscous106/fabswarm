// The quote check, as a receipt per quote (HLD 6.6, diagram 03): what the manufacturer asked, what its own rate
// card times the measured board comes to, and the verdict the client agent signed. The arithmetic is core's
// price(), the same function the client agent and the manufacturer call, so the page recomputes rather than repeats.
import { price, type BoardEvent, type Features, type RateCard } from "@pcbx/core";
import { asQuote, type PaymentData, type QuoteEvent } from "./events.ts";
import { formatHbar, parseTinybars } from "./money.ts";
import { describeName, normalizeAccount, type NameBook, type Party } from "./names.ts";

export interface CardVersion {
  block: number;
  card: RateCard;
}

export interface ReceiptInput {
  quotes: readonly QuoteEvent[];
  payments: readonly PaymentData[]; // this job's payments
  history: Readonly<Record<string, readonly CardVersion[]>>; // by manufacturer name, any order
  features: Features | null; // the winning board's measurements, from its verified report
  book: NameBook;
}

export type Verdict = "refused" | "paid" | "accepted";

export interface ReceiptLine {
  key: "base" | "area" | "holes" | "layers";
  label: string;
  calc: string | null; // "812 mm² × 0.01 HBAR per cm²"
  tinybars: number;
}

export interface Receipt {
  seq: number;
  at: number; // when the agent signed it
  manufacturer: Party;
  verdict: Verdict;
  quoted: bigint | null; // null when the amount was not a valid tinybar integer
  quotedRaw: string;
  expected: number; // what the client agent computed and logged
  overcharge: { delta: bigint; ratio: number } | null; // quoted above expected
  cheapest: boolean; // the lowest quote on offer (only when there was more than one)
  reasons: { code: string; text: string }[];
  arithmetic: { block: number; total: number; lines: ReceiptLine[] } | null;
  note: string | null; // why there is no arithmetic
  signer: string;
  signature: string;
  payment: { txId: string; amount: number } | null; // a print payment to this manufacturer for exactly the quoted amount
}

const REASONS: Record<string, string> = {
  MALFORMED: "the quote was not a valid payment requirement",
  ASSET: "wrong network or asset",
  JOB: "the quote is for a different job",
  LAYOUT_HASH: "the layout hash is not the winner's",
  REPORT_HASH: "the report hash is not the winner's report",
  REPORT_INVALID: "the report could not be read",
  CARD_HASH: "the rate card does not hash to the quoted rateCardHash",
  CARD_STALE: "the quote used a rate card that is not the current one",
  AMOUNT: "the quoted amount is not rate card × board",
  PAY_TO: "payTo is not the manufacturer's registered account",
  RULES: "the manufacturer's rules do not allow this job's rules",
};

export const reasonText = (code: string): string => REASONS[code] ?? code;

export function buildReceipts(i: ReceiptInput): Receipt[] {
  const quoted = i.quotes.map((q) => parseTinybars(q.entry.amount));
  const valid = quoted.filter((x): x is bigint => x !== null);
  const lowest = i.quotes.length >= 2 && valid.length > 0 ? valid.reduce((a, b) => (b < a ? b : a)) : null;

  const receipts = i.quotes.map((q, n): Receipt => {
    const { entry } = q;
    const amount = quoted[n] ?? null;
    const manufacturer = describeName(i.book, entry.manufacturer);
    const payment = findPayment(i.payments, manufacturer, amount);
    const over = amount !== null && entry.expected > 0 && amount > BigInt(entry.expected);
    const { arithmetic, note } = recompute(entry.manufacturer, entry.expected, i);
    return {
      seq: q.seq,
      at: entry.ts,
      manufacturer,
      verdict: !entry.ok ? "refused" : payment ? "paid" : "accepted",
      quoted: amount,
      quotedRaw: entry.amount,
      expected: entry.expected,
      overcharge: over ? { delta: amount - BigInt(entry.expected), ratio: Number(amount) / entry.expected } : null,
      cheapest: lowest !== null && amount === lowest,
      reasons: entry.reasons.map((code) => ({ code, text: reasonText(code) })),
      arithmetic,
      note,
      signer: entry.signer,
      signature: q.signature,
      payment,
    };
  });

  return receipts.sort((a, b) => {
    if (a.quoted === null || b.quoted === null) return a.quoted === b.quoted ? a.seq - b.seq : a.quoted === null ? 1 : -1;
    return a.quoted < b.quoted ? -1 : a.quoted > b.quoted ? 1 : a.seq - b.seq;
  });
}

function findPayment(payments: readonly PaymentData[], who: Party, quoted: bigint | null): Receipt["payment"] {
  if (who.address === null || quoted === null) return null;
  const to = normalizeAccount(who.address);
  const p = payments.find((x) => x.reason === "402-payment" && normalizeAccount(x.to) === to && BigInt(x.amount) === quoted);
  return p ? { txId: p.txId, amount: p.amount } : null;
}

// Prices the winning board with each published version of the card, newest first, and keeps the one that gives
// the amount the client agent logged: that is the card the verdict was made with, even if it changed since.
function recompute(name: string, expected: number, i: ReceiptInput): Pick<Receipt, "arithmetic" | "note"> {
  if (expected === 0) {
    return { arithmetic: null, note: "the client agent logged no expected amount: the quote was unreadable or its rate card did not match" };
  }
  if (i.features === null) {
    return { arithmetic: null, note: "the winning board's report could not be read, so the price cannot be recomputed here" };
  }
  const versions = [...(i.history[name] ?? [])].sort((a, b) => b.block - a.block);
  if (versions.length === 0) return { arithmetic: null, note: `${name} has no rate card in the registry` };
  for (const v of versions) {
    try {
      const p = price(v.card, i.features);
      if (p.total === expected) return { arithmetic: { block: v.block, total: p.total, lines: linesOf(v.card, i.features, p.breakdown) }, note: null };
    } catch {
      // unsafe arithmetic on a hostile card: not this version
    }
  }
  return { arithmetic: null, note: `no published rate card for ${name} gives ${formatHbar(expected)} HBAR for this board` };
}

function linesOf(card: RateCard, f: Features, b: { base: number; area: number; holes: number; extraLayers: number }): ReceiptLine[] {
  const extra = Math.max(0, f.layers - 1);
  return [
    { key: "base", label: "base", calc: null, tinybars: b.base },
    { key: "area", label: "area", calc: `${f.areaMm2} mm² × ${formatHbar(card.perCm2)} HBAR per cm²`, tinybars: b.area },
    { key: "holes", label: "holes", calc: `${f.holes} holes × ${formatHbar(card.perHole)} HBAR`, tinybars: b.holes },
    { key: "layers", label: "extra layers", calc: `${extra} layers × ${formatHbar(card.perExtraLayer)} HBAR`, tinybars: b.extraLayers },
  ];
}

// The sentence over the receipts: the story in one line, built from the verdicts.
export function quoteHeadline(receipts: readonly Receipt[]): string | null {
  if (receipts.length === 0) return null;
  const parts: string[] = [];
  for (const r of receipts) {
    const name = r.manufacturer.label;
    if (r.verdict === "refused") parts.push(`${name}${r.cheapest ? " was the cheapest quote and" : ""} was refused.`);
    else if (r.verdict === "paid") parts.push(`${name} matched its rate card and was paid.`);
    else parts.push(`${name} matched its rate card and has not been paid yet.`);
  }
  // refusals first: that is the news
  return parts.sort((a, b) => Number(b.includes("refused")) - Number(a.includes("refused"))).join(" ");
}

export interface LatestRefusal {
  jobId: number;
  manufacturer: Party;
  quoted: string;
  expected: number;
  reasons: string[];
}

// The newest refused quote in the whole log: the front page's one-line proof that the check bites.
export function latestRefusal(events: readonly BoardEvent[], book: NameBook): LatestRefusal | null {
  let best: { seq: number; refusal: LatestRefusal } | null = null;
  for (const e of events) {
    const q = asQuote(e);
    if (!q || q.entry.ok || (best !== null && q.seq < best.seq)) continue;
    best = {
      seq: q.seq,
      refusal: {
        jobId: q.jobId,
        manufacturer: describeName(book, q.entry.manufacturer),
        quoted: q.entry.amount,
        expected: q.entry.expected,
        reasons: q.entry.reasons,
      },
    };
  }
  return best?.refusal ?? null;
}
