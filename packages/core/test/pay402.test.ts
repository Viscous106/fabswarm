import { describe, expect, test } from "vitest";
import { decodeHeader, encodeHeader, HEADERS } from "../src/pay402.ts";

describe("402 header codec", () => {
  test("round-trips an object, including non-ASCII text", () => {
    const x = { x402Version: 2, accepts: [{ amount: "67640000", payTo: "0.0.1001" }], note: "Ω ✓" };
    expect(decodeHeader(encodeHeader(x))).toEqual(x);
  });

  test("encodes as standard base64 of the JSON text", () => {
    // '{"a":1}' in base64, computed with `printf '{"a":1}' | base64`
    expect(encodeHeader({ a: 1 })).toBe("eyJhIjoxfQ==");
  });

  test("throws on a header that is not base64 JSON", () => {
    expect(() => decodeHeader("%%%")).toThrow(/402 header/);
  });

  test("uses the x402 v2 header names", () => {
    expect(HEADERS).toEqual({ required: "PAYMENT-REQUIRED", signature: "PAYMENT-SIGNATURE", response: "PAYMENT-RESPONSE" });
  });
});
