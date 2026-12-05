// The phase-1 market API (:8787). Routes are thin: they validate input, call the ledger / registry / file
// store, and map ApiError to { code } with its HTTP status.
import { timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { hashBytes, type JobBoardPort } from "@fabswarm/core";
import type { ChainMode } from "./chain/mode.ts";
import { registerChainRoutes } from "./chain/routes.ts";
import type { Db } from "./db.ts";
import { ApiError } from "./errors.ts";
import { getFile, MAX_FILE_BYTES, putFile } from "./files.ts";
import { registerJobRoutes } from "./jobRoutes.ts";
import type { LocalLedger } from "./ledger.ts";
import type { LocalRegistry } from "./registry.ts";
import { registerAgent } from "./registration.ts";

export interface ApiDeps {
  db: Db;
  ledger: LocalLedger;
  registry: LocalRegistry;
  board: JobBoardPort; // LocalJobBoard; in chain mode ChainBoardView (reads the contract, refuses writes)
  faucet: boolean; // PCBX_DEV_FAUCET=1
  operatorToken: string; // PCBX_OPERATOR_TOKEN; empty disables registry writes over HTTP
  chain?: Pick<ChainMode, "health">; // chain mode (chain/mode.ts): board and ledger writes refused, /health reports the chain
  readOnly?: boolean; // PCBX_READ_ONLY=1: every request that is not GET, HEAD or OPTIONS answers 405 READ_ONLY (the public snapshot API)
  writeToken?: string; // PCBX_WRITE_TOKEN (>= 16 characters): with readOnly, a bearer of it may POST /files and POST /logs/quote and nothing else
  rootName?: string; // PCBX_ROOT_NAME (default fabswarm.eth): agents self-register as <label>.<root> (POST /registry/register)
  now?: () => number; // unix seconds, for registration signatures; default the wall clock
  maxStoreBytes?: number; // PCBX_FILES_MAX_BYTES: with readOnly, the files table may not grow past this many bytes of content (507 STORE_FULL), so a leaked token cannot fill the disk
}

const MIN_WRITE_TOKEN = 16;
// The only writes the trusted agents and the website's control panel make to a read-only API: the files they store and the signed quote verdicts.
const TOKEN_ROUTES = new Set(["POST /files", "POST /logs/quote"]);

const EVM = /^0x[0-9a-fA-F]{40}$/;
const FAUCET_MAX = 100_000_000_000; // 1,000 HBAR per call

export function createApp(d: ApiDeps): Hono {
  if (d.writeToken && d.writeToken.length < MIN_WRITE_TOKEN) throw new Error(`PCBX_WRITE_TOKEN must be at least ${MIN_WRITE_TOKEN} characters`);
  if (d.writeToken && !d.readOnly) throw new Error("PCBX_WRITE_TOKEN only means something with PCBX_READ_ONLY=1: without it every write is already open, and the token would be ignored");
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(err.message !== err.code ? { code: err.code, message: err.message } : { code: err.code }, err.status);
    console.error(err);
    return c.json({ code: "INTERNAL" }, 500);
  });
  app.notFound((c) => c.json({ code: "NOT_FOUND" }, 404));
  // First of all, before the body is even read: a public API that has no authentication must not accept uploads (POST /files fills the
  // disk) or log rows (POST /logs/quote). The indexer writes to the database directly, never over HTTP, so reads and indexing are unaffected.
  if (d.readOnly) {
    app.use("*", async (c, next) => {
      const method = c.req.method;
      if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
      if (d.writeToken && TOKEN_ROUTES.has(`${method} ${c.req.path}`) && isOperator(c.req.header("authorization"), d.writeToken)) return next();
      return c.json({ code: "READ_ONLY" }, 405);
    });
  }
  app.use("*", bodyLimit({ maxSize: MAX_FILE_BYTES, onError: (c) => c.json({ code: "TOO_LARGE" }, 413) }));
  if (d.chain) registerChainRoutes(app, d.chain); // first, so its answers win

  app.get("/health", (c) => c.json({ ok: true }));

  // ---- files
  app.post("/files", async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.length > MAX_FILE_BYTES) throw new ApiError(413, "TOO_LARGE");
    if (bytes.length === 0) throw new ApiError(400, "EMPTY");
    if (d.readOnly && d.maxStoreBytes !== undefined && !getFile(d.db, hashBytes(bytes))) {
      const used = Number(d.db.prepare("SELECT COALESCE(SUM(LENGTH(bytes)), 0) AS n FROM files").get()?.n ?? 0);
      if (used + bytes.length > d.maxStoreBytes) throw new ApiError(507, "STORE_FULL");
    }
    const mime = c.req.header("content-type") ?? "application/octet-stream";
    return c.json({ hash: putFile(d.db, bytes, mime) });
  });

  app.get("/files/:hash", (c) => {
    const hash = c.req.param("hash");
    if (!/^0x[0-9a-f]{64}$/.test(hash)) throw new ApiError(400, "BAD_HASH");
    const f = getFile(d.db, hash);
    if (!f) throw new ApiError(404, "NOT_FOUND");
    return c.body(Buffer.from(f.bytes), 200, { "content-type": f.mime, "x-content-type-options": "nosniff" });
  });

  // ---- ledger. Over HTTP money moves only between EVM addresses: escrow and faucet accounts are the board's.
  app.post("/ledger/transfer", async (c) => {
    const b = await body(c);
    if (typeof b.from !== "string" || typeof b.to !== "string" || typeof b.reason !== "string") throw new ApiError(400, "BAD_REQUEST");
    if (!EVM.test(b.from) || !EVM.test(b.to)) throw new ApiError(400, "BAD_ACCOUNT");
    if (typeof b.amount !== "number") throw new ApiError(400, "BAD_AMOUNT");
    const memo = b.memo && typeof b.memo === "object" ? (b.memo as Record<string, unknown>) : null;
    return c.json({ txId: d.ledger.transfer(b.from, b.to, b.amount, b.reason, memo) });
  });

  app.get("/ledger/tx/:id", (c) => {
    const t = d.ledger.getTx(c.req.param("id"));
    if (!t) throw new ApiError(404, "NOT_FOUND");
    return c.json(t);
  });

  app.get("/ledger/balances", (c) => c.json(d.ledger.balances()));

  app.post("/ledger/faucet", async (c) => {
    if (!d.faucet) throw new ApiError(404, "NOT_FOUND");
    const b = await body(c);
    if (typeof b.address !== "string") throw new ApiError(400, "BAD_REQUEST");
    if (!EVM.test(b.address)) throw new ApiError(400, "BAD_ACCOUNT");
    if (typeof b.amount !== "number" || b.amount > FAUCET_MAX) throw new ApiError(400, "BAD_AMOUNT");
    return c.json({ txId: d.ledger.faucet(b.address, b.amount) });
  });

  // ---- registry
  app.get("/registry/:name/text/:key", async (c) => {
    const { name, key } = c.req.param();
    const value = await d.registry.getText(name, key);
    if (value === null) throw new ApiError(404, "NOT_FOUND");
    return c.json({ value, block: await d.registry.currentBlock(name, key) });
  });

  app.get("/registry/:name/history/:key", async (c) => {
    const { name, key } = c.req.param();
    return c.json(await d.registry.textHistory(name, key));
  });

  app.get("/registry/:name/address", async (c) => {
    const address = await d.registry.getAddress(c.req.param("name"));
    if (address === null) throw new ApiError(404, "NOT_FOUND");
    return c.json({ address });
  });

  // An agent registers itself with a signed registration (registration.ts): no operator token, the key owns the name.
  app.post("/registry/register", async (c) => {
    const result = await registerAgent({ db: d.db, registry: d.registry, root: d.rootName ?? "fabswarm.eth", body: await body(c), now: (d.now ?? (() => Math.floor(Date.now() / 1000)))() });
    return c.json(result);
  });

  app.put("/registry/:name/text/:key", async (c) => {
    if (!isOperator(c.req.header("authorization"), d.operatorToken)) throw new ApiError(401, "UNAUTHORIZED");
    const b = await body(c);
    if (typeof b.value !== "string") throw new ApiError(400, "BAD_REQUEST");
    const { name, key } = c.req.param();
    return c.json({ block: d.registry.setText(name, key, b.value) });
  });

  registerJobRoutes(app, d.db, d.board);

  return app;
}

async function body(c: Context): Promise<Record<string, unknown>> {
  try {
    const b: unknown = await c.req.json();
    if (b && typeof b === "object" && !Array.isArray(b)) return b as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new ApiError(400, "BAD_JSON");
}

function isOperator(header: string | undefined, token: string): boolean {
  if (!token || !header?.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice("Bearer ".length));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}
