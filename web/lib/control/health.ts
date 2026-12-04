// Is the stack up? One short GET /health per service, in parallel, from the server (never the browser).
// Designers have no port, so they are shown by the last thing they did on the board.
import type { BoardEvent } from "@fabswarm/core";
import { verifierName } from "../keys.ts";
import { describeName, type NameBook } from "../names.ts";

export interface ServiceTarget {
  id: string;
  label: string;
  url: string | null; // base URL; null when nothing is known
  simulated: boolean;
  note: string | null; // e.g. "demo port: the registry lists no endpoint"
}

export interface ServiceStatus extends ServiceTarget {
  up: boolean;
  catchingUp?: boolean; // chain mode: the API answers 503 while its indexer catches up; that is "waiting", not "down"
  detail: string;
  ms: number | null;
}

export const HEALTH_TIMEOUT_MS = 1500;

export async function checkService(t: ServiceTarget, fetchImpl: typeof fetch, timeoutMs = HEALTH_TIMEOUT_MS): Promise<ServiceStatus> {
  if (t.url === null) return { ...t, up: false, detail: "no endpoint in the registry", ms: null };
  const url = `${t.url.replace(/\/+$/, "")}/health`;
  const started = Date.now();
  try {
    const res = await fetchImpl(url, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    const ms = Date.now() - started;
    if (res.ok) return { ...t, up: true, detail: "answers /health", ms };
    if (res.status === 503) {
      const lagging = await laggingReason(res);
      if (lagging !== null) return { ...t, up: false, catchingUp: true, detail: `indexer catching up (${lagging})`, ms };
    }
    return { ...t, up: false, detail: `HTTP ${res.status}`, ms };
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    const code = (e as { cause?: { code?: string } })?.cause?.code;
    if (name === "TimeoutError" || name === "AbortError") return { ...t, up: false, detail: `no answer within ${timeoutMs} ms`, ms: null };
    if (code === "ECONNREFUSED") return { ...t, up: false, detail: "not running (connection refused)", ms: null };
    return { ...t, up: false, detail: "not reachable", ms: null };
  }
}

// The chain-mode API answers 503 {ok:false, mode:"chain", lagging:"<reason>"} while the indexer is behind or the node is silent.
async function laggingReason(res: Response): Promise<string | null> {
  try {
    const b: unknown = await res.json();
    if (typeof b === "object" && b !== null && (b as { mode?: unknown }).mode === "chain" && typeof (b as { lagging?: unknown }).lagging === "string") return (b as { lagging: string }).lagging;
  } catch {
    // not JSON: a plain 503
  }
  return null;
}

export const checkAll = (targets: readonly ServiceTarget[], fetchImpl: typeof fetch, timeoutMs = HEALTH_TIMEOUT_MS): Promise<ServiceStatus[]> =>
  Promise.all(targets.map((t) => checkService(t, fetchImpl, timeoutMs)));

// The ports `make demo` (scripts/demo.sh) starts them on. Used only when the registry lists no endpoint.
const DEMO_PORTS: Record<string, number> = { verifier: 8788, mill: 8791, sim: 8792 };
const demoUrl = (name: string): string | null => {
  const port = DEMO_PORTS[name.split(".")[0] ?? ""];
  return port === undefined ? null : `http://localhost:${port}`;
};

export interface TargetInput {
  apiUrl: string;
  book: NameBook;
  endpoints: Readonly<Record<string, string | null | undefined>>; // registry name -> agent-endpoint[web]
  rootName: string;
}

export function buildTargets(i: TargetInput): ServiceTarget[] {
  const entry = (name: string, label: string, simulated: boolean): ServiceTarget => {
    const listed = i.endpoints[name];
    if (listed) return { id: name, label, url: listed, simulated, note: null };
    const url = demoUrl(name);
    return { id: name, label, url, simulated, note: url ? "demo port: the registry lists no endpoint" : null };
  };
  const verifier = verifierName(i.rootName);
  return [
    { id: "api", label: "API", url: i.apiUrl, simulated: false, note: null },
    entry(verifier, "verifier", false),
    ...i.book.records.filter((r) => r.role === "manufacturer").map((r) => entry(r.name, r.name, describeName(i.book, r.name).simulated)),
  ];
}

export interface DesignerSeen {
  name: string;
  lastType: string | null;
  lastJobId: number | null;
  lastAt: number | null;
  ageSeconds: number | null;
}

const DESIGNER_EVENTS = new Set(["Committed", "Revealed", "Scored"]);

export function designerActivity(events: readonly BoardEvent[], book: NameBook, nowSec: number): DesignerSeen[] {
  const addrOf = (name: string) => book.byName.get(name)?.address?.toLowerCase() ?? null;
  return book.records
    .filter((r) => r.role === "designer")
    .map((r): DesignerSeen => {
      const addr = addrOf(r.name);
      let last: BoardEvent | null = null;
      for (const e of events) {
        if (!DESIGNER_EVENTS.has(e.type) || addr === null) continue;
        const who = typeof e.data.designer === "string" ? e.data.designer.toLowerCase() : null;
        if (who === addr && (last === null || e.seq > last.seq)) last = e;
      }
      return last
        ? { name: r.name, lastType: last.type, lastJobId: last.jobId, lastAt: last.ts, ageSeconds: Math.max(0, nowSec - last.ts) }
        : { name: r.name, lastType: null, lastJobId: null, lastAt: null, ageSeconds: null };
    });
}
