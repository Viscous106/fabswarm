// Why a page could not read the market, in plain words. When a load fails with ApiUnavailable (or a RemoteError), the
// page asks GET <PCBX_API_URL>/health once to tell apart: nothing listening, another program on that port, the market
// API with its chain indexer behind, or the market API failing one request. Each gets its own fix.
import { RemoteError } from "@fabswarm/core";
import { ApiUnavailable } from "./api.ts";
import type { ApiHealth, ApiProblem } from "./apiProblemText.ts";

export { describeApiProblem, type ApiHealth, type ApiProblem, type ProblemText } from "./apiProblemText.ts";

export const HEALTH_TIMEOUT_MS = 1500;

export async function checkApiHealth(apiUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = HEALTH_TIMEOUT_MS): Promise<ApiHealth> {
  let res: Response;
  try {
    res = await fetchImpl(`${apiUrl.replace(/\/+$/, "")}/health`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return { kind: "none" };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // not JSON: not the market API
  }
  const b = (body && typeof body === "object" ? body : {}) as { ok?: unknown; mode?: unknown; lagging?: unknown };
  if (res.status === 200 && b.ok === true) return { kind: "ok", mode: b.mode === "chain" ? "chain" : "local" };
  if (res.status === 503 && b.ok === false && b.mode === "chain" && typeof b.lagging === "string") return { kind: "lagging", reason: b.lagging };
  return { kind: "other", status: res.status };
}

// null: the error is not about reaching or reading the API (a bug in this site); the caller rethrows it.
export async function explainApiFailure(e: unknown, apiUrl: string, fetchImpl: typeof fetch = fetch): Promise<ApiProblem | null> {
  if (e instanceof ApiUnavailable) {
    return { apiUrl: e.apiUrl, url: e.url, status: e.status, code: e.code, health: await checkApiHealth(e.apiUrl, fetchImpl) };
  }
  if (e instanceof RemoteError) {
    return { apiUrl, url: null, status: e.status, code: e.code, health: await checkApiHealth(apiUrl, fetchImpl) };
  }
  return null;
}
