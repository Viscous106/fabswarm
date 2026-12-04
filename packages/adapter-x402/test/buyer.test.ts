// X402Payments: builds the signed x402 payload offline and never submits anything. Spend controls are tested layer by
// layer (the adapter's own check, then the x402Client it configures), so a mutation of either one is caught.
import { RemoteError, type PaymentRequirements } from "@fabswarm/core";
import { x402Client } from "@x402/core/client";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import type { PaymentRequired, PaymentRequirements as X402Requirements } from "@x402/core/types";
import { inspectHederaTransaction, PrivateKey, Transaction } from "@x402/hedera";
import { afterEach, describe, expect, test, vi } from "vitest";
import { buildX402Client, checkSpend, X402PaymentRefused, X402Payments } from "../src/buyer.ts";
import { FEE_PAYER, HBAR, NETWORK, PAYEE, PAYER, requirement as base, world, type World } from "./world.ts";

const requirement = (over: Partial<PaymentRequirements> = {}) => base({ extra: { jobId: 7, feePayer: FEE_PAYER }, ...over });
const CAP = "100000000";

let w: World | undefined;
afterEach(async () => {
  await w?.close();
  w = undefined;
  vi.restoreAllMocks();
});

function buyer(over: Partial<ConstructorParameters<typeof X402Payments>[0]> = {}) {
  const key = PrivateKey.generateECDSA();
  const b = new X402Payments({ accountId: PAYER, privateKey: key, maxAmountPerPayment: CAP, expectedPayTo: () => PAYEE, allowedFeePayers: [FEE_PAYER], ...over });
  return { b, key, evm: `0x${(over.privateKey ?? key).publicKey.toEvmAddress()}` as `0x${string}` };
}

async function refusal(p: Promise<unknown>): Promise<X402PaymentRefused> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(X402PaymentRefused);
  expect(e).toBeInstanceOf(RemoteError); // the kit's provablyNotPaid() releases the reservation for a 4xx RemoteError
  const r = e as X402PaymentRefused;
  expect(r.status).toBeGreaterThanOrEqual(400);
  expect(r.status).toBeLessThan(500);
  return r;
}

describe("the payload is built offline", () => {
  test("paymentRef is the PAYMENT-SIGNATURE value: a signed HBAR transfer payer -> payTo, fee payer = the facilitator's, nothing sent anywhere", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { b, key, evm } = buyer();
    const req = requirement();
    const { paymentRef } = await b.pay(req, evm);

    const payload = decodePaymentSignatureHeader(paymentRef);
    expect(payload.x402Version).toBe(2);
    expect(payload.accepted).toEqual(req);
    const tx = (payload.payload as { transaction: string }).transaction;
    const inspected = inspectHederaTransaction(tx);
    expect(inspected.transactionIdAccountId).toBe(FEE_PAYER);
    expect(inspected.hasNonTransferOperations).toBe(false);
    expect(inspected.hbarTransfers).toEqual([
      { accountId: PAYER, amount: "-50000000" },
      { accountId: PAYEE, amount: "50000000" },
    ]);
    expect(inspected.tokenTransfers).toEqual({});
    expect(key.publicKey.verifyTransaction(Transaction.fromBytes(Buffer.from(tx, "base64")))).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("each payment is a new transaction (Hedera transaction ids are unique), so a paymentRef can be settled at most once", async () => {
    const { b, evm } = buyer();
    const a = decodePaymentSignatureHeader((await b.pay(requirement(), evm)).paymentRef);
    const c = decodePaymentSignatureHeader((await b.pay(requirement(), evm)).paymentRef);
    expect(a.payload).not.toEqual(c.payload);
  });
});

describe("spend controls through pay()", () => {
  test("HBAR on hedera:testnet up to the cap is allowed; the cap itself is allowed", async () => {
    const { b, evm } = buyer();
    await expect(b.pay(requirement({ amount: CAP }), evm)).resolves.toHaveProperty("paymentRef");
  });

  test.each([
    ["another asset (testnet USDC, an x402 default asset)", { asset: "0.0.429274", amount: "1" }, "ASSET_NOT_ALLOWED"],
    ["another network", { network: "hedera:mainnet" }, "ASSET_NOT_ALLOWED"],
    ["over the per-payment cap", { amount: "100000001" }, "OVER_CAP"],
    ["a payTo that is not the expected payee", { payTo: "0.0.6666" }, "PAY_TO"],
    ["a non-integer amount", { amount: "1.5" }, "MALFORMED"],
    ["no fee payer", { extra: { jobId: 7 } }, "MALFORMED"],
    ["another scheme", { scheme: "upto" as "exact" }, "MALFORMED"],
    ["a fee payer that is not on the allow-list", { extra: { jobId: 7, feePayer: "0.0.9999" } }, "FEE_PAYER"],
  ])("refuses %s before anything is signed", async (_what, over, code) => {
    const { b, evm } = buyer();
    const r = await refusal(b.pay(requirement(over as Partial<PaymentRequirements>), evm));
    expect(r.code).toBe(code);
  });

  test("the expected payee comes from the caller per requirement; no expected payee means no payment", async () => {
    const seen: PaymentRequirements[] = [];
    const { b, evm } = buyer({ expectedPayTo: async (r) => (seen.push(r), null) });
    expect((await refusal(b.pay(requirement(), evm))).code).toBe("PAY_TO");
    expect(seen).toHaveLength(1);
    const failing = buyer({ expectedPayTo: async () => Promise.reject(new Error("registry down")) });
    const r = await refusal(failing.b.pay(requirement(), failing.evm));
    expect(r.message).toContain("could not be looked up");
    expect(r.message).not.toContain("registry down"); // the lookup's own message (URLs, keys in paths) never reaches the refusal
  });

  test("a seller cannot make the buyer's own account, or payTo, the fee payer, even when the allow-list names it", async () => {
    for (const feePayer of [PAYER, PAYEE]) {
      const { b, evm } = buyer({ allowedFeePayers: [FEE_PAYER, PAYER, PAYEE] });
      const r = await refusal(b.pay(requirement({ extra: { jobId: 7, feePayer } }), evm));
      expect(r.code).toBe("FEE_PAYER");
    }
  });

  test("account ids are compared after parsing: 0.0.01001 IS the payer, 0.0.09000 IS the allowed fee payer", async () => {
    const { b, evm } = buyer({ allowedFeePayers: [FEE_PAYER, "0.0.01001"] });
    expect((await refusal(b.pay(requirement({ extra: { jobId: 7, feePayer: "0.0.01001" } }), evm))).code).toBe("FEE_PAYER");
    const pad = buyer({ allowedFeePayers: ["0.0.09000"] });
    await expect(pad.b.pay(requirement(), pad.evm)).resolves.toHaveProperty("paymentRef");
    const payTo = buyer({ expectedPayTo: () => "0.0.02002" });
    await expect(payTo.b.pay(requirement(), payTo.evm)).resolves.toHaveProperty("paymentRef");
  });

  test("the payer must be the signer's own account (its ECDSA key's EVM address)", async () => {
    const { b } = buyer();
    expect((await refusal(b.pay(requirement(), "0x000000000000000000000000000000000000dead"))).code).toBe("PAYER_MISMATCH");
  });

  test("onBeforePaymentCreation (the kit's budget / verification hook) sees the selected requirement and can abort", async () => {
    const calls: unknown[] = [];
    const { b, evm } = buyer({
      onBeforePaymentCreation: async (ctx) => {
        calls.push(ctx.selectedRequirements);
        return { abort: true, reason: "over budget" };
      },
    });
    const r = await refusal(b.pay(requirement(), evm));
    expect(r.code).toBe("ABORTED");
    expect(r.message).toContain("over budget");
    expect(calls).toEqual([requirement()]);
  });

  test("construction refuses an ED25519 key, a malformed cap and a network other than hedera:testnet", () => {
    expect(() => new X402Payments({ accountId: PAYER, privateKey: PrivateKey.generateED25519(), maxAmountPerPayment: CAP, expectedPayTo: () => PAYEE, allowedFeePayers: [FEE_PAYER] })).toThrow(/ECDSA/);
    expect(() => new X402Payments({ accountId: PAYER, privateKey: PrivateKey.generateECDSA(), maxAmountPerPayment: "$1", expectedPayTo: () => PAYEE, allowedFeePayers: [FEE_PAYER] })).toThrow(/tinybars/);
    expect(() => new X402Payments({ accountId: PAYER, privateKey: PrivateKey.generateECDSA(), maxAmountPerPayment: CAP, expectedPayTo: () => PAYEE, allowedFeePayers: [FEE_PAYER], network: "hedera:mainnet" })).toThrow(/hedera:testnet/);
    expect(() => new X402Payments({ accountId: PAYER, privateKey: PrivateKey.generateECDSA(), maxAmountPerPayment: CAP, expectedPayTo: () => PAYEE, allowedFeePayers: [] })).toThrow(/allowedFeePayers/);
  });
});

describe("layer 1: checkSpend alone", () => {
  const ok = { network: NETWORK, asset: HBAR, maxAmountPerPayment: CAP, expectedPayTo: PAYEE, payer: PAYER, allowedFeePayers: [FEE_PAYER] };
  test("allows exactly HBAR on testnet, to the expected payee, up to the cap", () => {
    expect(checkSpend(requirement(), ok)).toBeNull();
    expect(checkSpend(requirement({ asset: "0.0.429274" }), ok)?.code).toBe("ASSET_NOT_ALLOWED");
    expect(checkSpend(requirement({ network: "hedera:mainnet" }), ok)?.code).toBe("ASSET_NOT_ALLOWED");
    expect(checkSpend(requirement({ amount: "100000001" }), ok)?.code).toBe("OVER_CAP");
    expect(checkSpend(requirement({ amount: "0" }), ok)?.code).toBe("MALFORMED");
    expect(checkSpend(requirement({ payTo: "0.0.6666" }), ok)?.code).toBe("PAY_TO");
    expect(checkSpend(requirement({ extra: { feePayer: "0.0.9999" } }), ok)?.code).toBe("FEE_PAYER");
    const permissive = { ...ok, allowedFeePayers: [FEE_PAYER, PAYER, PAYEE] };
    expect(checkSpend(requirement({ extra: { feePayer: PAYER } }), permissive)?.code).toBe("FEE_PAYER");
    expect(checkSpend(requirement({ extra: { feePayer: PAYEE } }), permissive)?.code).toBe("FEE_PAYER");
    expect(checkSpend(requirement({ extra: { feePayer: "0.0.001001" } }), { ...ok, allowedFeePayers: [FEE_PAYER, "0.0.001001"] })?.code).toBe("FEE_PAYER");
    expect(checkSpend(requirement({ extra: { feePayer: "0.0.not" } }), ok)?.code).toBe("MALFORMED");
  });
});

describe("layer 2: the x402Client buildX402Client configures, alone (no checkSpend in front)", () => {
  const client = (key = PrivateKey.generateECDSA()) => buildX402Client({ accountId: PAYER, privateKey: key, network: NETWORK, maxAmountPerPayment: CAP, expectedPayTo: PAYEE, allowedFeePayers: [FEE_PAYER, PAYER] });
  const pr = (r: PaymentRequirements): PaymentRequired => ({ x402Version: 2, resource: { url: "http://shop.test/buy" }, accepts: [r as X402Requirements] });

  test("signs HBAR on testnet within the cap", async () => {
    const p = await client().createPaymentPayload(pr(requirement()));
    expect(p.accepted).toEqual(requirement());
  });
  test("USDC (allowed by x402's defaults) is filtered out by the asset policy", async () => {
    await expect(client().createPaymentPayload(pr(requirement({ asset: "0.0.429274", amount: "1" })))).rejects.toThrow(/filtered out by policies/);
  });
  test("over the cap is rejected by spendControls.allowedAssets maxAmountPerPayment", async () => {
    await expect(client().createPaymentPayload(pr(requirement({ amount: "100000001" })))).rejects.toThrow(/maxAmountPerPayment/);
  });
  test("a fee payer outside the allow-list, or equal to the payer (even if listed), is filtered out", async () => {
    await expect(client().createPaymentPayload(pr(requirement({ extra: { feePayer: "0.0.9999" } })))).rejects.toThrow(/filtered out by policies/);
    await expect(client().createPaymentPayload(pr(requirement({ extra: { feePayer: PAYER } })))).rejects.toThrow(/filtered out by policies/);
    const listed = buildX402Client({ accountId: PAYER, privateKey: PrivateKey.generateECDSA(), network: NETWORK, maxAmountPerPayment: CAP, expectedPayTo: PAYEE, allowedFeePayers: [FEE_PAYER, "0.0.01001"] });
    await expect(listed.createPaymentPayload(pr(requirement({ extra: { feePayer: "0.0.01001" } })))).rejects.toThrow(/filtered out by policies/);
  });
  test("mainnet is not registered", async () => {
    await expect(client().createPaymentPayload(pr(requirement({ network: "hedera:mainnet" })))).rejects.toThrow(/No network\/scheme registered/);
  });
  test("a payTo other than the expected payee is filtered out", async () => {
    await expect(client().createPaymentPayload(pr(requirement({ payTo: "0.0.6666" })))).rejects.toThrow(/filtered out by policies/);
  });
  test("x402's own default really does block HBAR (research claim checked against the installed package)", async () => {
    const { ExactHederaScheme } = await import("@x402/hedera/exact/client");
    const { createClientHederaSigner } = await import("@x402/hedera");
    const plain = new x402Client().register(NETWORK, new ExactHederaScheme(createClientHederaSigner(PAYER, PrivateKey.generateECDSA())));
    await expect(plain.createPaymentPayload(pr(requirement()))).rejects.toThrow(/rejected by spendControls/);
  });
});

test("end to end with the seller is in seller.test.ts; here: the payload verifies at the MOCK facilitator", async () => {
  w = await world();
  const { paymentRef } = await w.buyer().pay(requirement(), w.payerEvm);
  const p = decodePaymentSignatureHeader(paymentRef);
  expect(await w.facilitator.verify(p, requirement() as X402Requirements)).toMatchObject({ isValid: true, payer: PAYER });
  expect(w.mock.submitted).toHaveLength(0);
});
