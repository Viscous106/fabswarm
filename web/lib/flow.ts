// The money-flow page's rows (HLD section 7, diagram 04): every Payment event as from to, tagged with the
// HLD's number, and every quote the client agent refused as a row that moved nothing.
import type { BoardEvent } from "@fabswarm/core";
import { asPayment, asQuote } from "./events.ts";
import { classifyPayment } from "./money.ts";
import { describeAddress, describeName, type NameBook, type Party } from "./names.ts";

export interface FlowRow {
  seq: number;
  at: number;
  jobId: number;
  kind: "payment" | "refusal";
  mark: string; // ① ② ③ ④ ↺, ✗ for a refusal, + for funding, ? when not classifiable
  title: string;
  from: Party;
  to: Party | null;
  reason: string;
  amount: number | null; // tinybars; null for a refusal: nothing moved
  txId: string | null;
  refusal: { quoted: string; expected: number; reasons: string[]; signature: string } | null;
}

export interface FlowGroup {
  jobId: number; // 0: payments that belong to no job (faucet funding)
  rows: FlowRow[];
  paidOut: number; // fees and print payments: what left the participants for services. Escrow legs are not counted
}

export function buildFlow(events: readonly BoardEvent[], book: NameBook): FlowGroup[] {
  const groups = new Map<number, FlowGroup>();
  const add = (row: FlowRow) => {
    const g = groups.get(row.jobId) ?? { jobId: row.jobId, rows: [], paidOut: 0 };
    g.rows.push(row);
    groups.set(row.jobId, g);
  };

  for (const e of events) {
    const p = asPayment(e);
    if (p) {
      const cls = classifyPayment(p, book);
      add({
        seq: e.seq, at: e.ts, jobId: e.jobId, kind: "payment", mark: cls.mark, title: cls.title,
        from: describeAddress(book, p.from), to: describeAddress(book, p.to), reason: p.reason, amount: p.amount, txId: p.txId, refusal: null,
      });
      if (cls.kind === "fee" || cls.kind === "print" || cls.kind === "other") groups.get(e.jobId)!.paidOut += p.amount;
      continue;
    }
    const q = asQuote(e);
    if (q && !q.entry.ok) {
      add({
        seq: e.seq, at: q.entry.ts, jobId: e.jobId, kind: "refusal", mark: "✗", title: "REFUSED, no payment",
        from: describeAddress(book, q.entry.signer), to: describeName(book, q.entry.manufacturer), reason: q.entry.reasons.join(", "),
        amount: null, txId: null,
        refusal: { quoted: q.entry.amount, expected: q.entry.expected, reasons: q.entry.reasons, signature: q.signature },
      });
    }
  }

  const out = [...groups.values()];
  for (const g of out) g.rows.sort((a, b) => a.seq - b.seq);
  // Newest job first, like the board; funding (job 0) after every job.
  return out.sort((a, b) => (a.jobId === 0 ? 1 : b.jobId === 0 ? -1 : b.jobId - a.jobId));
}
