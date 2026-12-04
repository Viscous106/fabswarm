// What one range of blocks adds to the event log, as a pure function of what the chain says about it:
//   - each JobBoard log as the BoardEvent LocalJobBoard would have written (toBoardEvent: same type, jobId, data
//     keys, addresses in lower case, amounts in port units) plus data.txRef, the transaction hash;
//   - the money it moved, as Payment events shaped like LocalLedger's ({ txId, from, to, amount, reason, memo }, plus
//     txRef): the bounty into the contract (JobPosted), the award to the winner (Finalized), the refund to the client
//     (Refunded); a payout the recipient refused stays in the contract (PayoutDeferred) until it is pulled
//     (Withdrawn);
//   - every successful native transfer whose calldata is exactly the quote memo ChainPayments sends
//     (paymentMemo: canonical JSON { jobId, quoteHash }) AND whose recipient is a registered payee (payees.ts) as a
//     "402-payment", the same reason LedgerPayments uses. Anyone can send a memo to anyone: a memo transfer to a stranger
//     is not a ②/③ payment and is reported through `ignored`, not turned into an event.
// Items are ordered by (block, transaction index, log index, sub); a transfer has no log and sorts at log index -1 in
// its transaction, a Payment derived from a log right after that log (sub 1). That position is also the unique key
// that makes ingestion idempotent.
import { fromContractValue, fromRpcValue, jobBoardAbi, seqOf, toBoardEvent, type Units } from "@fabswarm/adapter-evm";
import { canonicalBytes, type BoardEventType } from "@fabswarm/core";
import { decodeEventLog, hexToBytes, toHex, type Address, type Hex } from "viem";

export interface ChainLog {
  blockNumber: bigint;
  transactionIndex: number;
  logIndex: number;
  transactionHash: Hex;
  topics: Hex[];
  data: Hex;
}

// A transaction that succeeded and carried value with a quote memo as its calldata (the caller checks the receipt).
export interface MemoTransfer {
  blockNumber: bigint;
  transactionIndex: number;
  hash: Hex;
  from: Address;
  to: Address;
  value: bigint; // JSON-RPC value units
  input: Hex;
}

export interface Item {
  block: bigint;
  txIndex: number;
  logIndex: number; // -1 for a transfer
  sub: number; // 0 the event itself, 1 the Payment derived from it
  type: BoardEventType;
  jobId: number;
  data: Record<string, unknown>;
  ts: number; // the block's timestamp
}

const MEMO_MAX_BYTES = 256;
const utf8 = new TextDecoder("utf-8", { fatal: true });

// The memo ChainPayments puts in calldata, or null for anything else: the bytes must be exactly
// canonicalBytes({ jobId, quoteHash }), so reordered keys, whitespace or extra fields are not a memo.
export function decodeMemo(input: Hex): { jobId: number; quoteHash: Hex } | null {
  if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(input) || input.length > 2 + 2 * MEMO_MAX_BYTES) return null;
  let v: unknown;
  try {
    v = JSON.parse(utf8.decode(hexToBytes(input)));
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(v).length !== 2) return null;
  const { jobId, quoteHash } = v as Record<string, unknown>;
  if (typeof jobId !== "number" || !Number.isSafeInteger(jobId) || jobId < 0) return null;
  if (typeof quoteHash !== "string" || !/^0x[0-9a-f]{64}$/.test(quoteHash)) return null;
  const memo = { jobId, quoteHash: quoteHash as Hex };
  return toHex(canonicalBytes(memo)) === input.toLowerCase() ? memo : null;
}

const lower = (a: string) => a.toLowerCase() as Address;

export interface DeriveInput {
  contract: Address;
  units: Units;
  logs: readonly ChainLog[]; // every log the contract emitted in the range
  transfers: readonly MemoTransfer[];
  // Recipients (lower-case addresses) a memo transfer may be labelled a payment for: see payees.ts. A transfer with a
  // well-formed memo to anyone else is not a quote payment and is handed to `ignored` instead.
  payees: ReadonlySet<string>;
  ignored?: (t: MemoTransfer) => void;
  blockTs: (block: bigint) => number;
  warn?: (line: string) => void;
}

export function deriveItems(p: DeriveInput): Item[] {
  const contract = lower(p.contract);
  const out: Item[] = [];
  const at = (l: { blockNumber: bigint; transactionIndex: number }, logIndex: number, sub: number) => ({
    block: l.blockNumber, txIndex: l.transactionIndex, logIndex, sub, ts: p.blockTs(l.blockNumber),
  });
  const payment = (jobId: number, txHash: Hex, from: string, to: string, amount: number, reason: string, memo: Record<string, unknown> | null) => ({
    type: "Payment" as const, jobId, data: { txId: txHash, txRef: txHash, from, to, amount, reason, memo },
  });

  // Payouts the contract could not push, by transaction: Finalized/Refunded in such a transaction moved nothing yet.
  const deferred = new Set<string>();
  const decoded = p.logs.map((l) => ({ l, d: decodeOther(l) }));
  for (const { l, d } of decoded) if (d?.eventName === "PayoutDeferred") deferred.add(`${l.transactionHash}:${d.jobId}:${d.to}`);
  const pushed = (l: ChainLog, jobId: number, to: string) => !deferred.has(`${l.transactionHash}:${jobId}:${to}`);

  for (const { l, d } of decoded) {
    const e = toBoardEvent({ seq: seqOf(l.blockNumber, l.logIndex), ts: p.blockTs(l.blockNumber), txRef: l.transactionHash, topics: l.topics, data: l.data }, p.units);
    if (e) {
      out.push({ ...at(l, l.logIndex, 0), type: e.type, jobId: e.jobId, data: e.data });
      const memo = { jobId: e.jobId };
      const d2 = e.data;
      if (e.type === "JobPosted") {
        out.push({ ...at(l, l.logIndex, 1), ...payment(e.jobId, l.transactionHash, String(d2.client), contract, Number(d2.bounty), "bounty", memo) });
      } else if (e.type === "Finalized" && pushed(l, e.jobId, String(d2.winner))) {
        out.push({ ...at(l, l.logIndex, 1), ...payment(e.jobId, l.transactionHash, contract, String(d2.winner), Number(d2.bounty), "award", memo) });
      } else if (e.type === "Refunded" && pushed(l, e.jobId, String(d2.client))) {
        out.push({ ...at(l, l.logIndex, 1), ...payment(e.jobId, l.transactionHash, contract, String(d2.client), Number(d2.bounty), "refund", memo) });
      }
      continue;
    }
    if (d?.eventName === "PayoutDeferred") {
      // Credited to `owedTo` inside the contract: no value left it, so it is shown as held by the contract.
      const amount = fromContractValue(d.amount, p.units);
      out.push({ ...at(l, l.logIndex, 0), ...payment(d.jobId, l.transactionHash, contract, contract, amount, "payout-deferred", { jobId: d.jobId, owedTo: d.to }) });
    } else if (d?.eventName === "Withdrawn") {
      // The contract's owed balance is per address, not per job: a withdrawal belongs to no single job.
      out.push({ ...at(l, l.logIndex, 0), ...payment(0, l.transactionHash, contract, d.to, fromContractValue(d.amount, p.units), "withdrawal", null) });
    }
  }

  for (const t of p.transfers) {
    const memo = decodeMemo(t.input);
    if (!memo || t.value <= 0n) continue;
    if (!p.payees.has(lower(t.to))) {
      p.ignored?.(t);
      continue;
    }
    let amount: number;
    try {
      amount = fromRpcValue(t.value, p.units);
    } catch {
      p.warn?.(`chain indexer: memo transfer ${t.hash} carries ${t.value}, not a whole number of port units; skipped`);
      continue;
    }
    out.push({ ...at(t, -1, 0), ...payment(memo.jobId, t.hash, lower(t.from), lower(t.to), amount, "402-payment", { jobId: memo.jobId, quoteHash: memo.quoteHash }) });
  }

  return out.sort(compareItems);
}

export function compareItems(a: Item, b: Item): number {
  if (a.block !== b.block) return a.block < b.block ? -1 : 1;
  return a.txIndex - b.txIndex || a.logIndex - b.logIndex || a.sub - b.sub;
}

type Other = { eventName: "PayoutDeferred"; jobId: number; to: Address; amount: bigint } | { eventName: "Withdrawn"; to: Address; amount: bigint };

// The two money events toBoardEvent leaves out.
function decodeOther(l: ChainLog): Other | null {
  try {
    const d = decodeEventLog({ abi: jobBoardAbi, topics: l.topics as [Hex, ...Hex[]], data: l.data });
    if (d.eventName === "PayoutDeferred") return { eventName: "PayoutDeferred", jobId: Number(d.args.jobId), to: lower(d.args.to), amount: d.args.amount };
    if (d.eventName === "Withdrawn") return { eventName: "Withdrawn", to: lower(d.args.to), amount: d.args.amount };
  } catch {
    // not one of the contract's events
  }
  return null;
}
