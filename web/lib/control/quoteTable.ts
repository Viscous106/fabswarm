// The quote comparison: what each manufacturer quoted next to what its own rate card says, who may be paid, and the
// autopilot's choice. Built from the signed QuoteLog receipts (lib/quotes.ts), so it is the same record /jobs/[id] shows.
import type { QuoteEntry } from "@fabswarm/agent-kit";
import type { JobState } from "@fabswarm/core";
import { formatHbar } from "../money.ts";
import type { Party } from "../names.ts";
import type { Receipt, Verdict } from "../quotes.ts";

export interface QuoteRow {
  seq: number;
  manufacturer: Party;
  quoted: bigint | null;
  quotedRaw: string;
  expected: number;
  verdict: Verdict;
  reasons: Receipt["reasons"];
  payment: Receipt["payment"];
  payable: boolean; // verified, not yet paid, job still waiting for a print: the only rows with a Pay button
  best: boolean; // the cheapest payable one
  receipt: Receipt;
}

const label = (r: Receipt) => r.manufacturer.name ?? r.manufacturer.label;

// Newest verdict per manufacturer, cheapest first. A refused quote is never payable; the kit would refuse it too.
export function quoteRows(receipts: readonly Receipt[], state: JobState): QuoteRow[] {
  const latest = new Map<string, Receipt>();
  for (const r of receipts) {
    const prev = latest.get(label(r));
    if (!prev || r.seq > prev.seq) latest.set(label(r), r);
  }
  const rows: QuoteRow[] = [...latest.values()]
    .sort((a, b) => (a.quoted === null || b.quoted === null ? (a.quoted === b.quoted ? a.seq - b.seq : a.quoted === null ? 1 : -1) : a.quoted < b.quoted ? -1 : a.quoted > b.quoted ? 1 : a.seq - b.seq))
    .map((r) => ({
      seq: r.seq, manufacturer: r.manufacturer, quoted: r.quoted, quotedRaw: r.quotedRaw, expected: r.expected, verdict: r.verdict, reasons: r.reasons,
      payment: r.payment, payable: r.verdict === "accepted" && state === "Finalized", best: false, receipt: r,
    }));
  const best = bestVerified(rows);
  return rows.map((r) => ({ ...r, best: r.payable && label(r.receipt) === best }));
}

// The cheapest payable quote's manufacturer, or null.
export function bestVerified(rows: readonly QuoteRow[]): string | null {
  let best: QuoteRow | null = null;
  for (const r of rows) {
    if (!r.payable || r.quoted === null) continue;
    if (best === null || r.quoted < best.quoted!) best = r;
  }
  return best === null ? null : (best.manufacturer.name ?? best.manufacturer.label);
}

// The autopilot's rule (same as scripts/src/autopilot.ts chooseQuote): the cheapest quote whose recomputation matched.
// A manufacturer that cannot prove its price is not a candidate, however cheap.
export function chooseQuote(quotes: readonly QuoteEntry[]): QuoteEntry | null {
  const ok = quotes.filter((q) => q.verdict?.ok === true && q.amount !== null);
  return ok.length === 0 ? null : ok.reduce((a, b) => (Number(b.amount) < Number(a.amount) ? b : a));
}

export function summarizeQuotes(quotes: readonly QuoteEntry[]): string[] {
  return quotes.map((q) => {
    if (!q.verdict) return `${q.manufacturer} gave no quote: ${q.error ?? "no reason given"}`;
    const base = `${q.manufacturer} quoted ${formatHbar(q.amount ?? "")} HBAR, its rate card says ${formatHbar(q.verdict.expected)}`;
    return q.verdict.ok ? `${base}: verified` : `${base}: REFUSED (${q.verdict.reasons.join(", ")})`;
  });
}
