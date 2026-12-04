// The website's only way to read the market: HTTP GETs to the API, through core's phase-1 adapters
// (HttpJobBoard, HttpRegistry) so the website reads exactly what agents read. Nothing is cached here and nothing
// is trusted: callers hash-check what they fetch by hash. A failed connection, and any non-2xx answer except the
// API's own 404 { code } ("not there"), become ApiUnavailable, so a page can say what went wrong instead of crashing.
// That includes another program answering at PCBX_API_URL (it does not send the API's { code }).
import { HttpJobBoard, HttpRegistry, RemoteError, type BoardEvent, type JobView, type RegistryPort } from "@fabswarm/core";

export interface ApiConfig {
  apiUrl: string;
  // Phase 3: the ENS registry, read straight from Sepolia (names, rules, rate cards and their on-chain history).
  registry?: RegistryPort;
}

export interface FailedRequest {
  url: string; // the request that failed
  status: number; // what came back
  code: string | null; // the API's { code }, when the answer carried one
}

export class ApiUnavailable extends Error {
  readonly apiUrl: string;
  readonly url: string | null; // null: not known (a connection failure says only where it was going)
  readonly status: number | null; // null: no answer at all
  readonly code: string | null;
  constructor(apiUrl: string, cause: unknown, answered?: FailedRequest) {
    super(
      answered
        ? `GET ${answered.url} answered HTTP ${answered.status}${answered.code ? ` (${answered.code})` : ""}`
        : `Cannot reach the API at ${apiUrl}`,
      { cause },
    );
    this.apiUrl = apiUrl;
    this.url = answered?.url ?? null;
    this.status = answered?.status ?? null;
    this.code = answered?.code ?? null;
  }
}

// The API answers every error as JSON { code }. Reads the code without consuming the response.
async function apiCode(res: Response): Promise<string | null> {
  try {
    const body: unknown = await res.clone().json();
    return body && typeof body === "object" && typeof (body as { code?: unknown }).code === "string" ? (body as { code: string }).code : null;
  } catch {
    return null;
  }
}

// What GET /health says when the API runs in chain mode (null in phase 1). `ok` is false and `lagging` says why while the
// indexer catches up or the node does not answer (the API then answers 503, which is not "down").
export interface ChainInfo {
  mode: "chain";
  chainId: number;
  contract: string;
  ok: boolean;
  lagging: string | null;
  indexedBlock: number | null;
  head: number | null;
  units?: "native" | "hedera" | "scaled" | null; // what /health says the chain's units are, when the API says (older APIs do not)
}

export interface Api {
  readonly apiUrl: string;
  listJobs(): Promise<JobView[]>;
  getJob(jobId: number): Promise<JobView | null>;
  events(): Promise<BoardEvent[]>;
  text(name: string, key: string): Promise<string | null>;
  address(name: string): Promise<string | null>;
  history(name: string, key: string): Promise<{ block: number; value: string }[]>;
  balances(): Promise<{ address: string; balance: number }[]>;
  file(hash: string): Promise<Uint8Array | null>;
  chain(): Promise<ChainInfo | null>;
}

const TIMEOUT_MS = 8000;
const enc = encodeURIComponent;

export function createApi(cfg: ApiConfig, fetchImpl: typeof fetch = fetch): Api {
  const apiUrl = cfg.apiUrl.replace(/\/+$/, "");
  const get: typeof fetch = async (input, init) => {
    let res: Response;
    try {
      res = await fetchImpl(input, { ...init, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new ApiUnavailable(apiUrl, e);
    }
    if (res.ok) return res;
    const code = await apiCode(res);
    // Only the API's own "not there" passes through (getJob, text, address and file read it as null).
    if (res.status === 404 && code !== null) return res;
    const url = input instanceof Request ? input.url : String(input);
    throw new ApiUnavailable(apiUrl, null, { url, status: res.status, code });
  };
  const board = new HttpJobBoard(apiUrl, get);
  const registry = cfg.registry ?? new HttpRegistry(apiUrl, get);

  return {
    apiUrl,
    listJobs: () => board.listJobs(),
    async getJob(jobId) {
      try {
        return await board.getJob(jobId);
      } catch (e) {
        if (e instanceof RemoteError && e.status === 404) return null;
        throw e;
      }
    },
    events: () => board.events(0),
    text: (name, key) => registry.getText(name, key),
    address: (name) => registry.getAddress(name),
    history: (name, key) => registry.textHistory(name, key),
    async balances() {
      const res = await get(`${apiUrl}/ledger/balances`);
      if (!res.ok) throw new RemoteError("BAD_RESPONSE", res.status);
      const rows: unknown = await res.json();
      if (!Array.isArray(rows)) return [];
      return rows.flatMap((r: unknown) => {
        if (typeof r !== "object" || r === null) return [];
        const { address, balance } = r as { address?: unknown; balance?: unknown };
        return typeof address === "string" && typeof balance === "number" ? [{ address, balance }] : [];
      });
    },
    async chain() {
      // Not through `get`: a chain-mode API answers 503 while its indexer catches up, and that answer carries what we want.
      let res: Response;
      try {
        res = await fetchImpl(`${apiUrl}/health`, { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (e) {
        throw new ApiUnavailable(apiUrl, e);
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return null;
      }
      if (typeof body !== "object" || body === null) return null;
      const b = body as Record<string, unknown>;
      if (b.mode !== "chain" || typeof b.contract !== "string" || typeof b.chainId !== "number") return null;
      const n = (x: unknown) => (typeof x === "number" ? x : null);
      const units = b.units === "native" || b.units === "hedera" || b.units === "scaled" ? b.units : null;
      return { mode: "chain", chainId: b.chainId, contract: b.contract.toLowerCase(), ok: b.ok === true, lagging: typeof b.lagging === "string" ? b.lagging : null, indexedBlock: n(b.indexedBlock), head: n(b.head), units };
    },
    async file(hash) {
      const res = await get(`${apiUrl}/files/${enc(hash)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new RemoteError("BAD_RESPONSE", res.status);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
