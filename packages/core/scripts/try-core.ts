// Manual check of @fabswarm/core on the HLD demo numbers. Run from the repo root:
//   node packages/core/scripts/try-core.ts
// Change any value below and run it again to see how the results move.
import {
  canonicalize,
  commitment,
  decodeHeader,
  DEFAULT_ORDER,
  Draft,
  encodeHeader,
  hashJson,
  hashBytes,
  canonicalBytes,
  mergeRules,
  price,
  verifyQuote,
  type QuoteRequirements,
  type RateCardV1,
  type Report,
  type Rules,
} from "../src/index.ts";

const hbar = (tinybars: number) => `${(tinybars / 1e8).toFixed(5)} HBAR (${tinybars.toLocaleString("en")} tinybars)`;
const line = (title: string) => console.log(`\n── ${title} ${"─".repeat(Math.max(0, 70 - title.length))}`);

// HLD §9.4 rate cards and §9.2 rules (A1)
const millCard: RateCardV1 = { v: 1, base: 50_000_000, perCm2: 2_000_000, perHole: 100_000, perExtraLayer: 30_000_000 };
const simCard: RateCardV1 = { v: 1, base: 30_000_000, perCm2: 1_000_000, perHole: 50_000, perExtraLayer: 30_000_000 };
const a1: Rules = { v: 1, layers: 1, minTrack: 40, minClearance: 40, minDrill: 80, edgeClearance: 100, maxWidth: 10000, maxHeight: 7500 };

line("1. Canonical JSON and its hash");
const text = canonicalize(millCard);
console.log("mill rate card, canonical:", text);
console.log("keccak256:", hashJson(millCard));
console.log(`check it yourself: printf '%s' '${text}' | openssl dgst -keccak-256`);

line("2. Draft validation (HLD §9.1)");
const draft = {
  v: 1, title: "Sensor breakout", library: `0x${"ab".repeat(32)}`,
  parts: [{ ref: "J1", fp: "PinHeader_1x04_P2.54" }, { ref: "R1", fp: "R_1206" }, { ref: "D1", fp: "LED_1206" }],
  nets: [
    { name: "VCC", pins: ["J1.1", "R1.1"] },
    { name: "LED_A", pins: ["R1.2", "D1.1"] },
    { name: "GND", pins: ["J1.4", "D1.2"] },
  ],
  limits: { maxWidth: 6000, maxHeight: 4000 },
};
console.log("valid draft accepted:", Draft.safeParse(draft).success);
const broken = { ...draft, nets: [...draft.nets, { name: "OOPS", pins: ["Q9.1", "J1.1"] }] };
const r = Draft.safeParse(broken);
console.log("broken draft accepted:", r.success);
for (const issue of r.error?.issues ?? []) console.log("  •", issue.message);

line("3. Job rules = strictest manufacturer rules + draft limits");
console.log(mergeRules([a1, { ...a1, minTrack: 50 }], draft.limits));

line("4. Price on the demo board (812 mm², 14 holes, 1 layer)");
const features = { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 };
const millPrice = price(millCard, features);
const simPrice = price(simCard, features);
console.log("mill:", hbar(millPrice.total), millPrice.breakdown);
console.log("sim :", hbar(simPrice.total), simPrice.breakdown);

line("5. Quote check: the cheapest quote is caught, the honest one passes");
const H = (b: string) => `0x${b.repeat(32)}` as const;
const report: Report = {
  v: 1, jobId: 7, designer: "0x000000000000000000000000000000000000dead",
  layoutHash: H("11"), draftHash: hashJson(draft), rulesHash: hashJson(a1), image: "fabswarm-pipeline:dev",
  checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true },
  features, pass: true,
};
const reportBytes = canonicalBytes(report);
const reportHash = hashBytes(reportBytes);
const quote = (card: RateCardV1, cheat: number, payTo: string): QuoteRequirements => ({
  scheme: "exact", network: "local", asset: "HBAR", payTo, maxTimeoutSeconds: 60,
  amount: String(Math.round(price(card, features).total * cheat)),
  extra: { jobId: 7, layoutHash: report.layoutHash, reportHash, rateCardHash: hashJson(card), rateCardBlock: 1, breakdown: price(card, features).breakdown },
});
for (const [name, card, cheat, payTo] of [["mill", millCard, 1, "0.0.1001"], ["sim (SIMULATED, cheat ×1.4)", simCard, 1.4, "0.0.1002"]] as const) {
  const req = quote(card, cheat, payTo);
  const v = verifyQuote({
    req, jobId: 7, expectedNetwork: "local", expectedAsset: "HBAR",
    winner: { layoutHash: report.layoutHash, reportHash }, reportBytes,
    cardAtBlock: card, currentBlock: 1, expectedPayTo: payTo, jobRules: a1, mfrRules: a1, order: DEFAULT_ORDER,
  });
  console.log(`${name}: quoted ${hbar(Number(req.amount))}, card says ${hbar(v.expected)} → ${v.ok ? "PAY" : `REFUSE ${v.reasons.join(", ")}`}`);
}

line("6. Designer commitment (commit-reveal)");
console.log(commitment(7, "0x000000000000000000000000000000000000dEaD", H("11"), H("22")));
console.log("expected 0x36e8b463f35d59dfcd8f408e4eae9a37564665f1180035dfb0f7b04d2b37fe64 (computed with openssl)");

line("7. 402 header codec (x402 v2 names)");
const header = encodeHeader({ x402Version: 2, accepts: [quote(millCard, 1, "0.0.1001")] });
console.log("PAYMENT-REQUIRED:", `${header.slice(0, 60)}…`);
console.log("decodes back to amount:", decodeHeader<{ accepts: QuoteRequirements[] }>(header).accepts[0]?.amount);
