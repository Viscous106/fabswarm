// EventSource over the Hedera mirror node REST API:
//   GET {base}/api/v1/contracts/{id|evm address}/results/logs?timestamp=gte:A&timestamp=lt:B&order=asc&limit=N[&topic1=..]
// Topic filters require a timestamp window of at most 7 days, so every query is cut into windows of
// `windowSeconds` (default 7 days) from the deployment time to now, and pages are followed via links.next.
// Mirror data lags consensus by a few seconds: a log can appear a little after its transaction returns.
//
// NOT EXERCISED AGAINST A LIVE MIRROR NODE: built from the documented API and tested only with a fake fetch
// (test/mirrorNode.test.ts); the sandbox could not reach testnet.mirrornode.hedera.com.
import type { Hex } from "viem";
import { ChainError } from "./errors.ts";
import { BOARD_TOPICS, jobTopic, SEQ_PER_BLOCK, type EventSource, type RawLog } from "./events.ts";

interface MirrorLog {
  block_number: number;
  transaction_index: number;
  index: number;
  timestamp: string; // "seconds.nanoseconds"
  transaction_hash: string;
  topics: string[];
  data: string;
}

export interface MirrorNodeOptions {
  baseUrl: string; // e.g. https://testnet.mirrornode.hedera.com
  contract: string; // 0.0.x or 0x evm address
  startTimestamp: number; // unix seconds, at or before the deployment
  fetch?: typeof fetch;
  now?: () => number; // unix seconds
  windowSeconds?: number; // <= 7 days
  limit?: number; // page size (mirror max 100)
}

const WEEK = 7 * 86_400;

export class MirrorNodeEventSource implements EventSource {
  private readonly o: Required<Omit<MirrorNodeOptions, "fetch" | "now">> & { fetch: typeof fetch; now: () => number };
  private readonly seenTs = new Map<number, number>(); // cursor -> consensus second, to resume near it

  constructor(opts: MirrorNodeOptions) {
    const windowSeconds = opts.windowSeconds ?? WEEK;
    if (windowSeconds < 1 || windowSeconds > WEEK) throw new Error("windowSeconds must be in [1, 7 days]");
    this.o = {
      baseUrl: opts.baseUrl.replace(/\/+$/, ""),
      contract: opts.contract,
      startTimestamp: opts.startTimestamp,
      fetch: opts.fetch ?? fetch,
      now: opts.now ?? (() => Math.floor(Date.now() / 1000)),
      windowSeconds,
      limit: Math.min(Math.max(opts.limit ?? 100, 1), 100),
    };
  }

  async logs(q: { since: number; jobId?: number }): Promise<RawLog[]> {
    const end = this.o.now() + 1;
    let from = this.seenTs.get(q.since) ?? this.o.startTimestamp;
    const out: RawLog[] = [];
    for (; from < end; from += this.o.windowSeconds) {
      const to = Math.min(from + this.o.windowSeconds, end);
      const params = new URLSearchParams({ order: "asc", limit: String(this.o.limit) });
      params.append("timestamp", `gte:${from}`);
      params.append("timestamp", `lt:${to}`);
      if (q.jobId !== undefined) params.set("topic1", jobTopic(q.jobId));
      let path: string | null = `/api/v1/contracts/${encodeURIComponent(this.o.contract)}/results/logs?${params}`;
      while (path) {
        const res = await this.o.fetch(this.o.baseUrl + path);
        if (!res.ok) throw new ChainError("MIRROR_ERROR", res.status, { message: `${res.status} from the mirror node` });
        const body = (await res.json()) as { logs?: MirrorLog[]; links?: { next?: string | null } };
        for (const l of body.logs ?? []) {
          if (!BOARD_TOPICS.includes(l.topics[0] as Hex)) continue;
          const seq = mirrorSeq(l);
          const ts = Math.floor(Number(l.timestamp));
          this.seenTs.set(seq, ts);
          if (seq > q.since) out.push({ seq, ts, txRef: l.transaction_hash, topics: l.topics as Hex[], data: l.data as Hex });
        }
        path = body.links?.next ?? null;
      }
    }
    return out.sort((a, b) => a.seq - b.seq);
  }
}

function mirrorSeq(l: MirrorLog): number {
  if (!(l.transaction_index >= 0 && l.transaction_index < SEQ_PER_BLOCK / 1000 && l.index >= 0 && l.index < 1000)) {
    throw new ChainError("BAD_LOG", 502, { message: `mirror log index out of range (tx ${l.transaction_index}, log ${l.index})` });
  }
  const seq = l.block_number * SEQ_PER_BLOCK + l.transaction_index * 1000 + l.index;
  if (!Number.isSafeInteger(seq)) throw new ChainError("BAD_LOG", 502, { message: `block ${l.block_number} too high for a safe cursor` });
  return seq;
}
