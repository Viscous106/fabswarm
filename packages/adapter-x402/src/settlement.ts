// Did a payment's Hedera transaction reach consensus? Used by requireX402Payment when settlement was indeterminate:
// the facilitator timed out after possibly submitting, or answered "transaction_failed" (which also covers a
// DUPLICATE_TRANSACTION precheck when the same transaction is settled twice: @x402/hedera reports every submission
// error as errorReason "transaction_failed" with the SDK's message, e.g.
// "transaction 0.0.x@s.n failed precheck with status DUPLICATE_TRANSACTION against node account id 0.0.3").
//
//   success    a SUCCESS record for this id that credits payTo exactly the amount
//   failed     records for this id, none of them such a success
//   not_found  no record (yet: the mirror node lags consensus by seconds)
//   unknown    the lookup failed; nothing can be concluded
//
// mirrorNodeSettlementCheck reads the mirror node's GET /api/v1/transactions/{id}. Its answer shape is taken from the
// public REST API; it is tested only against a MOCK mirror here (unverified live).
import { mirrorNodeUrlForNetwork } from "@x402/hedera";

export type SettlementStatus = "success" | "failed" | "not_found" | "unknown";
export interface SettlementQuery {
  transactionId: string; // "0.0.x@secs.nanos" (the SDK's form)
  network: string;
  payTo: string;
  amount: string; // tinybars
}
export type SettlementCheck = (q: SettlementQuery) => Promise<SettlementStatus>;

const SDK_ID = /^(\d+\.\d+\.\d+)@(\d+)\.(\d{9})$/;

export function toMirrorTransactionId(id: string): string {
  const m = SDK_ID.exec(id);
  if (!m) throw new Error(`not a plain Hedera transaction id: ${id}`);
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export interface MirrorCheckOptions {
  baseUrl?: string; // default: the public mirror node for the query's network (@x402/hedera's mirrorNodeUrlForNetwork)
  timeoutMs?: number; // default 10 s
  fetch?: typeof fetch;
}

// The mirror node's records for one transaction id: an array (possibly empty), "not_found" (404) or "unknown".
async function mirrorRecords(o: MirrorCheckOptions, transactionId: string, network: string): Promise<unknown[] | "not_found" | "unknown"> {
  let url: string;
  try {
    url = `${(o.baseUrl ?? mirrorNodeUrlForNetwork(network)).replace(/\/+$/, "")}/api/v1/transactions/${toMirrorTransactionId(transactionId)}`;
  } catch {
    return "unknown";
  }
  try {
    const res = await (o.fetch ?? fetch)(url, { signal: AbortSignal.timeout(o.timeoutMs ?? 10_000) });
    if (res.status === 404) return "not_found";
    if (!res.ok) return "unknown";
    const txs = ((await res.json()) as { transactions?: unknown })?.transactions;
    return Array.isArray(txs) ? txs : "unknown";
  } catch {
    return "unknown";
  }
}

// Is this transaction id already on the network (any record, successful or not)? Asked before a FRESH payload's handler
// runs, so a payload settled through another store (a restart, another instance) cannot buy a second delivery.
export type TxStatus = "known" | "not_found" | "unknown";
export type TxStatusCheck = (q: { transactionId: string; network: string }) => Promise<TxStatus>;

export function mirrorNodeTxStatus(o: MirrorCheckOptions = {}): TxStatusCheck {
  return async (q) => {
    const txs = await mirrorRecords(o, q.transactionId, q.network);
    if (txs === "not_found" || txs === "unknown") return txs;
    return txs.length === 0 ? "not_found" : "known";
  };
}

export function mirrorNodeSettlementCheck(o: MirrorCheckOptions = {}): SettlementCheck {
  return async (q) => {
    const txs = await mirrorRecords(o, q.transactionId, q.network);
    if (txs === "not_found" || txs === "unknown") return txs;
    if (txs.length === 0) return "not_found";
    const want = BigInt(q.amount);
    for (const t of txs as { result?: unknown; transfers?: unknown }[]) {
      if (t?.result !== "SUCCESS" || !Array.isArray(t.transfers)) continue;
      let credited = 0n;
      for (const tr of t.transfers as { account?: unknown; amount?: unknown }[]) {
        if (tr?.account !== q.payTo || (typeof tr.amount !== "number" && typeof tr.amount !== "string")) continue;
        try {
          credited += BigInt(tr.amount);
        } catch {
          return "unknown"; // not an integer amount: not an answer we understand
        }
      }
      if (credited === want) return "success";
    }
    return "failed";
  };
}
