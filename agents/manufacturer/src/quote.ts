// How a manufacturer prices a board: its published rate card applied to the verifier's measured features (HLD §9.4),
// bound to the job, the layout and the report it was computed from. Pure and deterministic, so the client agent's
// verifyQuote can recompute it and so a quote asked for twice is byte-for-byte the same (the paid retry is
// checked against a fresh call).
//
// `cheat` exists for the demo only: the SIMULATED manufacturer publishes an honest breakdown but charges
// cheat x the total. Honest manufacturers pass 1.
import { hashJson, price, type Hex, type Order, type QuoteRequirements, type RateCard, type Report, type Rules } from "@fabswarm/core";

export interface QuoteInput {
  jobId: number;
  layoutHash: Hex;
  reportHash: Hex;
  report: Pick<Report, "features">;
  card: RateCard;
  cardBlock: number; // the registry block this card was read at; the client refuses a quote whose block is stale
  payTo: string;
  cheat: number;
  network: string;
  asset: string;
  order: Order; // the draft's order (orderOf(draft)); a v2 card prices it
  jobRules: Rules; // the job's rules: the declared spec (a v2 card's small-hole surcharge reads minDrill)
}

export function buildQuote(i: QuoteInput): QuoteRequirements {
  if (!Number.isFinite(i.cheat) || i.cheat <= 0) throw new RangeError(`cheat must be a positive finite number, got ${i.cheat}`);
  const { total, breakdown } = price(i.card, i.report.features, { order: i.order, rules: i.jobRules });
  const amount = Math.round(total * i.cheat);
  if (!Number.isSafeInteger(amount)) throw new RangeError("quote amount is not a safe integer");
  return {
    scheme: "exact",
    network: i.network,
    asset: i.asset,
    amount: String(amount),
    payTo: i.payTo,
    maxTimeoutSeconds: 120,
    extra: { jobId: i.jobId, layoutHash: i.layoutHash, reportHash: i.reportHash, rateCardHash: hashJson(i.card), rateCardBlock: i.cardBlock, breakdown },
  };
}
