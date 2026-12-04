// Typed readers for the event log. The API is not trusted, and its event data is a loose record, so each
// reader checks the shape and returns null for anything that is not exactly what the board writes
// (services/api/src/{jobBoard,ledger,jobRoutes}.ts). A caller skips the nulls.
import { QuoteLogEntry, type BoardEvent } from "@fabswarm/core";

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

export const str = (d: Record<string, unknown>, k: string): string | null => (typeof d[k] === "string" ? (d[k] as string) : null);
export const int = (d: Record<string, unknown>, k: string): number | null =>
  typeof d[k] === "number" && Number.isSafeInteger(d[k]) ? (d[k] as number) : null;
export const bool = (d: Record<string, unknown>, k: string): boolean | null => (typeof d[k] === "boolean" ? (d[k] as boolean) : null);

export interface PaymentData {
  txId: string;
  from: string;
  to: string;
  amount: number; // tinybars
  reason: string;
  memo: Record<string, unknown> | null;
}

export function asPayment(e: BoardEvent): PaymentData | null {
  if (e.type !== "Payment") return null;
  const d = e.data;
  const txId = str(d, "txId");
  const from = str(d, "from");
  const to = str(d, "to");
  const amount = int(d, "amount");
  const reason = str(d, "reason");
  if (txId === null || from === null || to === null || reason === null || amount === null || amount < 0) return null;
  return { txId, from, to, amount, reason, memo: isRecord(d.memo) ? d.memo : null };
}

export interface QuoteEvent {
  seq: number;
  at: number; // when the API stored the log
  jobId: number;
  entry: QuoteLogEntry;
  signature: string; // EIP-191 signature over quoteLogDigest(entry)
}

export function asQuote(e: BoardEvent): QuoteEvent | null {
  if (e.type !== "QuoteLog") return null;
  const { signature, ...rest } = e.data;
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]{130}$/.test(signature)) return null;
  const parsed = QuoteLogEntry.safeParse(rest);
  if (!parsed.success) return null;
  return { seq: e.seq, at: e.ts, jobId: e.jobId, entry: parsed.data, signature };
}

export function quotesOf(events: readonly BoardEvent[], jobId?: number): QuoteEvent[] {
  const out: QuoteEvent[] = [];
  for (const e of events) {
    if (jobId !== undefined && e.jobId !== jobId) continue;
    const q = asQuote(e);
    if (q) out.push(q);
  }
  return out;
}

export function lastSeq(events: readonly BoardEvent[]): number {
  let max = 0;
  for (const e of events) if (e.seq > max) max = e.seq;
  return max;
}
