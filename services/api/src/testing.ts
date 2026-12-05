// An in-memory API for tests of other packages (verifier, manufacturer, agent kit, e2e): the real app on a
// throwaway database with a controllable clock. `fetch` calls it in-process, so no ports are opened.
import type { Address } from "@fabswarm/core";
import { openDb } from "./db.ts";
import { LocalJobBoard } from "./jobBoard.ts";
import { LocalLedger } from "./ledger.ts";
import { LocalRegistry } from "./registry.ts";
import { createApp } from "./app.ts";

export const OPERATOR = "test-operator-token";
export const VERIFIER: Address = "0x00000000000000000000000000000000000000fe";

export function makeApi(opts: { faucet?: boolean; t0?: number; verifier?: Address; readOnly?: boolean; writeToken?: string; maxStoreBytes?: number } = {}) {
  const db = openDb(":memory:");
  const clock = { t: opts.t0 ?? 1000 };
  const ledger = new LocalLedger(db);
  const registry = new LocalRegistry(db);
  const board = new LocalJobBoard(db, ledger, { verifier: opts.verifier ?? VERIFIER, now: () => clock.t });
  const app = createApp({ db, ledger, registry, board, faucet: opts.faucet ?? true, operatorToken: OPERATOR, now: () => clock.t, readOnly: opts.readOnly ?? false, ...(opts.writeToken !== undefined ? { writeToken: opts.writeToken } : {}), ...(opts.maxStoreBytes !== undefined ? { maxStoreBytes: opts.maxStoreBytes } : {}) });
  const json = (path: string, body: unknown, headers: Record<string, string> = {}, method = "POST") =>
    app.request(path, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const fetchApp = ((url: string | URL | Request, init?: RequestInit) => app.request(typeof url === "string" ? url : url instanceof URL ? url.href : url, init)) as typeof fetch;
  return { db, ledger, registry, board, app, json, clock, fetch: fetchApp };
}
