// The Tachi daemon's HTTP API, as this adapter uses it.
//
// Most calls go through the official SDK (@tachibtc/tachi-sdk-ts). Two routes the daemon serves are not in the published
// SDK (0.3.0), so they are called directly here, with the same error handling:
//   GET /tachi_evmLogs?from_height&to_height[&address][&topic0..3]  -> { logs, truncated, scanned_to }  (at most 2,000 blocks)
//   GET /tachi_getBlock?height                                    -> { height, hash, time, ... }
// Shapes were read from the live signet daemon (5 Dec 2026). Hashes and ids come back WITHOUT 0x; this module adds it.
import { TachiClient, type EVMReceipt } from "@tachibtc/tachi-sdk-ts";

export const SIGNET_RPC = "https://rpc-signet.tachibtc.com";
export const SIGNET_EXPLORER = "https://signet.tachibtcscan.com";
export const MAX_LOG_RANGE = 2_000; // blocks per /tachi_evmLogs call, inclusive range is from..from+1999

export class TachiRpcError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TachiRpcError";
    this.status = status;
  }
}

export interface TachiLog {
  log_index: number;
  address: string;
  topics: string[];
  data: string;
  tx_hash: string;
  height: number;
  tx_index: number;
}

export interface TachiBlock {
  height: number;
  hash: string;
  time: number; // unix seconds
}

export interface TachiVtxo {
  id: string;
  owner: string;
  amount: number;
  spent: boolean;
  locked: boolean;
  height: number;
}

// The receipt as the daemon returns it (the SDK's EVMReceipt plus the fields the daemon also sends).
export type TachiReceipt = EVMReceipt & {
  tx_hash: string;
  height: number;
  tx_index: number;
  block_time: number;
  from: string;
  to?: string;
  return_data?: string;
  gas_limit?: number;
  gas_price?: number;
};

export interface TachiRpcOptions {
  baseUrl?: string; // default: the signet daemon
  timeoutMs?: number; // per request (default 20 s)
  fetch?: typeof fetch;
}

export class TachiRpc {
  readonly baseUrl: string;
  readonly sdk: TachiClient;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(o: TachiRpcOptions = {}) {
    this.baseUrl = (o.baseUrl ?? SIGNET_RPC).replace(/\/+$/, "");
    this.timeoutMs = o.timeoutMs ?? 20_000;
    this.fetchImpl = o.fetch ?? globalThis.fetch.bind(globalThis);
    this.sdk = new TachiClient({ baseUrl: this.baseUrl, timeoutMs: this.timeoutMs, fetch: this.fetchImpl } as never);
  }

  // GET a daemon route. Returns null on 404 or on the daemon's "not found" answers when `nullIfMissing` is set.
  async get<T>(path: string, params: Record<string, string | number | undefined>, nullIfMissing = false): Promise<T | null> {
    const url = new URL(path, `${this.baseUrl}/`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    let res: Response;
    try {
      res = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      throw new TachiRpcError(`GET ${path}: the Tachi daemon did not answer (${(e as Error).name})`, undefined, { cause: e });
    }
    const text = await res.text();
    if (!res.ok) {
      if (nullIfMissing && (res.status === 404 || /\bno\b.*\b(receipt|block|tx)\b|not found/i.test(text))) return null;
      throw new TachiRpcError(`GET ${path}: HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new TachiRpcError(`GET ${path}: the answer is not JSON`, res.status);
    }
  }

  // The latest committed block height.
  async height(): Promise<number> {
    const s = (await this.sdk.getStatus()) as { result?: { sync_info?: { latest_block_height?: string } } };
    const h = Number(s.result?.sync_info?.latest_block_height);
    if (!Number.isSafeInteger(h) || h <= 0) throw new TachiRpcError("tachi_status: no latest block height");
    return h;
  }

  async block(height: number): Promise<TachiBlock | null> {
    return this.get<TachiBlock>("/tachi_getBlock", { height }, true);
  }

  // Every log in [from, to] matching the filter, paging through the daemon's 2,000-block windows (and its own
  // truncation inside a window).
  async logs(f: { from: number; to: number; address?: string; topics?: (string | null)[] }): Promise<TachiLog[]> {
    if (!(Number.isSafeInteger(f.from) && f.from >= 1 && f.to >= f.from)) {
      if (f.to < f.from) return [];
      throw new TachiRpcError(`evmLogs: bad range ${f.from}..${f.to}`);
    }
    const params: Record<string, string | undefined> = { address: f.address?.toLowerCase() };
    (f.topics ?? []).forEach((t, i) => {
      if (t) params[`topic${i}`] = t.toLowerCase();
    });
    const out: TachiLog[] = [];
    let from = f.from;
    while (from <= f.to) {
      const to = Math.min(f.to, from + MAX_LOG_RANGE - 1);
      const r = await this.get<{ logs: TachiLog[] | null; truncated: boolean; scanned_to: number }>("/tachi_evmLogs", { ...params, from_height: from, to_height: to });
      if (!r) throw new TachiRpcError("evmLogs: empty answer");
      out.push(...(r.logs ?? []));
      const scanned = r.truncated ? r.scanned_to : to;
      if (!Number.isSafeInteger(scanned) || scanned < from) throw new TachiRpcError(`evmLogs: the daemon made no progress at height ${from}`);
      from = scanned + 1;
    }
    return out;
  }

  async receipt(hash: string): Promise<TachiReceipt | null> {
    return this.get<TachiReceipt>("/tachi_evmReceipt", { hash: strip0x(hash) }, true);
  }

  async vtxos(pubKeyHex: string): Promise<TachiVtxo[]> {
    const r = await this.get<{ vtxos: TachiVtxo[] | null }>("/tachi_addressVtxos", { address: pubKeyHex });
    return r?.vtxos ?? [];
  }

  async nonce(pubKeyHex: string): Promise<bigint> {
    return this.sdk.getEvmNonce(pubKeyHex);
  }

  async call(req: { from?: string; to?: string; data: string }): Promise<{ status: number; gas_used: number; return_data?: string; error?: string }> {
    const body: Record<string, string> = { data: req.data };
    if (req.from) body.from = req.from;
    if (req.to) body.to = req.to;
    return (await this.sdk.evmCall(body as never)) as never;
  }

  async code(address: string): Promise<string> {
    const r = (await this.sdk.getEvmCode(address)) as { code?: string };
    return r.code && r.code !== "" ? r.code : "0x";
  }
}

export const strip0x = (h: string) => (h.startsWith("0x") || h.startsWith("0X") ? h.slice(2) : h);
export const with0x = (h: string) => (h.startsWith("0x") ? h.toLowerCase() : `0x${h.toLowerCase()}`);
export const explorerTx = (hash: string, explorer = SIGNET_EXPLORER) => `${explorer}/tx/${strip0x(hash)}`;
export const explorerAddress = (address: string, explorer = SIGNET_EXPLORER) => `${explorer}/address/${address.toLowerCase()}`;
