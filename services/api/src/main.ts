// Start the market API: `pnpm -F @fabswarm/api start`.
// Env: PORT (8787), PCBX_DB (data/api.sqlite; data/api-chain.sqlite in chain mode), PCBX_DEV_FAUCET=1 to enable
// /ledger/faucet, PCBX_OPERATOR_TOKEN to allow registry writes over HTTP,
// PCBX_HOST (127.0.0.1: the API has no authentication, keep it local), PCBX_VERIFIER_ADDRESS (required) = the only address allowed to post scores,
// PCBX_READ_ONLY=1 to refuse every non-read request (405 READ_ONLY; the public snapshot API); PCBX_WRITE_TOKEN (>= 16 characters) then lets a bearer of it POST /files and POST /logs/quote only.
// Chain mode: PCBX_CHAIN_RPC_URL + PCBX_JOBBOARD_ADDRESS (both), PCBX_CHAIN_START_BLOCK (required except on anvil),
// optional PCBX_CHAIN_ID, PCBX_CHAIN_UNITS, PCBX_CHAIN_CONFIRMATIONS, PCBX_CHAIN_POLL_MS, PCBX_CHAIN_MAX_LAG,
// PCBX_CHAIN_INDEX_WAIT_SECONDS
// (src/chain/mode.ts). The contract names the verifier.
// Tachi: PCBX_CHAIN=tachi indexes the JobBoardToken of the Tachi signet deployment (deploy/tachi/signet.json, or
// PCBX_TACHI_DEPLOYMENT) through adapter-tachi's transport, from its deployment height; the other chain settings still apply.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { serve } from "@hono/node-server";
import type { Hono } from "hono";
import type { Transport } from "viem";
import { createApp } from "./app.ts";
import { chainSettings, connectChain, type ChainMode, type ChainSettings } from "./chain/mode.ts";
import { payeeNamesFromEnv } from "./chain/payees.ts";
import { DEFAULT_INDEX_WAIT_SECONDS, startIndexerWhenReady } from "./chain/startup.ts";
import { openDb } from "./db.ts";
import { LocalJobBoard } from "./jobBoard.ts";
import { LocalLedger } from "./ledger.ts";
import { LocalRegistry, type SeedRecord } from "./registry.ts";

let chain: ChainSettings | null;
let chainTransport: Transport | undefined;
try {
  if (process.env.PCBX_CHAIN?.trim()) {
    const t = await import("@fabswarm/adapter-tachi/agent"); // loaded only for Tachi
    t.tachiModeFromEnv(process.env);
    const d = t.loadDeployment(process.env.PCBX_TACHI_DEPLOYMENT?.trim() || t.DEPLOYMENT_FILE);
    if (!d?.complete) throw new Error(`PCBX_CHAIN=tachi: no complete Tachi deployment (run \`tachi deploy\`)`);
    const rpcUrl = process.env.PCBX_TACHI_RPC_URL?.trim() || d.rpc;
    // 1 port unit = 1 tFAB base unit; the board's deployment height is where the index starts.
    chain = chainSettings({ ...process.env, PCBX_CHAIN_RPC_URL: rpcUrl, PCBX_JOBBOARD_ADDRESS: d.board, PCBX_CHAIN_START_BLOCK: String(d.startHeight), PCBX_CHAIN_UNITS: "native", PCBX_CHAIN_ID: String(d.chainId) });
    chainTransport = t.tachiTransport({ rpc: new t.TachiRpc({ baseUrl: rpcUrl }) });
  } else chain = chainSettings(process.env);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}

const verifier = process.env.PCBX_VERIFIER_ADDRESS ?? "";
if (!chain && (!/^0x[0-9a-fA-F]{40}$/.test(verifier) || /^0x0{40}$/.test(verifier))) {
  console.error("PCBX_VERIFIER_ADDRESS must be the verifier's EVM address: it is the only address allowed to post scores.");
  process.exit(1);
}

const port = Number(process.env.PORT ?? 8787);
const dbPath = process.env.PCBX_DB ?? (chain ? "data/api-chain.sqlite" : "data/api.sqlite");
if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });

const db = openDb(dbPath);
if (!chain && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chain_cursor'").get()) {
  console.error(`${dbPath} was written in chain mode; use another PCBX_DB for the local market.`);
  process.exit(1);
}
const ledger = new LocalLedger(db);
const registry = new LocalRegistry(db);
const seed = JSON.parse(readFileSync(new URL("../registry.seed.json", import.meta.url), "utf8")) as { records: SeedRecord[] };
if (registry.seed(seed.records)) console.log(`registry seeded with ${seed.records.length} records`);

let app: Hono;
let chainMode: ChainMode | undefined;
if (chain) {
  let mode;
  try {
    mode = await connectChain(chain, db, (line) => console.error(line), chainTransport);
  } catch (e) {
    console.error(`chain mode: ${(e as Error).message}`);
    process.exit(1);
  }
  app = createApp({ db, ledger, registry, board: mode.board, faucet: false, operatorToken: process.env.PCBX_OPERATOR_TOKEN ?? "", chain: mode, rootName: process.env.PCBX_ROOT_NAME?.trim() || "fabswarm.eth", readOnly: process.env.PCBX_READ_ONLY === "1", writeToken: process.env.PCBX_WRITE_TOKEN ?? "", maxStoreBytes: Number(process.env.PCBX_FILES_MAX_BYTES) > 0 ? Number(process.env.PCBX_FILES_MAX_BYTES) : 268_435_456 });
  const h = await mode.health();
  console.log(`chain mode: chain ${h.body.chainId}, JobBoard ${h.body.contract}, indexing from block ${h.body.indexedBlock + 1}`);
  chainMode = mode; // the indexer is started below, once the API listens and the payees are registered
} else {
  const board = new LocalJobBoard(db, ledger, { verifier: verifier as `0x${string}`, now: () => Math.floor(Date.now() / 1000) });
  app = createApp({
    db,
    ledger,
    registry,
    board,
    faucet: process.env.PCBX_DEV_FAUCET === "1",
    operatorToken: process.env.PCBX_OPERATOR_TOKEN ?? "",
    rootName: process.env.PCBX_ROOT_NAME?.trim() || "fabswarm.eth",
    readOnly: process.env.PCBX_READ_ONLY === "1", writeToken: process.env.PCBX_WRITE_TOKEN ?? "", maxStoreBytes: Number(process.env.PCBX_FILES_MAX_BYTES) > 0 ? Number(process.env.PCBX_FILES_MAX_BYTES) : 268_435_456,
  });
}
// The phase-1 API has no authentication (anyone may move ledger funds or post scores), so it listens on localhost only
// unless PCBX_HOST says otherwise. Do not expose it to a network you do not trust.
const hostname = process.env.PCBX_HOST ?? "127.0.0.1";
serve({ fetch: app.fetch, port, hostname }, (info) => console.log(`fabswarm api listening on http://localhost:${info.port} (db: ${dbPath})`));
// Chain mode: the indexer starts only now that the API listens (so `pnpm seed` can write the payees) and, unless the registry
// already has them, once it does or PCBX_CHAIN_INDEX_WAIT_SECONDS (default 120) has passed. See chain/startup.ts.
if (chain && chainMode) {
  chainMode.keepJobsWarm(); // the website waits 8 s and a rescan of the contract takes longer from a shared address: never make a visitor pay for one
  startIndexerWhenReady({
    mode: chainMode, registry, names: payeeNamesFromEnv(process.env), waitMs: (chain.indexWaitSeconds ?? DEFAULT_INDEX_WAIT_SECONDS) * 1000, indexerPollMs: chain.pollMs, log: (line) => console.error(line),
  });
}
