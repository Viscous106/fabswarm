// LIVE smoke test: one real x402 payment on Hedera testnet through the real facilitator, with nothing mocked.
//   buyer  = X402Payments, a real ECDSA account signs a HBAR transfer (it submits nothing)
//   seller = requireX402Payment (Hono, called in-process), settling through the real facilitator, mirror node and consensus
// It moves a small amount of testnet HBAR from the payer to the payee. Run it where the network is reachable:
//
//   node --env-file=.env.local packages/adapter-x402/scripts/live-smoke.ts
//
// Env (the key is read from the variable named by LIVE_PAYER_KEY_VAR and never printed):
//   LIVE_PAYER_KEY_VAR   name of the env var holding the payer's 0x + 32-byte ECDSA key        (default PCBX_KEY_D1)
//   LIVE_PAYEE_EVM       the payee's EVM address; its 0.0.x account is looked up on the mirror node
//                        (default: the verifier of the hosted demo, 0x5b9b7f07281a2f1cb2a3b8452c5fd052fea784c5)
//   LIVE_AMOUNT          tinybars to pay                                                          (default 100000 = 0.001 HBAR)
//   PCBX_X402_FACILITATOR_URL                                                  (default https://x402.org/facilitator)
import { decodeHeader, HEADERS } from "@fabswarm/core";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { PrivateKey } from "@x402/hedera";
import { Hono } from "hono";
import { X402Payments, requireX402Payment } from "../src/index.ts";

const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
const FACILITATOR = (process.env.PCBX_X402_FACILITATOR_URL ?? "https://x402.org/facilitator").replace(/\/+$/, "");
const AMOUNT = process.env.LIVE_AMOUNT ?? "100000";
const PAYEE_EVM = (process.env.LIVE_PAYEE_EVM ?? "0x5b9b7f07281a2f1cb2a3b8452c5fd052fea784c5").toLowerCase();
const keyVar = process.env.LIVE_PAYER_KEY_VAR ?? "PCBX_KEY_D1";

const die = (m: string): never => {
  console.error(`FAIL: ${m}`);
  process.exit(1);
};
const step = (m: string) => console.log(`\n== ${m}`);
const ms = (t0: number) => `${((Date.now() - t0) / 1000).toFixed(1)} s`;

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.json();
}
async function account(evm: string): Promise<{ id: string; balance: bigint; ecdsa: boolean }> {
  const a = await getJson(`${MIRROR}/accounts/${evm}`).catch((e: Error) => (/HTTP 404/.test(e.message) ? null : Promise.reject(e)));
  if (!a?.account) return die(`no Hedera account exists for ${evm}: fund it from the faucet / a transfer first`);
  return { id: a.account as string, balance: BigInt(a.balance.balance), ecdsa: a.key?._type === "ECDSA_SECP256K1" };
}

const keyHex = process.env[keyVar]?.trim() ?? "";
if (!/^0x[0-9a-fA-F]{64}$/.test(keyHex)) die(`${keyVar} must hold a 0x-prefixed 32-byte ECDSA private key (run with node --env-file=.env.local)`);
const payerKey = PrivateKey.fromStringECDSA(keyHex.slice(2));
const payerEvm = `0x${payerKey.publicKey.toEvmAddress()}`.toLowerCase();

step("accounts on the mirror node");
const [payer, payee] = await Promise.all([account(payerEvm), account(PAYEE_EVM)]);
console.log(`payer ${payer.id} (${payerEvm}) balance ${payer.balance} tinybars, ECDSA key set: ${payer.ecdsa}`);
console.log(`payee ${payee.id} (${PAYEE_EVM}) balance ${payee.balance} tinybars, ECDSA key set: ${payee.ecdsa}`);
if (!payer.ecdsa) die("the payer account is hollow (no key yet): it must sign one self-paid transaction first");
if (!payee.ecdsa) die("the payee account is hollow: the facilitator's alias policy refuses it");
if (payer.balance < BigInt(AMOUNT) * 3n) die("the payer needs more HBAR (amount + fees)");

step(`facilitator ${FACILITATOR}`);
const supported = await getJson(`${FACILITATOR}/supported`);
const hedera = (supported.kinds as any[]).find((k) => k.network === "hedera:testnet" && k.scheme === "exact");
if (!hedera) die("the facilitator does not list exact on hedera:testnet");
const feePayer = String(hedera.extra?.feePayer);
console.log(`lists exact on hedera:testnet, fee payer ${feePayer}`);
if (feePayer === payer.id || feePayer === payee.id) die("the fee payer is the payer or the payee");

const buyer = new X402Payments({
  accountId: payer.id,
  privateKey: payerKey,
  maxAmountPerPayment: String(BigInt(AMOUNT) * 2n),
  expectedPayTo: () => payee.id, // from the mirror lookup above, never from the 402
  allowedFeePayers: [feePayer],
});

let handlerRuns = 0;
const app = new Hono();
app.post(
  "/work",
  requireX402Payment({
    getRequirements: async () => ({
      scheme: "exact", network: "hedera:testnet", asset: "0.0.0", amount: AMOUNT, payTo: payee.id, maxTimeoutSeconds: 110, extra: { purpose: "live-smoke" },
    }),
    facilitator: new HTTPFacilitatorClient({ url: FACILITATOR }),
    network: "hedera:testnet",
    assetId: "0.0.0",
  }),
  (c) => {
    handlerRuns++;
    return c.json({ ok: true, delivered: "the paid work" });
  },
);

step("1. unpaid request -> 402");
let t0 = Date.now();
const first = await app.request("/work", { method: "POST" });
if (first.status !== 402) die(`expected 402, got ${first.status}: ${await first.text()}`);
const required = decodeHeader<{ accepts: any[] }>(first.headers.get(HEADERS.required) ?? "");
const req = required.accepts[0];
console.log(`402 in ${ms(t0)}: pay ${req.amount} tinybars of ${req.asset} on ${req.network} to ${req.payTo}, fee payer ${req.extra?.feePayer}`);

step("2. the buyer signs (nothing is submitted)");
t0 = Date.now();
const { paymentRef } = await buyer.pay(req, payerEvm as `0x${string}`);
const signedAt = Date.now();
console.log(`signed in ${ms(t0)}; payload ${paymentRef.length} bytes (not printed); transaction id ${buyer.display(paymentRef)}`);

step("3. paid request -> the seller verifies, runs the handler, settles through the real facilitator");
t0 = Date.now();
const paid = await app.request("/work", { method: "POST", headers: { [HEADERS.signature]: buyer.signatureHeader(paymentRef) } });
const body = await paid.text();
console.log(`HTTP ${paid.status} in ${ms(t0)} (${ms(signedAt)} after signing): ${body}`);
if (paid.status !== 200) die("the paid request was not delivered");
const receipt = decodeHeader<{ success?: boolean; transaction?: string; network?: string; payer?: string }>(paid.headers.get(HEADERS.response) ?? "");
console.log(`settlement receipt: success=${receipt.success} transaction=${receipt.transaction} payer=${receipt.payer}`);
if (!receipt.success || !receipt.transaction) die("no successful settlement receipt");
if (handlerRuns !== 1) die(`the handler ran ${handlerRuns} times`);

step("4. replay the same payload: must not deliver or charge again");
const replay = await app.request("/work", { method: "POST", headers: { [HEADERS.signature]: buyer.signatureHeader(paymentRef) } });
console.log(`HTTP ${replay.status}: ${(await replay.text()).slice(0, 200)}; handler ran ${handlerRuns} time(s) in total`);
if (handlerRuns !== 1) die("the replay ran the handler again");

step("5. the transaction on the mirror node (consensus)");
const mirrorId = receipt.transaction!.replace(/^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/, "$1-$2-$3");
let rec: any;
for (let i = 0; i < 12 && !rec; i++) {
  await new Promise((r) => setTimeout(r, 2500));
  try {
    rec = (await getJson(`${MIRROR}/transactions/${mirrorId}`)).transactions?.[0];
  } catch {
    // not there yet: the mirror node lags consensus by a few seconds
  }
}
if (!rec) die("the transaction did not show on the mirror node within 30 s");
const credit = (rec.transfers as { account: string; amount: number }[]).find((t) => t.account === payee.id);
const debit = (rec.transfers as { account: string; amount: number }[]).find((t) => t.account === payer.id);
console.log(`result ${rec.result}, consensus ${rec.consensus_timestamp}`);
console.log(`payee credited ${credit?.amount}, payer debited ${debit?.amount}`);
console.log(`HashScan: https://hashscan.io/testnet/transaction/${receipt.transaction}`);
if (rec.result !== "SUCCESS" || String(credit?.amount) !== AMOUNT) die("the transfer is not what was paid for");

console.log("\nPASS: one real x402 payment settled on Hedera testnet through the real facilitator.");
