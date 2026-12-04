// A test world: a MOCK facilitator (and MOCK mirror node) served over real local HTTP, a payer and a payee in its MOCK
// ledger, and a buyer. Account ids are MOCK values for these tests only (not real testnet accounts).
import type { PaymentRequirements } from "@fabswarm/core";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { PrivateKey } from "@x402/hedera";
import { X402Payments, type X402PaymentsOptions } from "../src/buyer.ts";
import { mirrorNodeSettlementCheck, mirrorNodeTxStatus, type SettlementCheck, type TxStatusCheck } from "../src/settlement.ts";
import { mockFacilitator, type MockFacilitator, type MockFacilitatorOptions } from "./mockFacilitator.ts";
import { serve, type Served } from "./serve.ts";

export const PAYER = "0.0.1001"; // MOCK
export const PAYEE = "0.0.2002"; // MOCK
export const FEE_PAYER = "0.0.9000"; // MOCK facilitator fee payer
export const NETWORK = "hedera:testnet";
export const HBAR = "0.0.0";
export const START_BALANCE = 10_000_000_000n; // 100 HBAR in tinybars (MOCK)

export function requirement(over: Partial<PaymentRequirements> = {}): PaymentRequirements {
  return { scheme: "exact", network: NETWORK, asset: HBAR, amount: "50000000", payTo: PAYEE, maxTimeoutSeconds: 60, extra: { jobId: 7, designer: "0xabc" }, ...over };
}

export interface World {
  payerKey: PrivateKey;
  payerEvm: `0x${string}`;
  mock: MockFacilitator;
  served: Served;
  facilitator: HTTPFacilitatorClient;
  check: SettlementCheck; // the real mirrorNodeSettlementCheck, pointed at the MOCK mirror endpoint
  txStatus: TxStatusCheck; // the real mirrorNodeTxStatus, pointed at the MOCK mirror endpoint
  buyer(over?: Partial<X402PaymentsOptions>): X402Payments;
  clock: { ms: number | null }; // null: real time
  now(): number;
  close(): Promise<void>;
}

export async function world(over: Partial<MockFacilitatorOptions> = {}, facilitatorTimeoutMs = 5_000): Promise<World> {
  const payerKey = PrivateKey.generateECDSA();
  const clock: { ms: number | null } = { ms: null };
  const now = () => clock.ms ?? Date.now();
  const mock = mockFacilitator({
    feePayers: [FEE_PAYER],
    accounts: { [PAYER]: { key: payerKey, balance: START_BALANCE }, [PAYEE]: { key: PrivateKey.generateECDSA(), balance: 0n } },
    now,
    ...over,
  });
  const served = await serve(mock.app.fetch);
  return {
    payerKey,
    payerEvm: `0x${payerKey.publicKey.toEvmAddress()}`,
    mock,
    served,
    facilitator: new HTTPFacilitatorClient({ url: served.url, timeoutMs: facilitatorTimeoutMs }),
    check: mirrorNodeSettlementCheck({ baseUrl: served.url }),
    txStatus: mirrorNodeTxStatus({ baseUrl: served.url }),
    buyer: (o = {}) => new X402Payments({ accountId: PAYER, privateKey: payerKey, maxAmountPerPayment: "100000000", expectedPayTo: () => PAYEE, allowedFeePayers: [FEE_PAYER], ...o }),
    clock,
    now,
    close: async () => {
      mock.releaseHangs();
      await served.close();
    },
  };
}
