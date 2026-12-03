import type { Address } from "@pcbx/core";
import { openDb } from "../src/db.ts";
import { LocalJobBoard } from "../src/jobBoard.ts";
import { LocalLedger } from "../src/ledger.ts";
import { LocalRegistry } from "../src/registry.ts";
import { createApp } from "../src/app.ts";

export const OPERATOR = "test-operator-token";
export const VERIFIER: Address = "0x00000000000000000000000000000000000000fe";

export function makeApi(opts: { faucet?: boolean; t0?: number; verifier?: Address } = {}) {
  const db = openDb(":memory:");
  const clock = { t: opts.t0 ?? 1000 };
  const ledger = new LocalLedger(db);
  const registry = new LocalRegistry(db);
  const board = new LocalJobBoard(db, ledger, { verifier: opts.verifier ?? VERIFIER, now: () => clock.t });
  const app = createApp({ db, ledger, registry, board, faucet: opts.faucet ?? true, operatorToken: OPERATOR });
  const json = (path: string, body: unknown, headers: Record<string, string> = {}, method = "POST") =>
    app.request(path, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { db, ledger, registry, board, app, json, clock };
}
