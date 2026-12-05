// How a client weighs a manufacturer's on-chain rating against its price (the autopilot and the kit use the same rule).
//
//   average   the bounty-weighted average score (1..5); an agent nobody rated yet counts as NEUTRAL (3), so newcomers can
//             still win on price, and one rating cannot dominate (a rating moves the price by at most RATING_SPREAD).
//   effective amount * (1 - RATING_SPREAD * (average - 3) / 2): a 5-star manufacturer competes as if it were 10% cheaper,
//             a 1-star one as if 10% dearer. The client still PAYS the quoted amount; this only orders verified quotes.
import type { RatingScore } from "./ports.ts";

export const RATING_NEUTRAL = 3;
export const RATING_SPREAD = 0.2; // the whole 1..5 range spans 20% of the price

export function ratingAverage(s: RatingScore | null | undefined): number | null {
  if (!s || s.count === 0 || s.weight === 0n) return null;
  return Number((s.weightedSum * 1000n) / s.weight) / 1000;
}

export function effectivePrice(amount: number, s: RatingScore | null | undefined): number {
  const avg = ratingAverage(s) ?? RATING_NEUTRAL;
  return amount * (1 - (RATING_SPREAD * (avg - RATING_NEUTRAL)) / 4); // (avg - 3) / 4 is -0.5..0.5 across 1..5
}
