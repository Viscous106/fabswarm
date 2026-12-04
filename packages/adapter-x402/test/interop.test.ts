// Interop with the upstream packages, against the LOCAL MOCK facilitator only:
//  - @x402/fetch's wrapFetchWithPayment, configured by buildX402Client, buys from requireX402Payment over real HTTP;
//  - @x402/hono's own paymentMiddleware accepts a payload made by X402Payments.
// This shows the adapter and the upstream code agree on the wire format; it says nothing about live facilitators.
import { HEADERS, type PaymentRequirements } from "@fabswarm/core";
import type { PaidEnv } from "@fabswarm/core/server";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { wrapFetchWithPayment } from "@x402/fetch";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { Hono } from "hono";
import { afterEach, expect, test } from "vitest";
import { buildX402Client } from "../src/buyer.ts";
import { requireX402Payment } from "../src/seller.ts";
import { serve, type Served } from "./serve.ts";
import { FEE_PAYER, HBAR, NETWORK, PAYEE, PAYER, requirement, world, type World } from "./world.ts";

let w: World;
let shop: Served | undefined;
afterEach(async () => {
  await shop?.close();
  shop = undefined;
  await w?.close();
});

test("@x402/fetch wrapFetchWithPayment pays requireX402Payment (402 -> sign -> paid retry -> settle)", async () => {
  w = await world();
  const app = new Hono<PaidEnv>();
  app.post("/buy", requireX402Payment({ getRequirements: async () => requirement(), facilitator: w.facilitator, network: NETWORK, assetId: HBAR, confirmSettlement: w.check, txStatus: w.txStatus }), (c) => c.json({ bought: c.get("payment").paymentRef }));
  shop = await serve(app.fetch);

  const client = buildX402Client({ accountId: PAYER, privateKey: w.payerKey, network: NETWORK, maxAmountPerPayment: "100000000", expectedPayTo: PAYEE, allowedFeePayers: [FEE_PAYER] });
  const res = await wrapFetchWithPayment(fetch, client)(`${shop.url}/buy`, { method: "POST" });
  expect(res.status).toBe(200);
  const receipt = decodePaymentResponseHeader(res.headers.get(HEADERS.response)!);
  expect(receipt.success).toBe(true);
  expect(await res.json()).toEqual({ bought: receipt.transaction });
  expect(w.mock.settleCalls).toHaveLength(1);
});

test("@x402/hono paymentMiddleware (upstream) accepts a payload built by X402Payments", async () => {
  w = await world();
  const server = new x402ResourceServer(w.facilitator).register(NETWORK, new ExactHederaScheme());
  const app = new Hono();
  app.use(paymentMiddleware({ "POST /buy": { accepts: { scheme: "exact", network: NETWORK, payTo: PAYEE, price: { amount: "50000000", asset: HBAR }, maxTimeoutSeconds: 60, extra: { jobId: 7 } } } }, server));
  app.post("/buy", (c) => c.json({ ok: true }));

  const unpaid = await app.request("/buy", { method: "POST" });
  expect(unpaid.status).toBe(402);
  const req = decodePaymentRequiredHeader(unpaid.headers.get(HEADERS.required)!).accepts[0] as PaymentRequirements;
  const { paymentRef } = await w.buyer().pay(req, w.payerEvm);
  const paid = await app.request("/buy", { method: "POST", headers: { [HEADERS.signature]: paymentRef } });
  expect(paid.status).toBe(200);
  expect(decodePaymentResponseHeader(paid.headers.get(HEADERS.response)!).success).toBe(true);
  expect(w.mock.submitted).toHaveLength(1);
});
