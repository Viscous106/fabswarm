// The buyer side of the 402 flow, shared by payAndPrint and requestVerification.
//
//   askForQuote  POST the unpaid request, read the PAYMENT-REQUIRED requirement out of the 402
//   purchase     quote (fresh 402 + verification) -> reserve -> pay -> keep the reference -> paid retry
//
// Money safety, in order:
//  1. Nothing unverified is paid: the caller's quote() returns the problems it found, and any problem stops here.
//  2. The spend is RESERVED in the same synchronous step as its budget check (no await in between), so parallel
//     tool calls cannot both pass; the reservation is saved before the money is sent.
//  3. The phase-1 ledger moves money BEFORE the seller agrees to deliver. So once the payment is made its reference and
//     the hash of the requirements are saved, and a retryable failure (network error, 5xx, 409 PAYMENT_PENDING /
//     VERIFY_IN_PROGRESS) is resumed on the next call by presenting the SAME reference, if a fresh, verified quote is
//     identical. A quote that changed means the earlier payment is lost to the human to resolve; it is never paid again.
//     (Phase 2's x402 settles after delivery, which removes this class of loss.)
import { decodeHeader, encodeHeader, hashJson, HEADERS, RemoteError, type Hex, type PaymentRequired, type PaymentRequirements } from "@fabswarm/core";
import { fetchOf, lowerAddress, type KitCtx } from "./ctx.ts";
import type { SpendKind } from "./budget.ts";
import type { PaidEntry } from "./state.ts";

export class QuoteRefused extends Error {
  readonly status: number;
  readonly code: string;
  constructor(who: string, status: number, code: string) {
    super(`${who} refused to quote: ${code} (HTTP ${status})`);
    this.status = status;
    this.code = code;
  }
}

async function post(ctx: KitCtx, url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetchOf(ctx)(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
}

async function codeOf(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { code?: unknown };
    return typeof j.code === "string" ? j.code : `HTTP_${res.status}`;
  } catch {
    return `HTTP_${res.status}`;
  }
}

// The first requirement of a 402, exactly as the server sent it (unvalidated). Anything but a 402 is a refusal.
export async function askForQuote(ctx: KitCtx, who: string, url: string, body: unknown): Promise<unknown> {
  const res = await post(ctx, url, body);
  if (res.status !== 402) throw new QuoteRefused(who, res.status, await codeOf(res));
  const header = res.headers.get(HEADERS.required);
  let accepts: unknown;
  try {
    accepts = header ? decodeHeader<PaymentRequired>(header).accepts?.[0] : undefined;
  } catch (e) {
    throw new Error(`${who} sent a 402 with an unreadable ${HEADERS.required} header: ${(e as Error).message}`);
  }
  if (!accepts) throw new Error(`${who} sent a 402 with no payment requirement`);
  return accepts;
}

export interface Paid {
  paymentRef: string;
  amount: number;
  body: unknown;
  transactionId: string | null;
  resumed: boolean; // true when an earlier payment was delivered by this call and nothing was paid now
  warning?: string;
}

// What a caller's quote() returns: the requirement as the seller sent it, and what is wrong with it (empty = verified).
export interface Quoted {
  req: PaymentRequirements;
  problems: string[];
  detail?: string;
  payee?: string; // the payee the CALLER verified against the registry; a signing port (x402) pays only to it
}

export interface PurchaseOptions {
  who: string;
  url: string;
  body: unknown;
  jobId: number;
  fp: Hex; // jobFingerprint of the job instance: payment records are looked up by it, never by the number alone
  kind: Exclude<SpendKind, "bounty">;
  quote: () => Promise<Quoted>;
}

const RETRYABLE_409 = new Set(["PAYMENT_PENDING", "VERIFY_IN_PROGRESS"]);
const what = (o: PurchaseOptions) => (o.kind === "verify" ? `the verifier fee for job ${o.jobId}` : `the print of job ${o.jobId}`);

// The ledger rejected the transfer with an HTTP answer: it is atomic, so no money moved. Anything else (a network
// error, a 5xx, an unreadable 2xx) leaves it unknown.
export function provablyNotPaid(e: unknown): boolean {
  return e instanceof RemoteError && e.status >= 400 && e.status < 500 && e.code !== "BAD_RESPONSE";
}

// A signing port (x402) hands out a bearer payload as its paymentRef: log its display form, send its header form.
const shown = (ctx: KitCtx, ref: string): string => ctx.ports.payments.display?.(ref) ?? ref;
const isSigning = (ctx: KitCtx): boolean => typeof ctx.ports.payments.signatureHeader === "function";

// What a resume compares: the requirements without the facilitator's fee payer, which it may rotate between two 402s and
// which the signed transaction does not make the seller's terms. Without a feePayer (phase 1) this is the requirement itself.
function bindingOf(req: PaymentRequirements): PaymentRequirements {
  const { feePayer: _feePayer, ...extra } = (req.extra ?? {}) as Record<string, unknown>;
  return { ...req, extra };
}

export async function purchase(ctx: KitCtx, o: PurchaseOptions): Promise<Paid> {
  const b = ctx.budget;
  b.assertUsable();
  let quoted: Quoted | null = null;
  try {
    quoted = await o.quote();
  } catch (e) {
    // A seller that already started on our paid reference answers the unpaid request with ALREADY_PAID. If we hold an
    // entry for this job that is expected: a pending one is resumed below with its stored reference, any other is
    // explained by the budget's refusal below. Nothing new is paid either way.
    if (!(b.lookup(o.kind, o.jobId, o.fp) && e instanceof QuoteRefused && e.code === "ALREADY_PAID")) throw e;
  }

  // ---- From here to reserve() nothing is awaited: the check and the claim are one step.
  // Only a record of THIS job instance is resumed; a legacy record cannot be told apart, so it blocks (below) and is never resumed.
  const held = b.lookup(o.kind, o.jobId, o.fp);
  if (held && !held.legacy && held.entry.status === "pending-delivery") return resume(ctx, o, held.key, held.entry, quoted);

  if (!quoted) {
    b.authorize(held!.entry.amount, o.jobId, o.kind, o.fp); // an entry exists: this throws, saying what state that payment is in
    throw new Error("no quote");
  }
  if (quoted.problems.length) {
    throw new Error(`unverified quote from ${o.who} for job ${o.jobId}: ${quoted.problems.join("; ")}${quoted.detail ?? ""}. Nothing was paid. Never pay an unverified quote.`);
  }
  const req = quoted.req;
  let reqHash: `0x${string}`;
  try {
    reqHash = hashJson(bindingOf(req));
  } catch {
    throw new Error(`unverified quote from ${o.who} for job ${o.jobId}: the requirement is not canonical JSON. Nothing was paid.`);
  }
  const amount = Number(req.amount);
  const key = b.reserve(amount, o.jobId, o.kind, undefined, o.fp); // throws "... ask the human" when over budget or already paid / reserved

  let paymentRef: string;
  try {
    ({ paymentRef } = await ctx.ports.payments.pay(req, lowerAddress(ctx), quoted.payee ? { payTo: quoted.payee } : undefined));
  } catch (e) {
    if (provablyNotPaid(e)) {
      b.release(key);
      throw e;
    }
    throw new Error(
      `The payment of ${amount} tinybars for ${what(o)} may have been made: ${(e as Error).message}. It stays reserved in the kit's state and is NOT retried. ` +
        `Do NOT pay again: ask the human to check the ledger.`,
    );
  }

  // Money has moved. Keep the reference and the hash of what was paid, so a failed delivery can be resumed with the same payment.
  let warning: string | undefined;
  try {
    b.update(key, { status: "pending-delivery", ref: shown(ctx, paymentRef), ...(isSigning(ctx) ? { sig: paymentRef } : {}), reqHash, req: req as unknown as Record<string, unknown> });
  } catch (e) {
    warning = `payment ${shown(ctx, paymentRef)} was made but its details could not be saved: ${(e as Error).message}`;
  }
  const paid = await deliver(ctx, o, key, paymentRef, amount, false);
  return warning ? { ...paid, warning } : paid;
}

async function resume(ctx: KitCtx, o: PurchaseOptions, key: string, held: PaidEntry, quoted: Quoted | null): Promise<Paid> {
  const ref = held.sig ?? held.ref!; // an x402 payment is resent as the signed payload it was
  const lost = (why: string) =>
    new Error(
      `The earlier payment ${shown(ctx, ref)} (${held.amount} tinybars) for ${what(o)} could not be resumed: ${why}. That payment is lost until it is resolved. ` +
        `Do NOT pay again: ask the human.`,
    );
  if (quoted) {
    if (quoted.problems.length) throw lost(`the seller's quote is no longer verified (${quoted.problems.join("; ")})`);
    let hash: string | null = null;
    try {
      hash = hashJson(bindingOf(quoted.req));
    } catch {
      // not canonical: cannot match
    }
    if (hash !== held.reqHash) throw lost("the seller's quote changed after it was paid");
  }
  return deliver(ctx, o, key, ref, held.amount, true);
}

// The paid retry. Retryable failures leave the entry pending-delivery; any other failure marks it lost.
// Under x402 (a signing port) nothing has moved yet when this is called: the seller settles AFTER it delivers. So a 402
// here means "not paid by this payload" (the reservation is released and the next call signs afresh), except
// PAYMENT_USED (that payload is already spent: lost, ask the human). A 502 SETTLEMENT_UNKNOWN or 409 PAYMENT_PENDING
// may have landed: the SAME payload is resent, never a fresh one.
async function deliver(ctx: KitCtx, o: PurchaseOptions, key: string, paymentRef: string, amount: number, resumed: boolean): Promise<Paid> {
  const b = ctx.budget;
  const ref = shown(ctx, paymentRef);
  const retryHint = `Call it again to retry delivery: the same payment ${ref} is presented, nothing is paid twice. If it keeps failing, ask the human.`;
  const header = ctx.ports.payments.signatureHeader?.(paymentRef) ?? encodeHeader({ paymentRef });
  let res: Response;
  try {
    res = await post(ctx, o.url, o.body, { [HEADERS.signature]: header });
  } catch (e) {
    throw new Error(`Paid ${amount} tinybars (payment ${ref}) but the request to ${o.who} failed: ${(e as Error).message}. ${retryHint}`);
  }
  if (!res.ok) {
    const code = await codeOf(res);
    if (isSigning(ctx) && res.status === 402 && code !== "PAYMENT_USED") {
      try {
        b.release(key);
      } catch (e) {
        throw new Error(`${o.who} did not take the signed payment for ${what(o)} (402 ${code}), so it was NOT paid, but the reservation could not be released: ${(e as Error).message}. Ask the human.`);
      }
      throw new Error(`${o.who} did not take the signed payment for ${what(o)} (402 ${code}). Nothing was paid; the reservation is released. Call it again to quote and sign afresh.`);
    }
    if (res.status >= 500 || (res.status === 409 && RETRYABLE_409.has(code))) {
      throw new Error(`Paid ${amount} tinybars (payment ${ref}) but ${o.who} answered ${res.status} ${code}. ${retryHint}`);
    }
    let warning = "";
    try {
      b.update(key, { status: "lost", note: `${res.status} ${code}` });
    } catch (e) {
      warning = ` (and that could not be saved: ${(e as Error).message})`;
    }
    throw new Error(
      `Paid ${amount} tinybars (payment ${ref}) but ${o.who} refused the delivery for good: ${res.status} ${code}. That payment is LOST until it is resolved${warning}. ` +
        `Do NOT pay again for ${what(o)}: ask the human (payment reference ${ref}).`,
    );
  }
  let warning: string | undefined;
  try {
    b.update(key, { status: "paid" });
  } catch (e) {
    warning = `delivered, but the paid status could not be saved: ${(e as Error).message}`;
  }
  // The receipt: the phase-1 ledger sends { transactionId }, x402 sends its settlement { success, transaction, network, payer }.
  let transactionId: string | null = null;
  try {
    const receipt = decodeHeader<{ transactionId?: unknown; transaction?: unknown }>(res.headers.get(HEADERS.response) ?? "");
    if (typeof receipt.transactionId === "string") transactionId = receipt.transactionId;
    else if (typeof receipt.transaction === "string") transactionId = receipt.transaction;
  } catch {
    // no readable receipt: the 200 and the payment reference are what matter in phase 1
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(`${o.who} accepted payment ${ref} (HTTP ${res.status}) but its answer was unreadable. The payment is final; do not pay again. Ask the human.`);
  }
  return { paymentRef: ref, amount, body, transactionId, resumed, ...(warning ? { warning } : {}) };
}
