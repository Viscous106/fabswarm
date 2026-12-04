import { describe, expect, test } from "vitest";
import { toBytes } from "viem";
import { canonicalBytes, hashBytes, hashJson } from "../src/canonical.ts";
import type { RateCard, Report, Rules } from "../src/schemas.ts";
import { verifyQuote, type QuoteRequirements, type VerifyQuoteInput } from "../src/verifyQuote.ts";

const H = (b: string) => `0x${b.repeat(32)}` as const;
const millCard: RateCard = { v: 1, base: 50_000_000, perCm2: 2_000_000, perHole: 100_000, perExtraLayer: 30_000_000 };
const simCard: RateCard = { v: 1, base: 30_000_000, perCm2: 1_000_000, perHole: 50_000, perExtraLayer: 30_000_000 };
const a1: Rules = { v: 1, layers: 1, minTrack: 40, minClearance: 40, minDrill: 80, edgeClearance: 100, maxWidth: 10000, maxHeight: 7500 };
const report: Report = {
  v: 1, jobId: 7, designer: "0x000000000000000000000000000000000000dead",
  layoutHash: H("11"), draftHash: H("22"), rulesHash: H("33"), image: "pcbx-pipeline:dev",
  checks: { parts: true, geometry: true, nets: true, drcErrors: 0, unconnected: 0, outline: true, layers: true },
  features: { areaMm2: 812, width: 3400, height: 2390, holes: 14, layers: 1 },
  pass: true,
};
const reportBytes = canonicalBytes(report);
const reportHash = hashBytes(reportBytes);

function quote(card: RateCard, amount: string, over: Partial<QuoteRequirements["extra"]> = {}): QuoteRequirements {
  return {
    scheme: "exact", network: "local", asset: "HBAR", amount, payTo: "0.0.1001", maxTimeoutSeconds: 60,
    extra: {
      jobId: 7, layoutHash: report.layoutHash, reportHash, rateCardHash: hashJson(card), rateCardBlock: 3,
      breakdown: { base: card.base, area: 0, holes: 0, extraLayers: 0 }, ...over,
    },
  };
}

function input(over: Partial<VerifyQuoteInput> = {}): VerifyQuoteInput {
  return {
    req: quote(millCard, "67640000"),
    jobId: 7, expectedNetwork: "local", expectedAsset: "HBAR",
    winner: { layoutHash: report.layoutHash, reportHash },
    reportBytes, cardAtBlock: millCard, currentBlock: 3, expectedPayTo: "0.0.1001", jobRules: a1, mfrRules: a1,
    ...over,
  };
}

// Simulates a quote decoded from an untrusted PAYMENT-REQUIRED header.
const untrusted = (q: unknown) => q as QuoteRequirements;

describe("verifyQuote", () => {
  test("accepts the honest mill quote", () => {
    expect(verifyQuote(input())).toEqual({ ok: true, expected: 67_640_000, reasons: [] });
  });

  test("refuses the simulated cheater's ×1.4 quote with AMOUNT", () => {
    const r = verifyQuote(input({ req: quote(simCard, "54348000"), cardAtBlock: simCard }));
    expect(r.ok).toBe(false);
    expect(r.reasons).toContain("AMOUNT");
    expect(r.expected).toBe(38_820_000);
  });

  test("a rate card whose arithmetic overflows is refused, never thrown (the quote came from an untrusted manufacturer)", () => {
    const huge: RateCard = { v: 1, base: 1, perCm2: Number.MAX_SAFE_INTEGER, perHole: 1, perExtraLayer: 1 };
    let r: ReturnType<typeof verifyQuote> | undefined;
    expect(() => (r = verifyQuote(input({ req: quote(huge, "0"), cardAtBlock: huge })))).not.toThrow();
    expect(r?.ok).toBe(false);
    expect(r?.reasons).toContain("AMOUNT");
  });

  test("refuses a card that is no longer the current one", () => {
    const r = verifyQuote(input({ req: quote(millCard, "67640000", { rateCardBlock: 2 }), currentBlock: 3 }));
    expect(r.reasons).toEqual(["CARD_STALE"]);
  });

  test("refuses a card whose hash does not match the quote", () => {
    expect(verifyQuote(input({ cardAtBlock: simCard })).reasons).toContain("CARD_HASH");
  });

  test("refuses when no card exists at the quoted block", () => {
    const r = verifyQuote(input({ cardAtBlock: null }));
    expect(r.ok).toBe(false);
    expect(r.reasons).toContain("CARD_HASH");
  });

  test("treats a card that is not a valid rate card as CARD_HASH instead of throwing", () => {
    const bad = { ...millCard, perCm2: 1.5 } as RateCard;
    expect(verifyQuote(input({ cardAtBlock: bad })).reasons).toContain("CARD_HASH");
  });

  test("refuses a payTo that is not the manufacturer's listed account", () => {
    expect(verifyQuote(input({ expectedPayTo: "0.0.9999" })).reasons).toEqual(["PAY_TO"]);
  });

  test("accepts an EVM-address payTo that differs from the listed one only in letter case", () => {
    const req = { ...quote(millCard, "67640000"), payTo: "0x000000000000000000000000000000000000dead" };
    expect(verifyQuote(input({ req, expectedPayTo: "0x000000000000000000000000000000000000dEaD" })).ok).toBe(true);
  });

  test("refuses report bytes that don't hash to the quoted reportHash", () => {
    const tampered = canonicalBytes({ ...report, features: { ...report.features, areaMm2: 1 } });
    expect(verifyQuote(input({ reportBytes: tampered })).reasons).toContain("REPORT_HASH");
  });

  test("refuses a quote for a report that is not the winner's", () => {
    expect(verifyQuote(input({ winner: { layoutHash: report.layoutHash, reportHash: H("99") } })).reasons).toContain("REPORT_HASH");
  });

  test("refuses a quote for a layout that is not the winner's", () => {
    expect(verifyQuote(input({ winner: { layoutHash: H("98"), reportHash } })).reasons).toContain("LAYOUT_HASH");
  });

  test("refuses when the job's rules are looser than the manufacturer's", () => {
    expect(verifyQuote(input({ jobRules: { ...a1, minTrack: 30 } })).reasons).toEqual(["RULES"]);
  });

  test("refuses an amount that is not a whole number of tinybars", () => {
    expect(verifyQuote(input({ req: quote(millCard, "6.764e7") })).reasons).toEqual(["MALFORMED"]);
  });

  test("refuses report bytes that are not a valid report", () => {
    const junk = toBytes("not json");
    const r = verifyQuote(input({ reportBytes: junk, winner: { layoutHash: report.layoutHash, reportHash: hashBytes(junk) }, req: quote(millCard, "67640000", { reportHash: hashBytes(junk) }) }));
    expect(r.ok).toBe(false);
    expect(r.reasons).toContain("REPORT_INVALID");
  });

  test("refuses a quote priced in another asset or on another network", () => {
    expect(verifyQuote(input({ req: { ...quote(millCard, "67640000"), asset: "WBTC" } })).reasons).toEqual(["ASSET"]);
    expect(verifyQuote(input({ req: { ...quote(millCard, "67640000"), network: "ethereum-mainnet" } })).reasons).toEqual(["ASSET"]);
  });

  test("refuses a quote that names a different job than the one being bought", () => {
    expect(verifyQuote(input({ req: quote(millCard, "67640000", { jobId: 8 }) })).reasons).toContain("JOB");
  });

  test("refuses a quote whose report belongs to a different job", () => {
    expect(verifyQuote(input({ jobId: 8, req: quote(millCard, "67640000", { jobId: 8 }) })).reasons).toContain("JOB");
  });

  describe("malformed quotes are refused with MALFORMED, never thrown", () => {
    const honest = quote(millCard, "67640000");
    const cases: [string, unknown][] = [
      ["a scheme other than exact", { ...honest, scheme: "upto" }],
      ["a missing layoutHash", { ...honest, extra: { ...honest.extra, layoutHash: undefined } }],
      ["a null extra", { ...honest, extra: null }],
      ["a numeric amount", { ...honest, amount: 67640000 }],
      ["an array amount", { ...honest, amount: ["67640000"] }],
      ["an uppercase 0X hash", { ...honest, extra: { ...honest.extra, reportHash: `0X${reportHash.slice(2)}` } }],
      ["an unknown extra key", { ...honest, extra: { ...honest.extra, note: "trust me" } }],
    ];
    for (const [name, req] of cases) {
      test(name, () => {
        expect(verifyQuote(input({ req: untrusted(req) }))).toEqual({ ok: false, expected: 0, reasons: ["MALFORMED"] });
      });
    }
  });
});
