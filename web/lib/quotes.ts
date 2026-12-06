// The quote check, as a receipt per quote (HLD 6.6, diagram 03): what the manufacturer asked, what its own rate
// card times the measured board comes to, and the verdict the client agent signed. The arithmetic is core's
// price(), the same function the client agent and the manufacturer call, so the page recomputes rather than repeats.
import { checkOrder, price, priceLines, type BoardEvent, type Features, type Order, type OrderIssue, type RateCard, type Rules } from "@fabswarm/core";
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
  order: Order | null; // the draft's order (hash-checked); a v2 card prices it. null: the draft could not be read
  jobRules: Rules | null; // the job's rules file (hash-checked): the declared spec
  mfrRules: Readonly<Record<string, Rules | null>>; // each manufacturer's published rules, for the order check
}

export type Verdict = "refused" | "paid" | "accepted";

export interface ReceiptLine {
  key: string;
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
  issues: OrderIssue[]; // the order check against this manufacturer, recomputed here: surcharges, or why it cannot make it
  signer: string;
  signature: string;
  payment: { txId: string; amount: number } | null; // a print payment to this manufacturer for exactly the quoted amount
  // the print was paid into PrintEscrow (chain mode, read from the contract): its lock and state. Released = paid.
  escrow?: { lockId: number; state: "Locked" | "Delivered" | "Disputed" | "Released" | "Refunded" } | null;
  x402?: boolean; // paid with x402: the facilitator settled a Hedera transfer before the print (payment.txId is its transaction id)
}

// An escrowed print is not a direct payment to the manufacturer (client -> PrintEscrow, then PrintEscrow -> manufacturer
// on release), so findPayment cannot see it. Given the job's locks read from the contract, an accepted quote whose
// manufacturer has a lock for exactly the quoted amount gets that lock; a Released lock makes it paid, linked to the
// release transaction (or, when it could not be looked up, the lock transaction: the board's PrintStarted reference). Refused quotes and direct payments are left as they are.
export function applyEscrow(
  receipts: readonly Receipt[],
  locks: readonly { lockId: number; payee: string; amount: number; state: NonNullable<Receipt["escrow"]>["state"]; lockTx?: string | null; settledTx?: string | null }[],
): Receipt[] {
  return receipts.map((r) => {
    if (r.verdict !== "accepted" || r.manufacturer.address === null || r.quoted === null) return r;
    const to = normalizeAccount(r.manufacturer.address);
    const lock = [...locks].reverse().find((l) => normalizeAccount(l.payee) === to && BigInt(l.amount) === r.quoted);
    if (!lock) return r;
    const escrow = { lockId: lock.lockId, state: lock.state };
    if (lock.state !== "Released") return { ...r, escrow };
    const tx = lock.settledTx ?? lock.lockTx; // the release is the payment; the lock when the release could not be looked up
    return { ...r, escrow, verdict: "paid", payment: tx ? { txId: tx, amount: lock.amount } : r.payment };
  });
}

// An x402 print is a plain Hedera transfer the facilitator settles BEFORE the print (no memo, no escrow), so findPayment and
// applyEscrow cannot see it. The manufacturer records that settlement as the reference of its PrintStarted on the board, as a
// Hedera transaction id (0.0.N@seconds.nanos): an accepted quote with no other payment whose manufacturer started the print with
// such a reference is paid, linked to that transaction (HashScan opens it by its id). A 0x reference is an escrow lock or a native
// transfer and is left to the other two. Job 7 on Hedera testnet showed "not paid yet" before this (6 Dec test ISS-009).
const HEDERA_TX_ID = /^0\.0\.\d+@\d+\.\d{1,9}$/;
export function applyX402(receipts: readonly Receipt[], prints: readonly { type: string; manufacturer: string; ref: string }[]): Receipt[] {
  return receipts.map((r) => {
    if (r.verdict !== "accepted" || r.payment || r.escrow || r.manufacturer.address === null || r.quoted === null) return r;
    const to = normalizeAccount(r.manufacturer.address);
    const started = prints.find((p) => p.type === "PrintStarted" && normalizeAccount(p.manufacturer) === to && HEDERA_TX_ID.test(p.ref));
    if (!started) return r;
    return { ...r, verdict: "paid", x402: true, payment: { txId: started.ref, amount: Number(r.quoted) } };
  });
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
  RULES: "this manufacturer cannot make this order (its capability or its options)",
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
    const { arithmetic, note, card } = recompute(entry.manufacturer, entry.expected, i);
    const mfrRules = i.mfrRules[entry.manufacturer] ?? null;
    const issues = card && i.features && i.order && i.jobRules && mfrRules ? checkOrder({ card, features: i.features, order: i.order, jobRules: i.jobRules, mfrRules }) : [];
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
      issues,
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
// A v2 card prices the draft's order against the job's rules, as the agent did.
function recompute(name: string, expected: number, i: ReceiptInput): Pick<Receipt, "arithmetic" | "note"> & { card: RateCard | null } {
  if (expected === 0) {
    return { arithmetic: null, card: null, note: "the client agent logged no expected amount: the quote was unreadable, its rate card did not match, or the card cannot price this order" };
  }
  if (i.features === null) {
    return { arithmetic: null, card: null, note: "the winning board's report could not be read, so the price cannot be recomputed here" };
  }
  const versions = [...(i.history[name] ?? [])].sort((a, b) => b.block - a.block);
  if (versions.length === 0) return { arithmetic: null, card: null, note: `${name} has no rate card in the registry` };
  const ctx = i.order && i.jobRules ? { order: i.order, rules: i.jobRules } : undefined;
  for (const v of versions) {
    const card = v.card;
    if (card.v === 2 && !ctx) continue; // cannot price an order without the draft and the job's rules
    try {
      const p = card.v === 1 ? price(card, i.features) : price(card, i.features, ctx!);
      if (p.total === expected) return { arithmetic: { block: v.block, total: p.total, lines: linesOf(card, i.features, p.breakdown, ctx) }, card, note: null };
    } catch {
      // unsafe arithmetic on a hostile card, or an option it does not offer: not this version
    }
  }
  if (!ctx && versions.some((v) => v.card.v === 2)) return { arithmetic: null, card: null, note: "the job's draft or rules file could not be read, so the order cannot be priced here" };
  return { arithmetic: null, card: null, note: `no published rate card for ${name} gives ${formatHbar(expected)} HBAR for this board` };
}

// v1 keeps its four fixed lines; v2 uses core's own lines, the same explanation the agent and the manufacturer give.
function linesOf(card: RateCard, f: Features, b: Record<string, number>, ctx: { order: Order; rules: Rules } | undefined): ReceiptLine[] {
  if (card.v === 2) return ctx ? priceLines(card, f, ctx).map((l) => ({ key: l.key, label: l.label, calc: l.detail, tinybars: l.tinybars })) : [];
  const extra = Math.max(0, f.layers - 1);
  return [
    { key: "base", label: "base", calc: null, tinybars: b.base! },
    { key: "area", label: "area", calc: `${f.areaMm2} mm² × ${formatHbar(card.perCm2)} HBAR per cm²`, tinybars: b.area! },
    { key: "holes", label: "holes", calc: `${f.holes} holes × ${formatHbar(card.perHole)} HBAR`, tinybars: b.holes! },
    { key: "layers", label: "extra layers", calc: `${extra} layers × ${formatHbar(card.perExtraLayer)} HBAR`, tinybars: b.extraLayers! },
  ];
}

// The sentence over the receipts: the story in one line, built from the verdicts.
// What the Quote check says when this API holds no signed verdict for the job. The client logs each verdict to the API IT uses;
// a job run against another copy of the API (a laptop's) has its chain events here but not its verdicts, so a printed job must
// not be told "once the job is finalized" (the hosted site said that on its showcase job, 6 Dec).
export function noQuotesMessage(state: string): { title: string; text: string } {
  if (state === "Refunded") return { title: "No quotes yet", text: "No layout passed, so the bounty went back to the client and there is no board to print." };
  if (state === "Printing" || state === "Done") {
    return {
      title: "No quote verdicts on this API",
      text: "This board was ordered and printed, but the client agent logged its signed quote verdicts to another copy of the market API, so they are not shown here. The print and its transactions are in the timeline below.",
    };
  }
  if (state === "Finalized") {
    return {
      title: "No quotes yet",
      text: "The job is finalized. The client agent now asks every listed manufacturer for a quote and recomputes each price from that manufacturer's own rate card; every verdict it signs and logs to this API appears here.",
    };
  }
  return {
    title: "No quotes yet",
    text: "Once the job is finalized, the client agent asks every listed manufacturer for a quote and recomputes each price from that manufacturer's own rate card. Every verdict it signs appears here.",
  };
}

export function quoteHeadline(receipts: readonly Receipt[]): string | null {
  if (receipts.length === 0) return null;
  const parts: string[] = [];
  for (const r of receipts) {
    const name = r.manufacturer.label;
    if (r.verdict === "refused") parts.push(`${name}${r.cheapest ? " was the cheapest quote and" : ""} was refused.`);
    else if (r.verdict === "paid") parts.push(`${name} matched its rate card and was paid${r.escrow ? " through the escrow, after delivery" : r.x402 ? " with x402, settled before the print" : ""}.`);
    else if (r.escrow) parts.push(`${name} matched its rate card; its payment is in escrow (${r.escrow.state}).`);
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
