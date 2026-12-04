import { HTTPFacilitatorClient } from "@x402/core/server";
import { PrivateKey } from "@x402/hedera";
import { describe, expect, test } from "vitest";
import { X402Payments } from "../src/buyer.ts";
import { X402ConfigError, x402BuyerFromEnv, x402SellerFromEnv } from "../src/fromEnv.ts";

const caught = (f: () => unknown): X402ConfigError => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(X402ConfigError);
    return e as X402ConfigError;
  }
  throw new Error("did not throw");
};

describe("x402SellerFromEnv", () => {
  test("needs the facilitator URL from the environment (no built-in default) and pins hedera:testnet + HBAR", () => {
    expect(caught(() => x402SellerFromEnv({})).variable).toBe("PCBX_X402_FACILITATOR_URL");
    expect(caught(() => x402SellerFromEnv({ PCBX_X402_FACILITATOR_URL: "ftp://x" })).variable).toBe("PCBX_X402_FACILITATOR_URL");
    const s = x402SellerFromEnv({ PCBX_X402_FACILITATOR_URL: "https://facilitator.example/" });
    expect(s.facilitator).toBeInstanceOf(HTTPFacilitatorClient);
    expect(s.facilitator.url).toBe("https://facilitator.example");
    expect(s.network).toBe("hedera:testnet");
    expect(s.assetId).toBe("0.0.0");
  });
});

describe("x402BuyerFromEnv", () => {
  const key = PrivateKey.generateECDSA();
  const hex = key.toStringRaw();
  const env = { PCBX_HEDERA_ACCOUNT_ID: "0.0.1001", PCBX_HEDERA_PRIVATE_KEY: hex, PCBX_X402_MAX_TINYBARS: "100000000", PCBX_X402_FEE_PAYERS: "0.0.9000, 0.0.9001" };
  const opts = { expectedPayTo: () => "0.0.2002" };

  test("builds X402Payments from the account, the ECDSA key and the cap", () => {
    expect(x402BuyerFromEnv(env, opts)).toBeInstanceOf(X402Payments);
    expect(x402BuyerFromEnv({ ...env, PCBX_HEDERA_PRIVATE_KEY: `0x${hex}` }, opts)).toBeInstanceOf(X402Payments);
  });

  test.each([
    ["PCBX_HEDERA_ACCOUNT_ID", { PCBX_HEDERA_ACCOUNT_ID: undefined }],
    ["PCBX_HEDERA_ACCOUNT_ID", { PCBX_HEDERA_ACCOUNT_ID: "0x1234" }],
    ["PCBX_HEDERA_PRIVATE_KEY", { PCBX_HEDERA_PRIVATE_KEY: undefined }],
    ["PCBX_X402_MAX_TINYBARS", { PCBX_X402_MAX_TINYBARS: undefined }],
    ["PCBX_X402_MAX_TINYBARS", { PCBX_X402_MAX_TINYBARS: "$1" }],
    ["PCBX_X402_FEE_PAYERS", { PCBX_X402_FEE_PAYERS: undefined }],
    ["PCBX_X402_FEE_PAYERS", { PCBX_X402_FEE_PAYERS: "0.0.9000,not-an-account" }],
    ["PCBX_X402_FEE_PAYERS", { PCBX_X402_FEE_PAYERS: "0.0.1001" }],
    ["PCBX_X402_FEE_PAYERS", { PCBX_X402_FEE_PAYERS: "0.0.9000,0.0.01001" }],
  ])("a missing or malformed %s is a BAD_CONFIG error naming it", (variable, over) => {
    const e = caught(() => x402BuyerFromEnv({ ...env, ...over }, opts));
    expect(e.code).toBe("BAD_CONFIG");
    expect(e.variable).toBe(variable);
  });

  test("a malformed key is refused without the key appearing in the error", () => {
    const bad = `${hex.slice(0, 40)}zz${hex.slice(42)}`;
    const e = caught(() => x402BuyerFromEnv({ ...env, PCBX_HEDERA_PRIVATE_KEY: bad }, opts));
    expect(e.variable).toBe("PCBX_HEDERA_PRIVATE_KEY");
    expect(JSON.stringify({ m: e.message, s: e.stack })).not.toContain(bad.slice(0, 16));
  });
});
