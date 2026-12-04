// The job board's rows: what a visitor needs to see about each job without opening it.
import type { BoardEvent, JobView } from "@fabswarm/core";
import { asPayment, asQuote } from "./events.ts";
import { classifyPayment } from "./money.ts";
import { describeAddress, normalizeAccount, type NameBook, type Party } from "./names.ts";

export interface BoardRow {
  job: JobView;
  designers: { committed: number; revealed: number; scored: number; passed: number };
  winner: Party | null;
  winnerArea: number | null; // mm2 of the winning board
  quotes: { refused: number; accepted: number };
  printPaid: { amount: number; to: Party } | null; // payment ②
  lastAt: number | null; // unix seconds of the job's latest event
}

export function boardRows(jobs: readonly JobView[], events: readonly BoardEvent[], book: NameBook): BoardRow[] {
  const byJob = new Map<number, BoardEvent[]>();
  for (const e of events) {
    const list = byJob.get(e.jobId) ?? [];
    list.push(e);
    byJob.set(e.jobId, list);
  }

  return jobs.map((job) => {
    const mine = byJob.get(job.jobId) ?? [];
    let refused = 0;
    let accepted = 0;
    let printPaid: BoardRow["printPaid"] = null;
    let lastAt: number | null = null;
    for (const e of mine) {
      lastAt = lastAt === null || e.ts > lastAt ? e.ts : lastAt;
      const q = asQuote(e);
      if (q) {
        if (q.entry.ok) accepted += 1;
        else refused += 1;
        continue;
      }
      const p = asPayment(e);
      if (p && classifyPayment(p, book).kind === "print") printPaid = { amount: p.amount, to: describeAddress(book, p.to) };
    }
    const winner = job.winner === null ? null : describeAddress(book, job.winner);
    const won = job.winner === null ? undefined : job.scores.find((s) => normalizeAccount(s.designer) === normalizeAccount(job.winner!));
    return {
      job,
      designers: {
        committed: job.commits.length,
        revealed: job.reveals.length,
        scored: job.scores.length,
        passed: job.scores.filter((s) => s.pass).length,
      },
      winner,
      winnerArea: won ? won.areaMm2 : null,
      quotes: { refused, accepted },
      printPaid,
      lastAt,
    };
  });
}
