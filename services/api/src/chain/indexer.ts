// Chain mode's indexer: polls the JobBoard contract and writes what happened into the API's own event log, so the
// website, the SSE stream and every reader keep one sequence of events (and one seq space, shared with the signed
// quote logs posted over HTTP).
//
// One poll takes the next range of blocks after the cursor, up to the head minus `confirmations`, and reads:
//   - every log of the contract in that exact range (JsonRpcEventSource.logsInRange: board events, PayoutDeferred, Withdrawn);
//   - each block with its transactions, for the native transfers whose calldata is a quote memo (and the receipt of
//     each such candidate: only a successful one is a payment).
// derive.ts turns that into ordered items; they are written in ONE SQLite transaction together with the new cursor,
// each under its unique chain position (block, tx index, log index, sub), so a crash or restart never loses or
// doubles an event, and re-reading blocks already indexed adds nothing. Subscribers are told after the commit.
//
// A node whose log index lags its head (some relays) is covered by `confirmations`: a block is read only once
// that many newer blocks exist. There is no reorg handling: on anvil and Hedera blocks are final.
import { JsonRpcEventSource, toRemoteError, type Units } from "@fabswarm/adapter-evm";
import { RemoteError, type BoardEvent } from "@fabswarm/core";
import type { Address, PublicClient } from "viem";
import { tx, type Db } from "../db.ts";
import { insertEvent, notify } from "../events.ts";
import { decodeMemo, deriveItems, type ChainLog, type MemoTransfer } from "./derive.ts";

export interface ChainIndexerOptions {
  db: Db;
  client: PublicClient;
  contract: Address;
  chainId: number;
  units: Units;
  startBlock: bigint; // the first block to read (the contract's deployment block); a fresh database only
  confirmations?: number; // read a block once this many newer blocks exist (default 0)
  maxBlockRange?: number; // blocks per poll (default 200; 1000 when memoTransfers is false)
  // Scan every block for native memo transfers (default true). false when payments are x402 (PCBX_PAYMENTS=x402): those
  // are CryptoTransfers the facilitator submits, never a memo transfer, so only the blocks holding a contract log are read,
  // for their timestamps. The scan is one request per block, which a public relay rate-limits on a long catch-up.
  memoTransfers?: boolean;
  backoffMs?: number; // first retry delay after a failed poll, doubling up to 30 s (default 1000)
  log?: (line: string) => void;
  // The recipients a memo transfer may be labelled a quote payment for (payees.ts), read when a batch holds a memo
  // transfer. If it throws the poll fails and is retried.
  payees: () => Promise<ReadonlySet<string>>;
  onIngest?: () => void; // called after a batch that added events is committed (chain mode drops its GET /jobs cache)
}

const MAX_BACKOFF_MS = 30_000;
const BLOCK_FETCH_CONCURRENCY = 8;

export class ChainIndexerError extends Error {
  readonly code = "CHAIN_DB_MISMATCH";
}

export class ChainIndexer {
  private readonly o: ChainIndexerOptions;
  private readonly contract: Address;
  private readonly confirmations: bigint;
  private readonly maxRange: bigint;
  private readonly source: JsonRpcEventSource;
  private queue: Promise<unknown> = Promise.resolve();
  private loop: Promise<void> | null = null;
  private stopped = true;
  private wake: (() => void) | null = null;
  private ignoredMemo = 0; // memo transfers to a non-payee seen since this process started
  private failures = 0; // consecutive failed syncs
  private lastCode = "";

  constructor(o: ChainIndexerOptions) {
    this.o = o;
    this.contract = o.contract.toLowerCase() as Address;
    this.confirmations = BigInt(o.confirmations ?? 0);
    // 200 bounds the per-block scan (one getBlock each); without it a poll is one eth_getLogs, up to the relay's 1000-block cap.
    this.maxRange = BigInt(o.maxBlockRange ?? (o.memoTransfers === false ? 1000 : 200));
    if (this.confirmations < 0n || this.maxRange < 1n) throw new Error("confirmations must be >= 0 and maxBlockRange >= 1");
    this.source = new JsonRpcEventSource({ client: o.client, address: this.contract, maxBlockRange: this.maxRange });
    o.db.exec(`
      CREATE TABLE IF NOT EXISTS chain_cursor (
        id INTEGER PRIMARY KEY CHECK (id = 1), chain_id INTEGER NOT NULL, contract TEXT NOT NULL, block INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chain_events (
        block INTEGER NOT NULL, tx_index INTEGER NOT NULL, log_index INTEGER NOT NULL, sub INTEGER NOT NULL, seq INTEGER NOT NULL,
        PRIMARY KEY (block, tx_index, log_index, sub));
    `);
    // The database belongs to one contract on one chain. A fresh one gets its cursor now; a database that already
    // holds events without a cursor is a phase-1 market, whose jobs would collide with the chain's.
    tx(o.db, () => {
      const row = o.db.prepare("SELECT chain_id, contract FROM chain_cursor WHERE id = 1").get();
      if (row) {
        if (Number(row.chain_id) !== o.chainId || String(row.contract) !== this.contract) {
          throw new ChainIndexerError(`CHAIN_DB_MISMATCH: this database indexes contract ${String(row.contract)} on chain ${String(row.chain_id)}; use another PCBX_DB`);
        }
        return;
      }
      if (o.db.prepare("SELECT 1 FROM events LIMIT 1").get()) {
        throw new ChainIndexerError("CHAIN_DB_MISMATCH: this database already holds phase-1 market events; use a fresh PCBX_DB for chain mode");
      }
      o.db.prepare("INSERT INTO chain_cursor (id, chain_id, contract, block) VALUES (1, ?, ?, ?)").run(o.chainId, this.contract, Number(o.startBlock) - 1);
    });
  }

  // The last block fully written to the log (startBlock - 1 before the first poll).
  indexedBlock(): number {
    return Number(this.o.db.prepare("SELECT block FROM chain_cursor WHERE id = 1").get()!.block);
  }

  // Read up to the (confirmed) head. Returns how many events were added. Throws on an RPC failure; whatever was
  // committed before the failure stays.
  sync(): Promise<number> {
    const run = this.queue.then(async () => {
      let added = 0;
      try {
        for (;;) {
          const r = await this.pollOnce();
          added += r.added;
          if (r.caughtUp) break;
        }
      } catch (e) {
        this.failures++;
        this.lastCode = e instanceof RemoteError ? e.code : toRemoteError(e).code;
        throw e;
      }
      this.failures = 0;
      return added;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  // Memo transfers (well-formed memo, successful) whose recipient was not a registered payee, seen since this process started:
  // they are not labelled as payments. /health shows it as ignoredMemoTransfers (a rising number is someone spoofing, or a
  // payee missing from the registry).
  ignoredMemoTransfers(): number {
    return this.ignoredMemo;
  }

  // How many syncs in a row failed, and the last one's error code (for /health).
  failing(): { count: number; code: string } {
    return { count: this.failures, code: this.lastCode };
  }

  // Poll every intervalMs until stop(). A failure is logged and retried after a growing pause.
  start(intervalMs = 1000): void {
    if (this.loop) return;
    this.stopped = false;
    this.loop = (async () => {
      let failures = 0;
      while (!this.stopped) {
        let pause = intervalMs;
        try {
          await this.sync();
          failures = 0;
        } catch (e) {
          failures++;
          pause = Math.min(MAX_BACKOFF_MS, (this.o.backoffMs ?? 1000) * 2 ** Math.min(failures - 1, 20));
          this.o.log?.(`chain indexer: poll failed (${describe(e)}); retrying in ${pause} ms`);
        }
        if (this.stopped) break;
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, pause);
          this.wake = () => (clearTimeout(t), resolve());
        });
        this.wake = null;
      }
    })();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    await this.loop;
    this.loop = null;
    await this.queue;
  }

  private async pollOnce(): Promise<{ added: number; caughtUp: boolean }> {
    const { client, db } = this.o;
    const head = await client.getBlockNumber();
    const safe = head - this.confirmations;
    const from = BigInt(this.indexedBlock()) + 1n;
    if (from > safe) return { added: 0, caughtUp: true };
    const to = from + this.maxRange - 1n < safe ? from + this.maxRange - 1n : safe;

    const logs: ChainLog[] = await this.source.logsInRange(from, to);

    const blockTs = new Map<bigint, number>();
    const transfers: MemoTransfer[] = [];
    const scan = this.o.memoTransfers ?? true;
    const numbers: bigint[] = [];
    if (scan) for (let n = from; n <= to; n++) numbers.push(n);
    else numbers.push(...new Set(logs.map((l) => l.blockNumber)));
    for (let i = 0; i < numbers.length; i += BLOCK_FETCH_CONCURRENCY) {
      const batch = numbers.slice(i, i + BLOCK_FETCH_CONCURRENCY);
      if (!scan) {
        for (const b of await Promise.all(batch.map((n) => client.getBlock({ blockNumber: n })))) blockTs.set(b.number, Number(b.timestamp));
        continue;
      }
      const blocks = await Promise.all(batch.map((n) => client.getBlock({ blockNumber: n, includeTransactions: true })));
      for (const b of blocks) {
        blockTs.set(b.number, Number(b.timestamp));
        const candidates = b.transactions.filter((t) => t.to && t.value > 0n && decodeMemo(t.input) !== null);
        const receipts = await Promise.all(candidates.map((t) => client.getTransactionReceipt({ hash: t.hash })));
        candidates.forEach((t, k) => {
          if (receipts[k]!.status !== "success") return;
          transfers.push({ blockNumber: b.number, transactionIndex: t.transactionIndex, hash: t.hash, from: t.from, to: t.to!, value: t.value, input: t.input });
        });
      }
    }

    const ignored: MemoTransfer[] = [];
    const items = deriveItems({
      contract: this.contract, units: this.o.units, logs, transfers, warn: this.o.log, payees: transfers.length > 0 ? await this.o.payees() : new Set(),
      ignored: (t) => ignored.push(t),
      blockTs: (n) => {
        const ts = blockTs.get(n);
        if (ts === undefined) throw new Error(`block ${n} was not read`);
        return ts;
      },
    });

    const added = tx(db, (): BoardEvent[] => {
      const out: BoardEvent[] = [];
      const seen = db.prepare("SELECT 1 FROM chain_events WHERE block = ? AND tx_index = ? AND log_index = ? AND sub = ?");
      const mark = db.prepare("INSERT INTO chain_events (block, tx_index, log_index, sub, seq) VALUES (?, ?, ?, ?, ?)");
      for (const it of items) {
        const key = [Number(it.block), it.txIndex, it.logIndex, it.sub] as const;
        if (seen.get(...key)) continue;
        const e = insertEvent(db, it.type, it.jobId, it.data, it.ts);
        mark.run(...key, e.seq);
        out.push(e);
      }
      db.prepare("UPDATE chain_cursor SET block = ? WHERE id = 1").run(Number(to));
      return out;
    });
    this.ignoredMemo += ignored.length;
    if (added.length > 0) this.o.onIngest?.();
    for (const e of added) notify(db, e);
    return { added: added.length, caughtUp: to >= safe };
  }
}

// What went wrong, without the RPC URL (a hosted endpoint carries its API key in it) or the raw node message.
function describe(e: unknown): string {
  if (e instanceof RemoteError && !(e as { cause?: unknown }).cause) return e.message;
  const r = toRemoteError(e);
  const name = e instanceof Error ? e.name : typeof e;
  return `${r.code}, ${name}`;
}
