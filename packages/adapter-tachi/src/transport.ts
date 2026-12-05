// A viem transport that speaks Tachi.
//
// Tachi has no Ethereum JSON-RPC: its daemon has its own HTTP routes, and its transactions are Schnorr-signed spends of
// VTXOs. This transport answers the Ethereum methods our code uses by calling those routes, so the existing EVM adapter
// (EvmJobBoard, JsonRpcEventSource, the API's indexer) runs on Tachi unchanged, with one exception that is not hidden:
// native value. Tachi contracts cannot hold or send BTC, so a transaction with value is refused here, loudly.
//
//   eth_chainId, net_version        Tachi's EVM chain id 1413695561 ("TCHI")
//   eth_blockNumber                 the latest committed height
//   eth_getBlockByNumber            height, hash, timestamp (other header fields are not Tachi's and are zero)
//   eth_call, eth_estimateGas       /tachi_evmCall (a revert carries the contract's revert data, so viem names the error)
//   eth_getCode                     /tachi_evmCode
//   eth_getLogs                     /tachi_evmLogs, paged; topic OR-lists and later topics filtered here
//   eth_getTransactionReceipt       /tachi_evmReceipt
//   eth_sendTransaction             TachiSender: simulate, pick VTXOs, sign with the configured key, wait for the receipt
//   eth_accounts                    the configured keys' addresses
// Anything else is refused with "method not supported on Tachi" instead of a made-up answer.
//
// Log positions: a log's `logIndex` is reported as transactionIndex * 1000 + its index in the transaction (the daemon's
// own numbering is per transaction). That is the same for every query whatever its filter, so event cursors built on
// it (seq = block * 10^7 + logIndex) stay stable.
import { EVM_CHAIN_ID } from "@tachibtc/tachi-sdk-ts";
import { custom, numberToHex, type Hex, type Transport } from "viem";
import { TachiRpc, with0x, type TachiLog, type TachiReceipt } from "./rpc.ts";
import { TachiRevertError, type TachiSender } from "./sender.ts";

export const TACHI_CHAIN_ID = Number(EVM_CHAIN_ID); // 1413695561
export const LOG_INDEX_PER_TX = 1_000;
const ZERO32 = `0x${"00".repeat(32)}` as Hex;
const ZERO_BLOOM = `0x${"00".repeat(256)}` as Hex;

export class TachiUnsupportedError extends Error {
  readonly code = -32601;
  constructor(method: string, why = "it has no equivalent on Tachi") {
    super(`${method} is not supported on Tachi: ${why}`);
    this.name = "TachiUnsupportedError";
  }
}

export interface TachiTransportOptions {
  rpc: TachiRpc;
  sender?: TachiSender; // without one, the transport is read-only (eth_sendTransaction is refused)
}

type Filter = { address?: string | string[]; fromBlock?: string; toBlock?: string; topics?: (string | string[] | null)[]; blockHash?: string };

export function tachiTransport(o: TachiTransportOptions): Transport {
  const blockTimes = new Map<number, { hash: Hex; time: number }>();
  const block = async (height: number) => {
    const hit = blockTimes.get(height);
    if (hit) return hit;
    const b = await o.rpc.block(height);
    if (!b) return null;
    const v = { hash: with0x(b.hash) as Hex, time: b.time };
    blockTimes.set(height, v);
    if (blockTimes.size > 5_000) blockTimes.delete(blockTimes.keys().next().value!);
    return v;
  };
  const heightOf = async (tag: unknown): Promise<number> => {
    if (tag === undefined || tag === "latest" || tag === "pending" || tag === "safe" || tag === "finalized") return o.rpc.height(); // BFT: committed is final
    if (tag === "earliest") return 1;
    if (typeof tag === "string" && /^0x[0-9a-f]+$/i.test(tag)) return Number(BigInt(tag));
    throw new TachiUnsupportedError(`block tag ${String(tag)}`);
  };

  const formatLog = async (l: TachiLog | (Omit<TachiLog, "height" | "tx_hash" | "tx_index"> & { height?: number }), ctx: { height: number; txHash: string; txIndex: number }) => {
    const b = await block(ctx.height);
    return {
      address: l.address.toLowerCase() as Hex,
      topics: l.topics.map((t) => t.toLowerCase() as Hex),
      data: (l.data || "0x") as Hex,
      blockNumber: numberToHex(ctx.height),
      blockHash: b?.hash ?? null,
      blockTimestamp: b ? numberToHex(b.time) : undefined,
      transactionHash: with0x(ctx.txHash) as Hex,
      transactionIndex: numberToHex(ctx.txIndex),
      logIndex: numberToHex(ctx.txIndex * LOG_INDEX_PER_TX + l.log_index),
      removed: false,
    };
  };

  const formatReceipt = async (r: TachiReceipt) => {
    const b = await block(r.height);
    const logs = [];
    for (const l of r.logs ?? []) logs.push(await formatLog(l as never, { height: r.height, txHash: r.tx_hash, txIndex: r.tx_index }));
    return {
      transactionHash: with0x(r.tx_hash) as Hex,
      transactionIndex: numberToHex(r.tx_index),
      blockHash: b?.hash ?? ZERO32,
      blockNumber: numberToHex(r.height),
      from: r.from.toLowerCase() as Hex,
      to: r.to ? (r.to.toLowerCase() as Hex) : null,
      contractAddress: r.contract_address ? (with0x(r.contract_address) as Hex) : null,
      cumulativeGasUsed: numberToHex(r.gas_used),
      gasUsed: numberToHex(r.gas_used),
      effectiveGasPrice: numberToHex(r.gas_price ?? 1),
      logs,
      logsBloom: ZERO_BLOOM,
      status: r.status === 1 ? "0x1" : "0x0",
      type: "0x0",
    };
  };

  const call = async (tx: { from?: string; to?: string; data?: string; input?: string; value?: string }) => {
    if (tx.value && BigInt(tx.value) !== 0n) throw new TachiUnsupportedError("a call with value", "Tachi contracts cannot hold or send native BTC (pay in a token)");
    const r = await o.rpc.call({ ...(tx.from ? { from: tx.from } : {}), ...(tx.to ? { to: tx.to } : {}), data: tx.data ?? tx.input ?? "0x" });
    if (r.status !== 1) throw new TachiRevertError(`execution reverted${r.error ? `: ${r.error}` : ""}`, (r.return_data ?? "0x") as Hex);
    return r;
  };

  const getLogs = async (f: Filter) => {
    if (f.blockHash) throw new TachiUnsupportedError("eth_getLogs by blockHash");
    const from = await heightOf(f.fromBlock ?? "latest");
    const to = await heightOf(f.toBlock ?? "latest");
    const addresses = f.address === undefined ? [undefined] : (Array.isArray(f.address) ? f.address : [f.address]).map((a) => a.toLowerCase());
    const topics = (f.topics ?? []).map((t) => (t === null || t === undefined ? null : Array.isArray(t) ? t.map((x) => x.toLowerCase()) : [t.toLowerCase()]));
    // Push single-valued topics to the daemon; OR-lists are filtered below.
    const pushed = topics.map((t) => (t && t.length === 1 ? t[0]! : null));
    const out = [];
    for (const address of addresses) {
      for (const l of await o.rpc.logs({ from: Math.max(1, from), to, ...(address ? { address } : {}), topics: pushed })) {
        const ok = topics.every((t, i) => t === null || t.includes((l.topics[i] ?? "").toLowerCase()));
        if (ok) out.push(await formatLog(l, { height: l.height, txHash: l.tx_hash, txIndex: l.tx_index }));
      }
    }
    return out.sort((a, b) => Number(BigInt(a.blockNumber) - BigInt(b.blockNumber)) || Number(BigInt(a.logIndex) - BigInt(b.logIndex)));
  };

  return custom(
    {
      async request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
        const p = (params ?? []) as unknown[];
        switch (method) {
          case "eth_chainId":
            return numberToHex(TACHI_CHAIN_ID);
          case "net_version":
            return String(TACHI_CHAIN_ID);
          case "eth_blockNumber":
            return numberToHex(await o.rpc.height());
          case "eth_getBlockByNumber": {
            const height = await heightOf(p[0]);
            const b = await block(height);
            if (!b) return null;
            return {
              number: numberToHex(height),
              hash: b.hash,
              parentHash: ZERO32,
              timestamp: numberToHex(b.time),
              nonce: "0x0000000000000000",
              difficulty: "0x0",
              gasLimit: numberToHex(1_000_000n),
              gasUsed: "0x0",
              miner: `0x${"00".repeat(20)}`,
              extraData: "0x",
              logsBloom: ZERO_BLOOM,
              transactionsRoot: ZERO32,
              stateRoot: ZERO32,
              receiptsRoot: ZERO32,
              sha3Uncles: ZERO32,
              size: "0x0",
              transactions: [],
              uncles: [],
            };
          }
          case "eth_call":
            return (await call(p[0] as never)).return_data ?? "0x";
          case "eth_estimateGas": {
            const r = await call(p[0] as never);
            return numberToHex((BigInt(r.gas_used) * 13n) / 10n + 10_000n);
          }
          case "eth_getCode":
            return o.rpc.code(String(p[0]));
          case "eth_getLogs":
            return getLogs((p[0] ?? {}) as Filter);
          case "eth_getTransactionReceipt": {
            const r = await o.rpc.receipt(String(p[0]));
            return r ? formatReceipt(r) : null;
          }
          case "eth_getTransactionByHash": {
            // Only what viem's receipt waiter needs: a committed transaction is reported by its receipt.
            const r = await o.rpc.receipt(String(p[0]));
            if (!r) return null;
            return { hash: with0x(r.tx_hash), blockNumber: numberToHex(r.height), blockHash: (await block(r.height))?.hash ?? ZERO32, from: r.from.toLowerCase(), to: r.to?.toLowerCase() ?? null, transactionIndex: numberToHex(r.tx_index), input: "0x", value: "0x0", nonce: "0x0", gas: numberToHex(r.gas_limit ?? r.gas_used), gasPrice: numberToHex(r.gas_price ?? 1), type: "0x0", v: "0x0", r: ZERO32, s: ZERO32 };
          }
          case "eth_accounts":
            return o.sender?.addresses() ?? [];
          case "eth_sendTransaction": {
            if (!o.sender) throw new TachiUnsupportedError("eth_sendTransaction", "this transport is read-only (no keys configured)");
            const tx = p[0] as { from: string; to?: string; data?: string; input?: string; value?: string; gas?: string };
            if (tx.value && BigInt(tx.value) !== 0n) throw new TachiUnsupportedError("a transaction with value", "Tachi contracts cannot hold or send native BTC (pay in a token)");
            const { hash } = await o.sender.send({ from: tx.from, ...(tx.to ? { to: tx.to } : {}), data: (tx.data ?? tx.input ?? "0x") as Hex });
            return hash;
          }
          default:
            throw new TachiUnsupportedError(method);
        }
      },
    },
    { retryCount: 0 },
  );
}
