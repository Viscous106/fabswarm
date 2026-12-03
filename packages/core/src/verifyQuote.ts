// The client agent's quote check (HLD §6.6). A quote is paid only if every check passes:
// a manufacturer that charges more than its own published rate card × the measured board is caught,
// even when its quote is the cheapest on offer. Quotes come from an untrusted 402 header, so they are
// schema-checked first and a malformed one is refused, never thrown.
import { bytesToString } from "viem";
import { z } from "zod";
import { hashBytes, hashJson, type Hex } from "./canonical.ts";
import { price } from "./price.ts";
import { Hex32, RateCard, Report, type Rules } from "./schemas.ts";

const uint = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const QuoteExtra = z.strictObject({
  jobId: uint,
  layoutHash: Hex32,
  reportHash: Hex32,
  rateCardHash: Hex32,
  rateCardBlock: uint,
  breakdown: z.strictObject({ base: uint, area: uint, holes: uint, extraLayers: uint }),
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
}

export interface QuoteVerdict {
  ok: boolean;
  expected: number;
  reasons: QuoteReason[];
}

export function verifyQuote(i: VerifyQuoteInput): QuoteVerdict {
  const parsed = QuoteRequirements.safeParse(i.req);
  if (!parsed.success) return { ok: false, expected: 0, reasons: ["MALFORMED"] };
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

  const expected = card && report ? price(card, report.features).total : 0;
  if (card && report && req.amount !== String(expected)) reasons.push("AMOUNT");

  if (!sameAccount(req.payTo, i.expectedPayTo)) reasons.push("PAY_TO");
  if (!satisfies(i.jobRules, i.mfrRules)) reasons.push("RULES");

  return { ok: reasons.length === 0, expected, reasons };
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

// A board made to the job's rules can be made by this manufacturer only if the job is at least as strict.
function satisfies(job: Rules, mfr: Rules): boolean {
  return (
    job.minTrack >= mfr.minTrack &&
    job.minClearance >= mfr.minClearance &&
    job.minDrill >= mfr.minDrill &&
    job.edgeClearance >= mfr.edgeClearance &&
    job.maxWidth <= mfr.maxWidth &&
    job.maxHeight <= mfr.maxHeight &&
    job.layers <= mfr.layers
  );
}
