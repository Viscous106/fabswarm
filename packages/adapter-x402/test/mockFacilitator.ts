// MOCK facilitator (+ a MOCK mirror-node endpoint). Not x402.org, not Blocky402, not Hedera: a local stand-in, used
// only by these tests.
//
// It serves GET /supported, POST /verify and POST /settle in the wire format @x402/core's HTTPFacilitatorClient speaks
// (request { x402Version, paymentPayload, paymentRequirements }; VerifyResponse / SettleResponse / SupportedResponse).
// The verification logic is the REAL one: @x402/core's x402Facilitator with @x402/hedera's facilitator-side
// ExactHederaScheme (transfer semantics, fee payer, amounts, payTo, alias policy). Only what needs the network is faked
// (MOCK): the payer's on-chain key and balance (a mirror node in real life) and the submission to Hedera, which here
// debits a local balance table and refuses duplicate, expired, future-start and over-long transactions with the same
// precheck messages the Hiero SDK raises (the facilitator turns them into errorReason "transaction_failed").
// GET /api/v1/transactions/:id answers like the mirror node's transaction lookup, for the seller's settlement check.
import { x402Facilitator } from "@x402/core/facilitator";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { PrivateKey, Transaction, TransferTransaction, type FacilitatorHederaSigner } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/facilitator";
import { Hono } from "hono";

export const MOCK_NETWORK = "hedera:testnet";

export interface MockAccount {
  key: PrivateKey;
  balance: bigint; // tinybars
}

export interface MockFacilitatorOptions {
  feePayers?: string[]; // fee payer accounts this MOCK facilitator "manages" (mutable through m.feePayers)
  accounts: Record<string, MockAccount>; // the MOCK ledger: account id -> key and HBAR balance
  now?: () => number; // ms; the MOCK consensus clock used for transaction expiry
  failureStatus?: number; // answer failed verify/settle with this HTTP status instead of 200 (some facilitators do)
}

export interface MockSubmission {
  id: string;
  transfers: { account: string; amount: string }[];
}

export interface MockFacilitator {
  app: Hono;
  feePayers: string[];
  verifyCalls: { payload: PaymentPayload; requirements: PaymentRequirements }[];
  settleCalls: { payload: PaymentPayload; requirements: PaymentRequirements }[];
  submitted: string[]; // Hedera transaction ids "submitted" (MOCK) and accepted
  submissions: MockSubmission[];
  supportedCalls: number;
  accounts: Record<string, MockAccount>;
  hangAfterSubmit: number; // > 0: the next N /settle calls submit, then never answer (a facilitator timing out)
  mirrorHidden: boolean; // true: the MOCK mirror does not show transactions yet (lag)
  releaseHangs(): void;
}

const precheck = (id: string, status: string) => new Error(`transaction ${id} failed precheck with status ${status} against node account id 0.0.3`);

export function mockFacilitator(o: MockFacilitatorOptions): MockFacilitator {
  const now = o.now ?? (() => Date.now());
  let hangs: (() => void)[] = [];
  const m: MockFacilitator = {
    app: new Hono(),
    feePayers: [...(o.feePayers ?? ["0.0.9000"])],
    verifyCalls: [],
    settleCalls: [],
    submitted: [],
    submissions: [],
    supportedCalls: 0,
    accounts: o.accounts,
    hangAfterSubmit: 0,
    mirrorHidden: false,
    releaseHangs() {
      for (const h of hangs) h();
      hangs = [];
    },
  };

  const signer: FacilitatorHederaSigner = {
    getAddresses: () => m.feePayers,
    // MOCK mirror node: the payer's key comes from the local table, the signature check itself is the SDK's.
    async verifyPayerSignature({ payer, transaction }) {
      const acct = o.accounts[payer];
      if (!acct) return { ok: false, reason: "signature_invalid", message: `MOCK: unknown payer ${payer}` };
      const tx = Transaction.fromBytes(Buffer.from(transaction, "base64"));
      return acct.key.publicKey.verifyTransaction(tx) ? { ok: true } : { ok: false, reason: "signature_invalid", message: `payer ${payer} did not sign` };
    },
    async preflightTransfer({ payer, amount }) {
      const acct = o.accounts[payer];
      if (!acct) return { ok: false, reason: "insufficient_balance", message: `MOCK: unknown payer ${payer}` };
      return acct.balance >= BigInt(amount) ? { ok: true } : { ok: false, reason: "insufficient_balance", message: `payer has ${acct.balance}, needs ${amount}` };
    },
    async resolveAccount(id) {
      return { exists: id in o.accounts, isAlias: false };
    },
    // MOCK submission: what a consensus node would refuse is refused here too (duplicate, expired).
    async signAndSubmitTransaction(transactionBase64) {
      const tx = Transaction.fromBytes(Buffer.from(transactionBase64, "base64"));
      if (!(tx instanceof TransferTransaction)) throw new Error("MOCK: not a transfer");
      const id = tx.transactionId!.toString();
      if (m.submitted.includes(id)) throw precheck(id, "DUPLICATE_TRANSACTION");
      const start = tx.transactionId!.validStart!.toDate().getTime();
      const duration = tx.transactionValidDuration ?? 120;
      // Hedera's prechecks as we understand them (UNVERIFIED live): a valid start in the future is
      // INVALID_TRANSACTION_START, a duration outside 15-180 s is INVALID_TRANSACTION_DURATION, a passed window is
      // TRANSACTION_EXPIRED.
      if (start > now()) throw precheck(id, "INVALID_TRANSACTION_START");
      if (duration > 180 || duration < 15) throw precheck(id, "INVALID_TRANSACTION_DURATION");
      if (now() > start + duration * 1000) throw precheck(id, "TRANSACTION_EXPIRED");
      const transfers: MockSubmission["transfers"] = [];
      for (const [acct, amt] of tx.hbarTransfers) {
        const a = o.accounts[acct.toString()];
        const tinybars = BigInt(amt.toTinybars().toString());
        if (a) a.balance += tinybars;
        transfers.push({ account: acct.toString(), amount: tinybars.toString() });
      }
      m.submitted.push(id);
      m.submissions.push({ id, transfers });
      return { transactionId: id };
    },
  };

  const facilitator = new x402Facilitator().register(MOCK_NETWORK, new ExactHederaScheme(signer));

  m.app.get("/supported", (c) => {
    m.supportedCalls++;
    return c.json(facilitator.getSupported());
  });
  m.app.post("/verify", async (c) => {
    const { paymentPayload, paymentRequirements } = await c.req.json<{ paymentPayload: PaymentPayload; paymentRequirements: PaymentRequirements }>();
    m.verifyCalls.push({ payload: paymentPayload, requirements: paymentRequirements });
    const r = await facilitator.verify(paymentPayload, paymentRequirements);
    return c.json(r, r.isValid ? 200 : ((o.failureStatus ?? 200) as 200));
  });
  m.app.post("/settle", async (c) => {
    const { paymentPayload, paymentRequirements } = await c.req.json<{ paymentPayload: PaymentPayload; paymentRequirements: PaymentRequirements }>();
    m.settleCalls.push({ payload: paymentPayload, requirements: paymentRequirements });
    const r = await facilitator.settle(paymentPayload, paymentRequirements);
    if (m.hangAfterSubmit > 0) {
      m.hangAfterSubmit--;
      await new Promise<void>((resolve) => hangs.push(resolve)); // submitted (or not), but the answer never comes in time
    }
    return c.json(r, r.success ? 200 : ((o.failureStatus ?? 200) as 200));
  });

  // MOCK mirror node: GET /api/v1/transactions/0.0.x-secs-nanos
  m.app.get("/api/v1/transactions/:id", (c) => {
    const want = c.req.param("id");
    const hit = m.mirrorHidden ? undefined : m.submissions.find((s) => s.id.replace("@", "-").replace(/\.(\d{9})$/, "-$1") === want);
    if (!hit) return c.json({ _status: { messages: [{ message: "Not found" }] } }, 404);
    return c.json({
      transactions: [{ transaction_id: want, result: "SUCCESS", name: "CRYPTOTRANSFER", transfers: hit.transfers.map((t) => ({ account: t.account, amount: Number(t.amount), is_approval: false })) }],
    });
  });
  return m;
}
