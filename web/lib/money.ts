// Money is integer tinybars everywhere (1 HBAR = 100,000,000). This file turns them into text people read, and
// sorts payments into the HLD's numbered flows (section 7).
import { lookupAddress, type NameBook } from "./names.ts";

export const TINYBARS_PER_HBAR = 100_000_000n;
export type Tinybars = number | bigint | string;

// A tinybar amount is a non-negative integer: a safe integer, a bigint, or a plain decimal string ("54348000").
export function parseTinybars(x: unknown): bigint | null {
  if (typeof x === "bigint") return x >= 0n ? x : null;
  if (typeof x === "number") return Number.isSafeInteger(x) && x >= 0 ? BigInt(x) : null;
  if (typeof x === "string" && /^(0|[1-9][0-9]*)$/.test(x)) return BigInt(x);
  return null;
}

const group = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export interface HbarOptions {
  maxDecimals?: number; // default 5
}

// 54348000 -> "0.54348", 67640000 -> "0.6764", 100000000 -> "1". Rounds to the nearest unit of the last shown
// decimal, trims trailing zeros, and never shows a non-zero amount as 0. A value that is not a valid amount is
// returned as it came, so a malformed quote is visible rather than hidden.
export function formatHbar(x: Tinybars, opts: HbarOptions = {}): string {
  const t = parseTinybars(x);
  if (t === null) return String(x);
  const decimals = Math.min(8, Math.max(1, Math.trunc(opts.maxDecimals ?? 5)));
  const step = 10n ** BigInt(8 - decimals);
  const units = (t + step / 2n) / step;
  if (t > 0n && units === 0n) return `<0.${"0".repeat(decimals - 1)}1`;
  const scale = 10n ** BigInt(decimals);
  const whole = group((units / scale).toString());
  const frac = (units % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac === "" ? whole : `${whole}.${frac}`;
}

// The exact integer, for tooltips: this is the number a stranger recomputes.
export function formatTinybars(x: Tinybars): string {
  const t = parseTinybars(x);
  return t === null ? String(x) : group(t.toString());
}

export type PaymentKind = "bounty" | "print" | "fee" | "award" | "refund" | "funding" | "deferred" | "withdrawal" | "other";

export interface PaymentClass {
  kind: PaymentKind;
  mark: string; // the HLD's number: ① bounty, ② print, ③ verification fee, ④ award, ↺ refund
  title: string;
}

export interface PaymentFacts {
  reason: string;
  from: string;
  to: string;
}

const TITLES: Record<Exclude<PaymentKind, "other">, PaymentClass> = {
  bounty: { kind: "bounty", mark: "①", title: "Bounty escrowed" },
  print: { kind: "print", mark: "②", title: "Print payment" },
  fee: { kind: "fee", mark: "③", title: "Verification fee" },
  award: { kind: "award", mark: "④", title: "Bounty to the winner" },
  refund: { kind: "refund", mark: "↺", title: "Bounty refunded" },
  funding: { kind: "funding", mark: "+", title: "Faucet funding" },
  // Chain mode only: the JobBoard contract could not pay a recipient at once, so it keeps the amount owed ...
  deferred: { kind: "deferred", mark: "⏸", title: "Payout deferred: owed in the contract" },
  // ... and the recipient takes it out later with a withdrawal, which belongs to no job.
  withdrawal: { kind: "withdrawal", mark: "⇩", title: "Withdrawn from the contract" },
};

// The ledger only records a reason; "402-payment" is both ② and ③, so those two are told apart by who was
// paid, as the registry resolves it. A payment to an unlisted address is left unclassified, never guessed.
export function classifyPayment(p: PaymentFacts, book: NameBook): PaymentClass {
  switch (p.reason) {
    case "bounty":
      return TITLES.bounty;
    case "award":
      return TITLES.award;
    case "refund":
      return TITLES.refund;
    case "faucet":
      return TITLES.funding;
    case "payout-deferred":
      return TITLES.deferred;
    case "withdrawal":
      return TITLES.withdrawal;
    case "402-payment": {
      const role = lookupAddress(book, p.to)?.role;
      if (role === "verifier") return TITLES.fee;
      if (role === "manufacturer") return TITLES.print;
      return { kind: "other", mark: "?", title: "402 payment to an unlisted address" };
    }
    default:
      return { kind: "other", mark: "?", title: p.reason };
  }
}
