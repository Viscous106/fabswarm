import { describe, expect, test } from "vitest";
import { hashJson } from "../src/canonical.ts";
import { QUOTE_LOG_TYPE, QuoteLogEntry, quoteLogDigest } from "../src/quoteLog.ts";

const entry: QuoteLogEntry = {
  jobId: 7, manufacturer: "sim.fabswarm.eth", ok: false, amount: "54348000", expected: 38820000, reasons: ["AMOUNT"],
  signer: "0x00000000000000000000000000000000000000c1", ts: 1700000000,
};

describe("quote log (the client agent's signed refusal or acceptance)", () => {
  test("the digest covers a type tag, so the signature can't be reused as anything else", () => {
    expect(QUOTE_LOG_TYPE).toBe("fabswarm.quoteLog.v1");
    expect(quoteLogDigest(entry)).toBe(hashJson({ type: QUOTE_LOG_TYPE, ...entry }));
    expect(quoteLogDigest(entry)).not.toBe(hashJson(entry));
  });

  test("the digest changes with the timestamp, so two identical verdicts are two logs", () => {
    expect(quoteLogDigest({ ...entry, ts: entry.ts + 1 })).not.toBe(quoteLogDigest(entry));
  });

  test("the schema is strict and wants a lowercase signer", () => {
    expect(QuoteLogEntry.safeParse(entry).success).toBe(true);
    expect(QuoteLogEntry.safeParse({ ...entry, signer: "0x00000000000000000000000000000000000000C1" }).success).toBe(false);
    expect(QuoteLogEntry.safeParse({ ...entry, note: "x" }).success).toBe(false);
    expect(QuoteLogEntry.safeParse({ ...entry, ts: -1 }).success).toBe(false);
  });
});
