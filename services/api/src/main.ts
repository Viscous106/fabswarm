// Start the market API: `pnpm -F @pcbx/api start`.
// Env: PORT (8787), PCBX_DB (data/api.sqlite), PCBX_DEV_FAUCET=1 to enable /ledger/faucet,
// PCBX_OPERATOR_TOKEN to allow registry writes over HTTP,
// PCBX_HOST (127.0.0.1: the API has no authentication, keep it local), PCBX_VERIFIER_ADDRESS (required) = the only address allowed to post scores.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { LocalJobBoard } from "./jobBoard.ts";
import { LocalLedger } from "./ledger.ts";
import { LocalRegistry, type SeedRecord } from "./registry.ts";

const verifier = process.env.PCBX_VERIFIER_ADDRESS ?? "";
if (!/^0x[0-9a-fA-F]{40}$/.test(verifier) || /^0x0{40}$/.test(verifier)) {
  console.error("PCBX_VERIFIER_ADDRESS must be the verifier's EVM address: it is the only address allowed to post scores.");
  process.exit(1);
}

const port = Number(process.env.PORT ?? 8787);
const dbPath = process.env.PCBX_DB ?? "data/api.sqlite";
if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });

const db = openDb(dbPath);
const ledger = new LocalLedger(db);
const registry = new LocalRegistry(db);
const seed = JSON.parse(readFileSync(new URL("../registry.seed.json", import.meta.url), "utf8")) as { records: SeedRecord[] };
if (registry.seed(seed.records)) console.log(`registry seeded with ${seed.records.length} records`);

const board = new LocalJobBoard(db, ledger, { verifier: verifier as `0x${string}`, now: () => Math.floor(Date.now() / 1000) });

const app = createApp({
  db,
  ledger,
  registry,
  board,
  faucet: process.env.PCBX_DEV_FAUCET === "1",
  operatorToken: process.env.PCBX_OPERATOR_TOKEN ?? "",
});
// The phase-1 API has no authentication (anyone may move ledger funds or post scores), so it listens on localhost only
// unless PCBX_HOST says otherwise. Do not expose it to a network you do not trust.
const hostname = process.env.PCBX_HOST ?? "127.0.0.1";
serve({ fetch: app.fetch, port, hostname }, (info) => console.log(`pcbx api listening on http://localhost:${info.port} (db: ${dbPath})`));
