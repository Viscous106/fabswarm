import { describe, expect, test } from "vitest";
import { PaymentRequirements } from "../src/payments.ts";

const fee = { scheme: "exact", network: "local", asset: "HBAR", amount: "10000000", payTo: "0x00000000000000000000000000000000000000fe", maxTimeoutSeconds: 60, extra: { jobId: 1, designer: "0x00000000000000000000000000000000000000d1" } };

describe("PaymentRequirements (any 402 payment: verifier fee or print quote)", () => {
  test("accepts a verifier-fee requirement with its own extra fields", () => {
    expect(PaymentRequirements.safeParse(fee).success).toBe(true);
  });

  test("rejects a non-decimal amount and a scheme other than exact", () => {
    expect(PaymentRequirements.safeParse({ ...fee, amount: 10000000 }).success).toBe(false);
    expect(PaymentRequirements.safeParse({ ...fee, amount: "1e7" }).success).toBe(false);
    expect(PaymentRequirements.safeParse({ ...fee, scheme: "upto" }).success).toBe(false);
  });

  test("rejects an unknown top-level key", () => {
    expect(PaymentRequirements.safeParse({ ...fee, bonus: 1 }).success).toBe(false);
  });
});
