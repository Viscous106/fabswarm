// Where the board's events come from, and how a contract log becomes a BoardEvent.
//
// An EventSource returns the JobBoard's raw logs in order, each with a numeric cursor (`seq`). Cursors are
// increasing within one source but not contiguous, and are specific to the source that produced them:
//   JSON-RPC (eth_getLogs):  seq = blockNumber * 10^7 + logIndex (block-wide log index)
//   mirror node (Hedera):    seq = blockNumber * 10^7 + transactionIndex * 10^3 + index (log index in the tx)
// Both stay below 2^53 up to block 9 * 10^8.
import type { BoardEvent, BoardEventType } from "@fabswarm/core";
import { decodeEventLog, encodeEventTopics, numberToHex, pad, type Address, type Hex, type PublicClient } from "viem";
import { jobBoardAbi } from "./abi.ts";
import { ChainError, toRemoteError } from "./errors.ts";
import { fromContractValue, type Units } from "./units.ts";

export const SEQ_PER_BLOCK = 10_000_000;

export interface RawLog {
  seq: number;
  ts: number; // unix seconds of the block / consensus timestamp
  txRef: string; // transaction hash
  topics: Hex[];
  data: Hex;
}

// A log of the contract as the node reports it, unfiltered and decoded no further: every event the contract emits (the
// board's, PayoutDeferred, Withdrawn, VerifierSet...), with its position in the chain.
export interface ContractLog {
  blockNumber: bigint;
  transactionIndex: number;
  logIndex: number; // block-wide
  transactionHash: Hex;
  topics: Hex[];
  data: Hex;
}

export interface EventSource {
  // Every JobBoard log with seq > since, ascending; only those of one job when jobId is given.
  logs(q: { since: number; jobId?: number }): Promise<RawLog[]>;
}

export const BOARD_EVENTS = ["JobPosted", "Committed", "Revealed", "Scored", "Finalized", "Refunded", "PrintStarted", "PrintDone"] as const satisfies readonly BoardEventType[];
export const BOARD_TOPICS: Hex[] = BOARD_EVENTS.map((eventName) => encodeEventTopics({ abi: jobBoardAbi, eventName })[0] as Hex);
export const jobTopic = (jobId: number): Hex => pad(numberToHex(jobId), { size: 32 });

export function seqOf(blockNumber: bigint | number, logIndex: number): number {
  if (!Number.isInteger(logIndex) || logIndex < 0 || logIndex >= SEQ_PER_BLOCK) throw new ChainError("BAD_LOG", 502, { message: `log index ${logIndex} out of range` });
  const seq = Number(blockNumber) * SEQ_PER_BLOCK + logIndex;
  if (!Number.isSafeInteger(seq)) throw new ChainError("BAD_LOG", 502, { message: `block ${blockNumber} too high for a safe cursor` });
  return seq;
}

interface RpcLog {
  address?: Hex;
  blockNumber: Hex | null;
  transactionIndex?: Hex | null;
  blockTimestamp?: Hex;
  logIndex: Hex | null;
  transactionHash: Hex | null;
  topics: Hex[];
  data: Hex;
  removed?: boolean;
}

// eth_getLogs over block ranges of at most maxBlockRange (default 1000: public RPCs such as Hashio cap the range; the exact cap is UNVERIFIED LIVE, lower it if a live run answers with a range error).
export class JsonRpcEventSource implements EventSource {
  private readonly client: PublicClient;
  private readonly address: Address;
  private readonly fromBlock: bigint;
  private readonly maxBlockRange: bigint;
  private readonly blockTs = new Map<bigint, number>();

  constructor(opts: { client: PublicClient; address: Address; fromBlock?: bigint; maxBlockRange?: bigint }) {
    this.client = opts.client;
    this.address = opts.address;
    this.fromBlock = opts.fromBlock ?? 0n;
    this.maxBlockRange = opts.maxBlockRange ?? 1_000n;
    if (this.maxBlockRange < 1n) throw new Error("maxBlockRange must be >= 1");
  }

  async logs(q: { since: number; jobId?: number }): Promise<RawLog[]> {
    try {
      const sinceBlock = BigInt(Math.max(0, Math.floor(q.since / SEQ_PER_BLOCK)));
      const start = sinceBlock > this.fromBlock ? sinceBlock : this.fromBlock;
      const head = await this.client.getBlockNumber();
      const out: RawLog[] = [];
      for (let from = start; from <= head; from += this.maxBlockRange) {
        const to = from + this.maxBlockRange - 1n < head ? from + this.maxBlockRange - 1n : head;
        const topics: (Hex | Hex[] | null)[] = [BOARD_TOPICS, q.jobId === undefined ? null : jobTopic(q.jobId)];
        const logs = (await this.client.request({
          method: "eth_getLogs",
          params: [{ address: this.address, fromBlock: numberToHex(from), toBlock: numberToHex(to), topics }],
        })) as unknown as RpcLog[];
        for (const l of logs) {
          if (l.removed || l.blockNumber === null || l.logIndex === null || l.transactionHash === null) continue;
          const block = BigInt(l.blockNumber);
          const seq = seqOf(block, Number(l.logIndex));
          if (seq <= q.since) continue;
          out.push({ seq, ts: await this.timestamp(block, l.blockTimestamp), txRef: l.transactionHash, topics: l.topics, data: l.data });
        }
      }
      return out.sort((a, b) => a.seq - b.seq);
    } catch (e) {
      throw toRemoteError(e);
    }
  }

  // Every log of the contract in blocks fromBlock..toBlock (inclusive), NO topic filter, in chain order. For a reader that
  // needs more than the board events and where each sits in its block (services/api's indexer); `logs` stays the
  // board-events-by-cursor view. The range is split into maxBlockRange chunks; removed logs, logs without a position and
  // logs of another address are dropped.
  async logsInRange(fromBlock: bigint, toBlock: bigint): Promise<ContractLog[]> {
    const address = this.address.toLowerCase();
    const out: ContractLog[] = [];
    try {
      for (let from = fromBlock; from <= toBlock; from += this.maxBlockRange) {
        const to = from + this.maxBlockRange - 1n < toBlock ? from + this.maxBlockRange - 1n : toBlock;
        const logs = (await this.client.request({
          method: "eth_getLogs",
          params: [{ address: this.address, fromBlock: numberToHex(from), toBlock: numberToHex(to) }],
        })) as unknown as RpcLog[];
        for (const l of logs) {
          if (l.removed || l.blockNumber === null || l.logIndex === null || l.transactionHash === null || l.transactionIndex == null) continue;
          if (l.address?.toLowerCase() !== address) continue;
          const blockNumber = BigInt(l.blockNumber);
          if (blockNumber < fromBlock || blockNumber > toBlock) continue;
          out.push({ blockNumber, transactionIndex: Number(l.transactionIndex), logIndex: Number(l.logIndex), transactionHash: l.transactionHash, topics: l.topics, data: l.data });
        }
      }
    } catch (e) {
      throw toRemoteError(e);
    }
    return out.sort((a, b) => (a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : a.logIndex - b.logIndex));
  }

  private async timestamp(block: bigint, fromLog: Hex | undefined): Promise<number> {
    const hit = this.blockTs.get(block);
    if (hit !== undefined) return hit;
    const ts = fromLog ? Number(BigInt(fromLog)) : Number((await this.client.getBlock({ blockNumber: block })).timestamp);
    this.blockTs.set(block, ts);
    return ts;
  }
}

const lower = (a: string) => a.toLowerCase();

// A contract log as the BoardEvent LocalJobBoard would have written: same type, jobId and data keys, addresses in
// lower case, amounts in port units. data.txRef is added for explorer links. Non-board logs return null.
export function toBoardEvent(log: RawLog, units: Units): BoardEvent | null {
  let d;
  try {
    d = decodeEventLog({ abi: jobBoardAbi, topics: log.topics as [Hex, ...Hex[]], data: log.data });
  } catch {
    return null;
  }
  const base = { seq: log.seq, ts: log.ts };
  const tx = { txRef: log.txRef };
  switch (d.eventName) {
    case "JobPosted": {
      const a = d.args;
      return {
        ...base,
        type: "JobPosted",
        jobId: Number(a.jobId),
        data: {
          client: lower(a.client),
          bounty: fromContractValue(a.bounty, units),
          draftHash: a.draftHash,
          rulesHash: a.rulesHash,
          commitDl: Number(a.commitDl),
          revealDl: Number(a.revealDl),
          scoreDl: Number(a.scoreDl),
          ...tx,
        },
      };
    }
    case "Committed":
      return { ...base, type: "Committed", jobId: Number(d.args.jobId), data: { designer: lower(d.args.designer), commitment: d.args.commitment, ...tx } };
    case "Revealed":
      return { ...base, type: "Revealed", jobId: Number(d.args.jobId), data: { designer: lower(d.args.designer), layoutHash: d.args.layoutHash, order: d.args.order, ...tx } };
    case "Scored": {
      const a = d.args;
      return { ...base, type: "Scored", jobId: Number(a.jobId), data: { designer: lower(a.designer), pass: a.pass, areaMm2: a.areaMm2, reportHash: a.reportHash, ...tx } };
    }
    case "Finalized": {
      const a = d.args;
      return { ...base, type: "Finalized", jobId: Number(a.jobId), data: { winner: lower(a.winner), bounty: fromContractValue(a.bounty, units), caller: lower(a.caller), ...tx } };
    }
    case "Refunded": {
      const a = d.args;
      return { ...base, type: "Refunded", jobId: Number(a.jobId), data: { client: lower(a.client), bounty: fromContractValue(a.bounty, units), caller: lower(a.caller), ...tx } };
    }
    case "PrintStarted":
      return { ...base, type: "PrintStarted", jobId: Number(d.args.jobId), data: { manufacturer: lower(d.args.manufacturer), paymentRef: d.args.paymentTxId, ...tx } };
    case "PrintDone":
      return { ...base, type: "PrintDone", jobId: Number(d.args.jobId), data: { manufacturer: lower(d.args.manufacturer), photoHash: d.args.photoHash, ...tx } };
    default:
      return null; // VerifierSet, PayoutDeferred, Withdrawn: not board events
  }
}
