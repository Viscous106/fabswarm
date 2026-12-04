// The client agent's quote check (HLD §6.6). A quote is paid only if every check passes:
// a manufacturer that charges more than its own published rate card × the measured board is caught,
// even when its quote is the cheapest on offer. Quotes come from an untrusted 402 header, so they are
// schema-checked first and a malformed one is refused, never thrown.
import { bytesToString } from "viem";
import { z } from "zod";
import { hashBytes, hashJson, type Hex } from "./canonical.ts";
import { checkOrder, rejects, type OrderIssue } from "./order.ts";
import { price } from "./price.ts";
import { canMake } from "./rules.ts";
import { Hex32, RateCard, Report, type Order, type Rules } from "./schemas.ts";

const uint = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const QuoteExtra = z.strictObject({
  jobId: uint,
  layoutHash: Hex32,
  reportHash: Hex32,
  rateCardHash: Hex32,
  rateCardBlock: uint,
  // The manufacturer's own itemisation (v1: base, area, holes, extraLayers; v2: offer, engineering, board, options...).
  // Informational: the client recomputes the price itself and never trusts these numbers.
  breakdown: z
    .record(z.string().regex(/^[a-zA-Z]{1,32}$/), uint)
    .refine((b) => Object.keys(b).length <= 16, "at most 16 breakdown lines"),
  // x402 only: the facilitator's fee payer account, added to the 402 by the seller's x402 layer. Not part of the price or the
  // terms (the buyer checks it against its own allow-list when it signs), so the quote check just accepts its shape.
  feePayer: z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
});
export type QuoteExtra = z.infer<typeof QuoteExtra>;

// Shaped like x402 v2 PaymentRequirements, so phase 2 swaps the transport, not the data.
export const QuoteRequirements = z.strictObject({
  scheme: z.literal("exact"),
  network: z.string().min(1),
  asset: z.string().min(1),
  amount: z.string().regex(/^(0|[1-9][0-9]*)$/, "amount: tinybars as a decimal integer string"),
  payTo: z.string().min(1),
  maxTimeoutSeconds: uint.min(1),
  extra: QuoteExtra,
});
export type QuoteRequirements = z.infer<typeof QuoteRequirements>;

export type QuoteReason =
  | "MALFORMED"
  | "ASSET"
  | "JOB"
  | "LAYOUT_HASH"
  | "REPORT_HASH"
  | "REPORT_INVALID"
  | "CARD_HASH"
  | "CARD_STALE"
  | "AMOUNT"
  | "PAY_TO"
  | "RULES";

export interface VerifyQuoteInput {
  req: QuoteRequirements; // as decoded from the header: validated here, not trusted
  jobId: number; // the job the client is buying, from its own state, not from the quote
  expectedNetwork: string; // "local" in phase 1, "hedera:testnet" in phase 2
  expectedAsset: string; // "HBAR" in phase 1, "0.0.0" in phase 2
  winner: { layoutHash: Hex; reportHash: Hex };
  reportBytes: Uint8Array;
  cardAtBlock: RateCard | null;
  currentBlock: number; // block of the latest change to this manufacturer's rate-card record
  expectedPayTo: string;
  jobRules: Rules;
  mfrRules: Rules;
  order: Order; // the draft's order (orderOf(draft)): what is being bought, fixed by the job's draftHash
}

export interface QuoteVerdict {
  ok: boolean;
  expected: number;
  reasons: QuoteReason[];
  issues: OrderIssue[]; // the order check against this manufacturer: rejects (reason RULES) and surcharges, for the receipt
}

export function verifyQuote(i: VerifyQuoteInput): QuoteVerdict {
  const parsed = QuoteRequirements.safeParse(i.req);
  if (!parsed.success) return { ok: false, expected: 0, reasons: ["MALFORMED"], issues: [] };
  const req = parsed.data;
  const x = req.extra;
  const reasons: QuoteReason[] = [];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

  if (req.network !== i.expectedNetwork || req.asset !== i.expectedAsset) reasons.push("ASSET");

  const report = parseReport(i.reportBytes);
  if (!report) reasons.push("REPORT_INVALID");
  if (x.jobId !== i.jobId || (report && report.jobId !== i.jobId)) reasons.push("JOB");

  if (!same(x.layoutHash, i.winner.layoutHash)) reasons.push("LAYOUT_HASH");
  if (!same(x.reportHash, i.winner.reportHash) || !same(hashBytes(i.reportBytes), x.reportHash)) reasons.push("REPORT_HASH");

  const validCard = RateCard.safeParse(i.cardAtBlock);
  const card = validCard.success && same(hashJson(validCard.data), x.rateCardHash) ? validCard.data : null;
  if (!card) reasons.push("CARD_HASH");
  if (x.rateCardBlock !== i.currentBlock) reasons.push("CARD_STALE");

  // The card is the manufacturer's own number: a price that overflows is a quote nobody can confirm, so refuse it.
  // The order check comes first: an order the manufacturer cannot make has no fair price.
  const issues = card && report ? checkOrder({ card, features: report.features, order: i.order, jobRules: i.jobRules, mfrRules: i.mfrRules }) : [];
  // Capability is checked even when the card or the report is unusable, so a refusal always says if the job was out of reach.
  const cannot = !canMake(i.jobRules, i.mfrRules) || rejects(issues).length > 0;
  // Still price an order that cannot be made when the card can (the refusal then shows what the card says), but only
  // judge the amount of an order the manufacturer can make.
  let expected = 0;
  let priced = true;
  if (card && report) {
    try {
      expected = price(card, report.features, { order: i.order, rules: i.jobRules }).total;
    } catch {
      priced = false;
    }
  }
  if (card && report && !cannot && (!priced || req.amount !== String(expected))) reasons.push("AMOUNT");

  if (!sameAccount(req.payTo, i.expectedPayTo)) reasons.push("PAY_TO");
  if (cannot) reasons.push("RULES");

  return { ok: reasons.length === 0, expected, reasons, issues };
}

function parseReport(bytes: Uint8Array): Report | null {
  try {
    const r = Report.safeParse(JSON.parse(bytesToString(bytes)));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

// EVM addresses compare case-insensitively (checksum casing is not part of the identity);
// Hedera account ids ("0.0.x") compare exactly.
function sameAccount(a: string, b: string): boolean {
  const evm = /^0x[0-9a-fA-F]{40}$/;
  return evm.test(a) && evm.test(b) ? a.toLowerCase() === b.toLowerCase() : a === b;
}
