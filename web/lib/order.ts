// The draft's order in words, as a fab's order summary reads: "5 boards, 1.6 mm, 1 oz copper, bare copper (no finish),
// no solder mask". The words come from core, so the page and the agent name options the same way.
import { optionLabel, type Order } from "@fabswarm/core";

export function describeOrder(o: Order): string {
  return [
    `${o.qty} ${o.qty === 1 ? "board" : "boards"}`,
    `${(o.thickness / 100).toFixed(1)} mm`,
    optionLabel("copper", String(o.copper)),
    optionLabel("finish", o.finish),
    optionLabel("mask", o.mask),
  ].join(", ");
}
