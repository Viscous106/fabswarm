// Can this manufacturer make this order, and what will it cost extra? Checked the way a fab such as JLCPCB checks an
// order before quoting it: anything beyond its capability is rejected outright; anything inside it but beyond its
// standard is allowed with a surcharge. The manufacturer runs this before quoting, the client agent before paying and
// the website to explain a refusal, all on the same inputs: the manufacturer's published rules and rate card, the
// job's rules, the draft's order and the verifier's measured board.
import { canMake } from "./rules.ts";
import { chosenOption, fitsBox, offerFor, OPTION_KEYS, OPTIONAL_OPTION_KEYS, optionFee, optionLabel } from "./price.ts";
import type { Features, Order, RateCard, Rules } from "./schemas.ts";

export type OrderIssueCode =
  | "CAPABILITY" // the job allows features finer than the machine makes (track, clearance, drill, edge) or more layers
  | "LAYERS" // the board uses more copper layers than the machine makes
  | "SIZE_MIN"
  | "SIZE_MAX"
  | "QTY_MAX"
  | "OPTION" // an order option this manufacturer does not offer (thickness, copper, finish, mask, silk, tg, via, ...)
  | "SMALL_DRILL" // surcharge: holes below the standard size
  | "OPTION_FEE" // surcharge: an option with a price
  | "NO_OFFER"; // the special price does not apply (information, the tier price is used)

export interface OrderIssue {
  code: OrderIssueCode;
  severity: "reject" | "extra";
  message: string;
}

export interface OrderCheckInput {
  card: RateCard;
  features: Features;
  order: Order;
  jobRules: Rules;
  mfrRules: Rules;
}

const mm = (h: number): string => (h / 100).toFixed(h % 100 === 0 ? 0 : 2);

export function checkOrder({ card, features: f, order, jobRules, mfrRules }: OrderCheckInput): OrderIssue[] {
  const issues: OrderIssue[] = [];
  const reject = (code: OrderIssueCode, message: string) => issues.push({ code, severity: "reject", message });
  const extra = (code: OrderIssueCode, message: string) => issues.push({ code, severity: "extra", message });

  if (!canMake(jobRules, mfrRules)) {
    const finer: string[] = [];
    if (jobRules.minTrack < mfrRules.minTrack) finer.push(`track ${mm(jobRules.minTrack)} mm (makes ${mm(mfrRules.minTrack)})`);
    if (jobRules.minClearance < mfrRules.minClearance) finer.push(`clearance ${mm(jobRules.minClearance)} mm (makes ${mm(mfrRules.minClearance)})`);
    if (jobRules.minDrill < mfrRules.minDrill) finer.push(`drill ${mm(jobRules.minDrill)} mm (makes ${mm(mfrRules.minDrill)})`);
    if (jobRules.edgeClearance < mfrRules.edgeClearance) finer.push(`edge clearance ${mm(jobRules.edgeClearance)} mm (needs ${mm(mfrRules.edgeClearance)})`);
    if (jobRules.layers > mfrRules.layers) finer.push(`${jobRules.layers} layers (makes ${mfrRules.layers})`);
    if (jobRules.maxWidth > mfrRules.maxWidth || jobRules.maxHeight > mfrRules.maxHeight) finer.push(`boards up to ${mm(jobRules.maxWidth)} x ${mm(jobRules.maxHeight)} mm (takes ${mm(mfrRules.maxWidth)} x ${mm(mfrRules.maxHeight)})`);
    reject("CAPABILITY", `the job allows what this machine cannot make: ${finer.join("; ")}`);
  }
  if (f.layers > mfrRules.layers) reject("LAYERS", `the board has ${f.layers} copper layers; this machine makes ${mfrRules.layers}`);

  // A v1 card has no order form: capability is all there is to check, and an optional field the order sets cannot be met.
  if (card.v === 1) {
    for (const k of OPTIONAL_OPTION_KEYS) {
      const v = chosenOption(order, k);
      if (v !== undefined) reject("OPTION", `${optionLabel(k, v)} is not offered: this card has no order form`);
    }
    return issues;
  }

  const l = card.limits;
  if (f.width < l.minWidth || f.height < l.minHeight) reject("SIZE_MIN", `the board is ${mm(f.width)} x ${mm(f.height)} mm; the smallest taken is ${mm(l.minWidth)} x ${mm(l.minHeight)} mm`);
  if (!fitsBox(f.width, f.height, l.maxWidth, l.maxHeight)) reject("SIZE_MAX", `the board is ${mm(f.width)} x ${mm(f.height)} mm; the largest taken is ${mm(l.maxWidth)} x ${mm(l.maxHeight)} mm`);
  if (order.qty > l.maxQty) reject("QTY_MAX", `${order.qty} boards ordered; at most ${l.maxQty} per order`);

  for (const k of OPTION_KEYS) {
    const v = chosenOption(order, k);
    if (v === undefined) continue; // not specified: the manufacturer's standard
    const o = optionFee(card, k, v);
    if (!o) reject("OPTION", `${optionLabel(k, v)} is not offered`);
    else if (o.fee > 0) extra("OPTION_FEE", `${optionLabel(k, v)} costs extra`);
  }
  if (card.smallDrill && jobRules.minDrill < card.smallDrill.below) {
    extra("SMALL_DRILL", `holes from ${mm(jobRules.minDrill)} mm are allowed; below ${mm(card.smallDrill.below)} mm costs extra`);
  }
  if (card.offer && !issues.some((i) => i.severity === "reject")) {
    const o = offerFor(card, f, order);
    if (o.price === null) extra("NO_OFFER", `no special price: ${o.reason}`);
  }
  return issues;
}

export const rejects = (issues: OrderIssue[]): OrderIssue[] => issues.filter((i) => i.severity === "reject");
