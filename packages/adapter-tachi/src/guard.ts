// The spending controls, shown on the live chain: the client's agent signs three x402 payments from its AgentWallet and
// each payee's key submits payWithSig, exactly as a seller's gate would:
//   allowed       to the mill, within the per-payment cap                 -> the wallet pays
//   wrong payee   to the SIMULATED manufacturer, not on the owner's list  -> PAYEE_NOT_ALLOWED
//   over the cap  to the mill, one unit above the per-payment cap         -> OVER_PAYMENT_CAP
// Without `send` every case is simulated on the SatVM (nothing committed, no gas). With `send` each is committed: the
// allowed one moves tFAB, and the refused ones are sent with a fixed gas limit so the refusal itself is a transaction on
// Tachi with a receipt (status 0) that anyone can open on the explorer. A refused transaction still costs its sender gas.
import { decodeHeader, hashJson, type PaymentRequirements } from "@fabswarm/core";
import { decodeErrorResult, encodeFunctionData, hexToSignature, type Address, type Hex } from "viem";
import { agentWalletAbi } from "./artifacts.ts";
import type { TachiDeployment } from "./deployment.ts";
import { tachiAccount } from "./keys.ts";
import { explorerTx, type TachiRpc } from "./rpc.ts";
import { TachiRevertError, TachiSender } from "./sender.ts";
import { TACHI_NETWORK, TachiX402Payments, type TachiPaymentPayload } from "./x402.ts";

export interface GuardCase {
  name: string;
  payee: string;
  amount: bigint;
  expected: "PAID" | string; // PAID, or the AgentWallet error name
  outcome: string; // PAID or the error the chain gave
  tx?: string; // explorer link when sent
}

export async function guardDemo(o: { rpc: TachiRpc; deployment: TachiDeployment; keys: { client: string; mill: string; sim: string }; send?: boolean; log?: (m: string) => void }): Promise<GuardCase[]> {
  const d = o.deployment;
  const client = tachiAccount(o.keys.client);
  const wallet = d.wallets.client;
  if (!wallet || wallet.agent !== client.address) throw new Error("the deployment has no AgentWallet for this client key");
  const mill = tachiAccount(o.keys.mill).address;
  const sim = tachiAccount(o.keys.sim).address;
  const cap = BigInt(wallet.perPayment);
  const buyer = new TachiX402Payments({ key: o.keys.client as Hex, wallet: wallet.address as Address, token: d.token as Address });
  const sender = new TachiSender({ rpc: o.rpc, keys: [o.keys.mill, o.keys.sim] });

  const cases = [
    { name: "allowed: pay the mill within the cap", payee: mill, amount: cap / 100n, expected: "PAID" },
    { name: "refused: pay the SIMULATED manufacturer (not on the owner's payee list)", payee: sim, amount: cap / 100n, expected: "PAYEE_NOT_ALLOWED" },
    { name: "refused: pay the mill above the per-payment cap", payee: mill, amount: cap + 1n, expected: "OVER_PAYMENT_CAP" },
  ];
  const out: GuardCase[] = [];
  for (const c of cases) {
    const req: PaymentRequirements = { scheme: "exact", network: TACHI_NETWORK, asset: d.token, amount: String(c.amount), payTo: c.payee, maxTimeoutSeconds: 300, extra: { jobId: 0, purpose: "guard demo" } };
    const { paymentRef } = await buyer.pay(req, client.address as Address, { payTo: c.payee });
    const sp = decodeHeader<TachiPaymentPayload>(paymentRef).payload;
    const sig = hexToSignature(sp.signature);
    const p = sp.payment;
    if (p.quoteHash !== hashJson(req)) throw new Error("internal: quote hash differs");
    const data = encodeFunctionData({
      abi: agentWalletAbi, functionName: "payWithSig",
      args: [{ payee: p.payee as Address, amount: BigInt(p.amount), jobId: BigInt(p.jobId), quoteHash: p.quoteHash, nonce: p.nonce, validBefore: BigInt(p.validBefore) }, Number(sig.v ?? 27n), sig.r, sig.s],
    });
    const dry = await o.rpc.call({ from: c.payee, to: wallet.address, data });
    let outcome = dry.status === 1 ? "PAID" : errorName(dry.return_data) ?? `reverted (${dry.error ?? "no reason"})`;
    let tx: string | undefined;
    if (o.send) {
      try {
        // the refused cases skip the sender's own simulation (it would refuse to send them) by fixing the gas limit
        const r = await sender.send({ from: c.payee, to: wallet.address, data, ...(dry.status === 1 ? {} : { gas: 120_000n }) });
        tx = explorerTx(r.hash, d.explorer);
        outcome = "PAID";
      } catch (e) {
        if (!(e instanceof TachiRevertError) || !e.txHash) throw e;
        tx = explorerTx(e.txHash, d.explorer);
        outcome = errorName(e.data) ?? outcome;
      }
    }
    out.push({ name: c.name, payee: c.payee, amount: c.amount, expected: c.expected, outcome, ...(tx ? { tx } : {}) });
    o.log?.(`${outcome === c.expected ? "as expected" : "UNEXPECTED"}  ${c.name}: ${outcome}${tx ? `  ${tx}` : ""}`);
  }
  return out;
}

function errorName(data: string | undefined): string | undefined {
  if (!data || data === "0x") return undefined;
  try {
    return decodeErrorResult({ abi: agentWalletAbi, data: data as Hex }).errorName;
  } catch {
    return undefined;
  }
}
