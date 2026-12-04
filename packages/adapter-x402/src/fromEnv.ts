// What a service or the kit would call when PCBX_PAYMENTS=x402 (not wired in yet; see README "Wiring plan").
// Every value comes from the environment: no facilitator URL, account or cap is built in. Errors name the variable
// and never contain the key.
import { HTTPFacilitatorClient } from "@x402/core/server";
import { HBAR_ASSET_ID, HEDERA_TESTNET_CAIP2, PrivateKey } from "@x402/hedera";
import { canonicalAccount, X402Payments, type X402PaymentsOptions } from "./buyer.ts";

export class X402ConfigError extends Error {
  readonly code = "BAD_CONFIG";
  readonly status = 400;
  readonly variable: string;
  constructor(variable: string, problem: string) {
    super(`${variable} ${problem}`);
    this.variable = variable;
  }
}

type Env = Record<string, string | undefined>;

export interface X402SellerConfig {
  facilitator: HTTPFacilitatorClient;
  network: typeof HEDERA_TESTNET_CAIP2;
  assetId: typeof HBAR_ASSET_ID;
}

// PCBX_X402_FACILITATOR_URL: the facilitator's base URL (it serves /supported, /verify, /settle).
export function x402SellerFromEnv(env: Env): X402SellerConfig {
  const raw = env.PCBX_X402_FACILITATOR_URL?.trim();
  if (!raw) throw new X402ConfigError("PCBX_X402_FACILITATOR_URL", "is required (the x402 facilitator's base URL)");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new X402ConfigError("PCBX_X402_FACILITATOR_URL", "is not a URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new X402ConfigError("PCBX_X402_FACILITATOR_URL", "must be an http(s) URL");
  return { facilitator: new HTTPFacilitatorClient({ url: raw }), network: HEDERA_TESTNET_CAIP2, assetId: HBAR_ASSET_ID };
}

// PCBX_HEDERA_ACCOUNT_ID (0.0.x), PCBX_HEDERA_PRIVATE_KEY (its ECDSA key, hex), PCBX_X402_MAX_TINYBARS (per-payment cap),
// PCBX_X402_FEE_PAYERS (comma-separated facilitator fee payer accounts the buyer accepts; never its own account).
export function x402BuyerFromEnv(env: Env, o: Pick<X402PaymentsOptions, "expectedPayTo" | "onBeforePaymentCreation">): X402Payments {
  const accountId = env.PCBX_HEDERA_ACCOUNT_ID?.trim();
  if (!accountId || !/^\d+\.\d+\.\d+$/.test(accountId)) throw new X402ConfigError("PCBX_HEDERA_ACCOUNT_ID", "must be a Hedera account id like 0.0.12345");
  const cap = env.PCBX_X402_MAX_TINYBARS?.trim();
  if (!cap || !/^[1-9][0-9]*$/.test(cap)) throw new X402ConfigError("PCBX_X402_MAX_TINYBARS", "must be a positive integer number of tinybars");
  const feePayers = (env.PCBX_X402_FEE_PAYERS ?? "").split(",").map((f) => f.trim()).filter(Boolean);
  if (feePayers.length === 0 || feePayers.some((f) => !/^\d+\.\d+\.\d+$/.test(f))) {
    throw new X402ConfigError("PCBX_X402_FEE_PAYERS", "must list the facilitator's fee payer accounts, comma-separated (0.0.x,0.0.y)");
  }
  if (feePayers.some((f) => canonicalAccount(f) === canonicalAccount(accountId))) throw new X402ConfigError("PCBX_X402_FEE_PAYERS", "must not contain the payer's own account");
  const keyText = env.PCBX_HEDERA_PRIVATE_KEY?.trim();
  if (!keyText) throw new X402ConfigError("PCBX_HEDERA_PRIVATE_KEY", "is required (the account's ECDSA private key, hex)");
  let privateKey: PrivateKey;
  try {
    privateKey = PrivateKey.fromStringECDSA(keyText.replace(/^0x/, ""));
  } catch {
    throw new X402ConfigError("PCBX_HEDERA_PRIVATE_KEY", "is not an ECDSA private key in hex"); // the parser's message is not passed on
  }
  return new X402Payments({ accountId, privateKey, maxAmountPerPayment: cap, allowedFeePayers: feePayers, ...o });
}
