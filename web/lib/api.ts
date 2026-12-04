// The website's only way to read the market: HTTP GETs to the API, through core's phase-1 adapters
// (HttpJobBoard, HttpRegistry) so the website reads exactly what agents read. Nothing is cached here and nothing
// is trusted: callers hash-check what they fetch by hash. Failures to connect become ApiUnavailable, so a page
// can say "start the API" instead of crashing.
import { HttpJobBoard, HttpRegistry, RemoteError, type BoardEvent, type JobView, type RegistryPort } from "@pcbx/core";

export interface ApiConfig {
  apiUrl: string;
  // Phase 3: the ENS registry, read straight from Sepolia (names, rules, rate cards and their on-chain history).
  registry?: RegistryPort;
}

export class ApiUnavailable extends Error {
  readonly apiUrl: string;
  constructor(apiUrl: string, cause: unknown) {
    super(`Cannot reach the API at ${apiUrl}`, { cause });
    this.apiUrl = apiUrl;
  }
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
}

const TIMEOUT_MS = 8000;
const enc = encodeURIComponent;

export function createApi(cfg: ApiConfig, fetchImpl: typeof fetch = fetch): Api {
  const apiUrl = cfg.apiUrl.replace(/\/+$/, "");
  const get: typeof fetch = async (input, init) => {
    try {
      return await fetchImpl(input, { ...init, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new ApiUnavailable(apiUrl, e);
    }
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
    async file(hash) {
      const res = await get(`${apiUrl}/files/${enc(hash)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new RemoteError("BAD_RESPONSE", res.status);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
