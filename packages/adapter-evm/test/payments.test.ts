// ChainPayments / ChainPaymentVerifier: PaymentsPort and PaymentVerifierPort over plain native-value transfers.
// This is NOT x402: there is no facilitator and no signed authorization; the buyer sends the value itself and the
// seller reads the receipt. Real x402 settlement on Hedera needs the facilitator (x402.org / Blocky402), which
// this environment cannot reach.
import { canonicalBytes, hashJson, RemoteError, type Address, type PaymentRequirements } from "@fabswarm/core";
import { toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ChainPayments, ChainPaymentVerifier, hederaAccountToEvm, paymentMemo } from "../src/payments.ts";
import { ANVIL_CHAIN_ID, ANVIL_KEYS, deployJobBoard, startAnvil, testClients, type Anvil } from "../src/testing.ts";

const [buyer, seller, other] = ANVIL_KEYS.map((k) => privateKeyToAccount(k));
const UNITS = { rpcPerUnit: 10n ** 10n, contractPerUnit: 1n }; // Hedera's scale, on anvil

let anvil: Anvil;
let c: ReturnType<typeof testClients>;
beforeAll(async () => {
  anvil = await startAnvil();
  c = testClients(anvil.rpcUrl);
});
afterAll(async () => anvil?.stop());

const req = (over: Partial<PaymentRequirements> = {}): PaymentRequirements => ({
  scheme: "exact",
  network: `eip155:${ANVIL_CHAIN_ID}`,
  asset: "native",
  amount: "250000000",
  payTo: seller!.address,
  maxTimeoutSeconds: 60,
  extra: { jobId: 7, layoutHash: `0x${"11".repeat(32)}` },
  ...over,
});

const payments = () => new ChainPayments({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, accounts: [buyer!], units: UNITS });
const verifier = (over: Partial<ConstructorParameters<typeof ChainPaymentVerifier>[0]> = {}) =>
  new ChainPaymentVerifier({ rpcUrl: anvil.rpcUrl, chainId: ANVIL_CHAIN_ID, units: UNITS, ...over });

// A transfer built by hand, to fake payments that are wrong in exactly one way.
async function rawPay(p: { to: Address; value: bigint; data: `0x${string}`; gas?: bigint }) {
  const hash = await c.wallet.sendTransaction({ account: buyer!, chain: c.wallet.chain, to: p.to, value: p.value, data: p.data, ...(p.gas ? { gas: p.gas } : {}) });
  await c.public.waitForTransactionReceipt({ hash });
  return hash;
}

describe("ChainPayments.pay", () => {
  test("sends exactly amount (scaled to the chain's value unit) to payTo with the ledger's quote-binding memo", async () => {
    const r = req();
    const before = await c.public.getBalance({ address: seller!.address });
    const { paymentRef } = await payments().pay(r, buyer!.address);
    expect(paymentRef).toMatch(/^0x[0-9a-f]{64}$/);
    const tx = await c.public.getTransaction({ hash: paymentRef as `0x${string}` });
    expect(tx.to).toBe(seller!.address.toLowerCase());
    expect(tx.value).toBe(250_000_000n * UNITS.rpcPerUnit);
    expect(tx.input).toBe(toHex(canonicalBytes({ jobId: 7, quoteHash: hashJson(r) })));
    expect(paymentMemo(r)).toBe(tx.input);
    expect((await c.public.getBalance({ address: seller!.address })) - before).toBe(250_000_000n * UNITS.rpcPerUnit);
  });

  test("a payer with no configured key is NO_SIGNER", async () => {
    await expect(payments().pay(req(), other!.address)).rejects.toMatchObject({ code: "NO_SIGNER" });
  });

  test("a Hedera 0.0.x payTo is paid at its long-zero EVM address", async () => {
    expect(hederaAccountToEvm("0.0.1234")).toBe("0x00000000000000000000000000000000000004d2");
    expect(hederaAccountToEvm("0x00000000000000000000000000000000000000AB")).toBe("0x00000000000000000000000000000000000000ab");
    expect(() => hederaAccountToEvm("0.1.5")).toThrow(RemoteError);
    expect(() => hederaAccountToEvm("bob")).toThrow(RemoteError);
    const { paymentRef } = await payments().pay(req({ payTo: "0.0.1234" }), buyer!.address);
    expect((await c.public.getTransaction({ hash: paymentRef as `0x${string}` })).to).toBe("0x00000000000000000000000000000000000004d2");
  });
});

describe("ChainPaymentVerifier.verify", () => {
  test("accepts a real payment for exactly these requirements, idempotently", async () => {
    const r = req();
    const { paymentRef } = await payments().pay(r, buyer!.address);
    const v = verifier();
    expect(await v.verify(paymentRef, r)).toEqual({ ok: true });
    expect(await v.verify(paymentRef, r)).toEqual({ ok: true });
  });

  test("an unknown or malformed reference is NO_TX", async () => {
    expect(await verifier().verify(`0x${"ab".repeat(32)}`, req())).toEqual({ ok: false, reason: "NO_TX" });
    expect(await verifier().verify("L-1", req())).toEqual({ ok: false, reason: "NO_TX" });
  });

  test("a payment made for other requirements is QUOTE_HASH (the memo binds the whole quote)", async () => {
    const { paymentRef } = await payments().pay(req(), buyer!.address);
    expect(await verifier().verify(paymentRef, req({ extra: { jobId: 8 } }))).toEqual({ ok: false, reason: "QUOTE_HASH" });
  });

  test("the right memo sent to someone else is PAY_TO", async () => {
    const r = req();
    const hash = await rawPay({ to: other!.address, value: 250_000_000n * UNITS.rpcPerUnit, data: paymentMemo(r) });
    expect(await verifier().verify(hash, r)).toEqual({ ok: false, reason: "PAY_TO" });
  });

  test("the right memo with the wrong value is AMOUNT", async () => {
    const r = req();
    const hash = await rawPay({ to: seller!.address, value: 249_999_999n * UNITS.rpcPerUnit, data: paymentMemo(r) });
    expect(await verifier().verify(hash, r)).toEqual({ ok: false, reason: "AMOUNT" });
  });

  test("a reverted transaction is TX_FAILED", async () => {
    // A JobBoard has no receive/fallback: value with calldata to it reverts.
    const { address } = await deployJobBoard({ rpcUrl: anvil.rpcUrl, deployer: other!, verifier: other!.address });
    const r = req({ payTo: address });
    const hash = await rawPay({ to: address, value: 250_000_000n * UNITS.rpcPerUnit, data: paymentMemo(r), gas: 100_000n });
    expect(await verifier().verify(hash, r)).toEqual({ ok: false, reason: "TX_FAILED" });
  });

  test("too few confirmations is CONFIRMATIONS until enough blocks pass", async () => {
    const r = req();
    const { paymentRef } = await payments().pay(r, buyer!.address);
    const v = verifier({ minConfirmations: 3 });
    expect(await v.verify(paymentRef, r)).toEqual({ ok: false, reason: "CONFIRMATIONS" });
    await c.test.mine({ blocks: 2 });
    expect(await v.verify(paymentRef, r)).toEqual({ ok: true });
  });

  test("a reference accepted once is never accepted for different requirements (REUSED)", async () => {
    const r = req();
    const { paymentRef } = await payments().pay(r, buyer!.address);
    const v = verifier();
    expect(await v.verify(paymentRef, r)).toEqual({ ok: true });
    expect(await v.verify(paymentRef, req({ amount: "1" }))).toEqual({ ok: false, reason: "REUSED" });
  });

  test("requirements for another network are NETWORK", async () => {
    const r = req({ network: "hedera:testnet" });
    const { paymentRef } = await payments().pay(r, buyer!.address);
    expect(await verifier({ network: `eip155:${ANVIL_CHAIN_ID}` }).verify(paymentRef, r)).toEqual({ ok: false, reason: "NETWORK" });
  });
});
