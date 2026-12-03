// The one price formula (HLD §9.4). The client, the manufacturer and the website all call this,
// so a quote can be recomputed by anyone from the rate card and the verifier's measured features.
import type { Features, RateCard } from "./schemas.ts";

export interface Price {
  total: number;
  breakdown: { base: number; area: number; holes: number; extraLayers: number };
}

export function price(card: RateCard, f: Features): Price {
  const breakdown = {
    base: card.base,
    area: Math.floor((safe(f.areaMm2 * card.perCm2) + 99) / 100), // ceil(areaMm2 · perCm2 / 100) in integers
    holes: safe(f.holes * card.perHole),
    extraLayers: safe(Math.max(0, f.layers - 1) * card.perExtraLayer),
  };
  return { total: safe(breakdown.base + breakdown.area + breakdown.holes + breakdown.extraLayers), breakdown };
}

function safe(n: number): number {
  if (!Number.isSafeInteger(n)) throw new RangeError(`price: unsafe integer arithmetic (${n})`);
  return n;
}
