// Buyer side of x402 v2 on Hedera: a PaymentsPort that SIGNS a payment and never submits it.
//
// pay(req, payer) returns { paymentRef }, and under x402 that paymentRef IS the value of the PAYMENT-SIGNATURE header:
// base64(JSON(PaymentPayload)), where PaymentPayload = { x402Version: 2, resource, accepted: req, payload: { transaction } }
// and `transaction` is a base64 Hedera TransferTransaction (payer -amount, payTo +amount), frozen with the
// facilitator's fee payer as the transaction-id account and signed by the payer only. No money moves here: the seller's
// facilitator adds the fee payer's signature and submits it after the seller's handler succeeded. Until then the
// transaction can be dropped; it also expires on its own (Hedera's validity window, 120 s from its valid-start).
//
// Spend controls, in two independent layers (each is tested alone):
//   1. checkSpend(): exactly { network: "hedera:testnet", asset: "0.0.0" (HBAR) }, amount <= maxAmountPerPayment,
//      payTo === the payee the CALLER expects (from its own registry lookup, never from the 402), and extra.feePayer on
//      the caller's allow-list (PCBX_X402_FEE_PAYERS) and neither the payer nor payTo. A fee payer the seller controls
//      (or the buyer's own account) would let the buyer's single signature complete the transaction, so the seller
//      could submit it before delivering.
//   2. the x402Client it builds: only hedera:testnet registered, spendControls.allowedAssets = [{ hedera:testnet, 0.0.0,
//      maxAmountPerPayment }] (x402 blocks HBAR by default), and a policy keeping only HBAR to the expected payee with
//      an allowed fee payer (x402 always allows its default asset, testnet USDC, which we never want).
// onBeforePaymentCreation is the hook point for the kit's budget / quote verification; it can abort.
// Every refusal is an X402PaymentRefused (a 4xx RemoteError): nothing was paid, so the kit may release its reservation.
import { RemoteError, type Address, type PaymentRequirements, type PaymentsPort } from "@fabswarm/core";
import { x402Client } from "@x402/core/client";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import type { Network, PaymentRequired, PaymentRequirements as X402Requirements } from "@x402/core/types";
import { AccountId, createClientHederaSigner, HBAR_ASSET_ID, HEDERA_TESTNET_CAIP2, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { x402PaymentRefOf } from "./seller.ts";

const UINT = /^(0|[1-9][0-9]*)$/;

// Hedera account ids are compared after PARSING (0.0.0123 and 0.0.123 are the same account to the SDK and the network).
// null for anything that is not a plain shard.realm.num id.
export function canonicalAccount(id: unknown): string | null {
  if (typeof id !== "string" || !/^\d+\.\d+\.\d+$/.test(id)) return null;
  try {
    return AccountId.fromString(id).toString();
  } catch {
    return null;
  }
}

export type RefusalCode = "MALFORMED" | "ASSET_NOT_ALLOWED" | "OVER_CAP" | "PAY_TO" | "FEE_PAYER" | "PAYER_MISMATCH" | "ABORTED" | "SIGNING_FAILED";

export class X402PaymentRefused extends RemoteError {
  readonly detail: string;
  constructor(code: RefusalCode, detail: string, status = 403) {
    super(code, status);
    this.detail = detail;
    this.message = `x402 payment refused (${code}): ${detail}. Nothing was signed for the seller to settle; nothing was paid.`;
  }
}

export type BeforePaymentCreation = (ctx: { paymentRequired: PaymentRequired; selectedRequirements: X402Requirements }) => Promise<void | { abort: true; reason: string }>;

export interface X402PaymentsOptions {
  accountId: string; // the payer's Hedera account "0.0.x" (a complete ECDSA account, not a hollow one)
  privateKey: PrivateKey; // its ECDSA key (import PrivateKey from @x402/hedera)
  maxAmountPerPayment: string; // tinybars, decimal integer
  // The payee the caller expects for this requirement (e.g. the seller's eth.fabswarm.hedera-account record), or null.
  expectedPayTo: (req: PaymentRequirements) => string | null | Promise<string | null>;
  allowedFeePayers: string[]; // the facilitator fee payer accounts this buyer accepts (from PCBX_X402_FEE_PAYERS)
  onBeforePaymentCreation?: BeforePaymentCreation;
  network?: string; // only "hedera:testnet" is accepted
  nodeUrl?: string; // passed to createClientHederaSigner; only used to freeze the transaction, never contacted to sign
  resourceUrl?: string; // PaymentPayload.resource.url; informational
}

export interface SpendLimits {
  network: string;
  asset: string;
  maxAmountPerPayment: string;
  expectedPayTo: string | null;
  payer: string; // the payer's own account id
  allowedFeePayers: readonly string[];
}

// Layer 1. null = allowed; otherwise why not.
export function checkSpend(req: PaymentRequirements, l: SpendLimits): { code: RefusalCode; detail: string } | null {
  if (!req || typeof req !== "object" || req.scheme !== "exact") return { code: "MALFORMED", detail: "only the exact scheme is paid" };
  if (typeof req.amount !== "string" || !UINT.test(req.amount) || BigInt(req.amount) <= 0n) return { code: "MALFORMED", detail: "amount must be a positive integer of tinybars" };
  const feePayer = canonicalAccount(req.extra?.feePayer);
  if (!feePayer) return { code: "MALFORMED", detail: "extra.feePayer (the facilitator's fee payer account) is missing or not an account id" };
  if (req.network !== l.network || req.asset !== l.asset) return { code: "ASSET_NOT_ALLOWED", detail: `only ${l.asset} on ${l.network} is allowed, got ${String(req.asset)} on ${String(req.network)}` };
  if (BigInt(req.amount) > BigInt(l.maxAmountPerPayment)) return { code: "OVER_CAP", detail: `${req.amount} tinybars is over the per-payment cap of ${l.maxAmountPerPayment}` };
  const payTo = canonicalAccount(req.payTo);
  if (!payTo || payTo !== canonicalAccount(l.expectedPayTo)) return { code: "PAY_TO", detail: `payTo ${String(req.payTo)} is not the expected payee ${l.expectedPayTo ?? "(none)"}` };
  if (feePayer === canonicalAccount(l.payer) || feePayer === payTo || !l.allowedFeePayers.some((f) => canonicalAccount(f) === feePayer)) {
    return { code: "FEE_PAYER", detail: `fee payer ${feePayer} is not an allowed facilitator fee payer (it must be on the allow-list and be neither the payer nor payTo)` };
  }
  return null;
}

export interface X402ClientOptions {
  accountId: string;
  privateKey: PrivateKey;
  network: string;
  maxAmountPerPayment: string;
  expectedPayTo: string;
  allowedFeePayers: readonly string[];
  onBeforePaymentCreation?: BeforePaymentCreation;
  nodeUrl?: string;
}

// Layer 2: an x402Client that can pay only HBAR on the given Hedera network, to one payee, up to the cap. Also usable
// with @x402/fetch's wrapFetchWithPayment (one client per expected payee).
export function buildX402Client(o: X402ClientOptions): x402Client {
  const network = o.network as Network;
  const payer = AccountId.fromString(o.accountId).toString();
  const allowed = o.allowedFeePayers.map(canonicalAccount).filter((f): f is string => f !== null);
  const signer = createClientHederaSigner(o.accountId, o.privateKey, { network, ...(o.nodeUrl ? { nodeUrl: o.nodeUrl } : {}) });
  const client = new x402Client()
    .register(network, new ExactHederaScheme(signer))
    .setSpendControls({ allowedAssets: [{ network, asset: HBAR_ASSET_ID, maxAmountPerPayment: o.maxAmountPerPayment }] })
    .registerPolicy((_v, reqs) =>
      reqs.filter((r) => {
        const fp = canonicalAccount(r.extra?.feePayer);
        const to = canonicalAccount(r.payTo);
        return r.network === network && r.asset === HBAR_ASSET_ID && !!to && to === canonicalAccount(o.expectedPayTo) && !!fp && fp !== payer && fp !== to && allowed.includes(fp);
      }),
    );
  if (o.onBeforePaymentCreation) client.onBeforePaymentCreation(o.onBeforePaymentCreation);
  return client;
}

export class X402Payments implements PaymentsPort {
  private readonly o: X402PaymentsOptions;
  private readonly network: string;
  private readonly accountId: string;
  private readonly evmAddress: string;

  constructor(o: X402PaymentsOptions) {
    const network = o.network ?? HEDERA_TESTNET_CAIP2;
    if (network !== HEDERA_TESTNET_CAIP2) throw new Error(`X402Payments: only ${HEDERA_TESTNET_CAIP2} is supported, got ${network}`);
    if (o.privateKey.type !== "secp256k1") throw new Error("X402Payments: the payer key must be ECDSA (secp256k1); ED25519 accounts cannot be used here");
    if (!UINT.test(o.maxAmountPerPayment)) throw new Error("X402Payments: maxAmountPerPayment must be an integer number of tinybars");
    if (!Array.isArray(o.allowedFeePayers) || o.allowedFeePayers.length === 0 || o.allowedFeePayers.some((f) => canonicalAccount(f) === null)) {
      throw new Error("X402Payments: allowedFeePayers must list the facilitator fee payer accounts (0.0.x) this buyer accepts");
    }
    this.o = o;
    this.network = network;
    this.accountId = AccountId.fromString(o.accountId).toString();
    this.evmAddress = `0x${o.privateKey.publicKey.toEvmAddress()}`.toLowerCase();
  }

  // The paymentRef is the PAYMENT-SIGNATURE header value, so sending it is sending the ref as it is.
  signatureHeader(paymentRef: string): string {
    return paymentRef;
  }

  // The transaction id the payload will settle under: safe to log, unlike the payload (a bearer instrument until it settles or expires).
  display(paymentRef: string): string {
    try {
      return x402PaymentRefOf(paymentRef) ?? "x402 payment";
    } catch {
      return "x402 payment";
    }
  }

  async pay(req: PaymentRequirements, payer: Address, expect?: { payTo?: string }): Promise<{ paymentRef: string }> {
    if (typeof payer !== "string" || payer.toLowerCase() !== this.evmAddress) {
      throw new X402PaymentRefused("PAYER_MISMATCH", `payer ${String(payer)} is not the signer's account (${this.accountId}, key address ${this.evmAddress})`);
    }
    let expectedPayTo: string | null;
    try {
      expectedPayTo = expect?.payTo ?? (await this.o.expectedPayTo(req)); // the caller's verified payee wins over the constructor's lookup
    } catch (e) {
      // Only the error's class name: a lookup's message can carry URLs or keys, and refusals reach agent output.
      throw new X402PaymentRefused("PAY_TO", `the expected payee could not be looked up (${e instanceof Error ? e.name : "error"})`, 400);
    }
    const refused = checkSpend(req, { network: this.network, asset: HBAR_ASSET_ID, maxAmountPerPayment: this.o.maxAmountPerPayment, expectedPayTo, payer: this.accountId, allowedFeePayers: this.o.allowedFeePayers });
    if (refused) throw new X402PaymentRefused(refused.code, refused.detail);

    const client = buildX402Client({
      accountId: this.accountId,
      privateKey: this.o.privateKey,
      network: this.network,
      maxAmountPerPayment: this.o.maxAmountPerPayment,
      expectedPayTo: expectedPayTo!,
      allowedFeePayers: this.o.allowedFeePayers,
      ...(this.o.onBeforePaymentCreation ? { onBeforePaymentCreation: this.o.onBeforePaymentCreation } : {}),
      ...(this.o.nodeUrl ? { nodeUrl: this.o.nodeUrl } : {}),
    });
    const paymentRequired: PaymentRequired = { x402Version: 2, resource: { url: this.o.resourceUrl ?? "" }, accepts: [req as X402Requirements] };
    let payload;
    try {
      payload = await client.createPaymentPayload(paymentRequired);
    } catch (e) {
      const m = (e as Error).message ?? String(e);
      if (m.startsWith("Payment creation aborted:")) throw new X402PaymentRefused("ABORTED", m.slice("Payment creation aborted:".length).trim());
      throw new X402PaymentRefused("SIGNING_FAILED", m, 400);
    }
    return { paymentRef: encodePaymentSignatureHeader(payload) };
  }
}
