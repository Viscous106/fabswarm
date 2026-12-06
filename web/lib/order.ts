// The draft's order in words, as a fab's order summary reads: "5 boards, 1.6 mm, 1 oz copper, bare copper (no finish),
// no solder mask". The words come from core, so the page and the agent name options the same way. The optional fields
// (silkscreen, TG, vias, ...) are appended only when the order sets them.
import { chosenOption, type Draft, OPTIONAL_OPTION_KEYS, optionLabel, type Order } from "@fabswarm/core";

export function describeOrder(o: Order): string {
  return [
    `${o.qty} ${o.qty === 1 ? "board" : "boards"}`,
    `${(o.thickness / 100).toFixed(1)} mm`,
    optionLabel("copper", String(o.copper)),
    optionLabel("finish", o.finish),
    optionLabel("mask", o.mask),
    ...OPTIONAL_OPTION_KEYS.flatMap((k) => {
      const v = chosenOption(o, k);
      return v === undefined ? [] : [optionLabel(k, v)];
    }),
  ].join(", ");
}

// The board spec the draft declares, for the job page: the size limits and each declared limit, or the default words
// when the draft declares none (the job then takes the strictest of the listed manufacturers' rules).
export const NO_SPEC = "strictest of listed manufacturers";

export function describeSpec(l: Draft["limits"]): string {
  const mm = (h: number) => (h / 100).toFixed(2).replace(/\.?0+$/, "");
  const declared = [
    l.layers === undefined ? null : `${l.layers} ${l.layers === 1 ? "layer" : "layers"}`,
    l.minTrack === undefined ? null : `min track ${mm(l.minTrack)} mm`,
    l.minClearance === undefined ? null : `min spacing ${mm(l.minClearance)} mm`,
    l.minDrill === undefined ? null : `min hole ${mm(l.minDrill)} mm`,
  ].filter((x): x is string => x !== null);
  return declared.length === 0 ? NO_SPEC : declared.join(", ");
}
