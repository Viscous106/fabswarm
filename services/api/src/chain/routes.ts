// Chain mode's HTTP differences, registered BEFORE the phase-1 routes so they answer first:
//   - every job-board and ledger WRITE is 409 { code: "CHAIN_MODE" }, before its body is even read: on the chain
//     each actor sends its own transaction, and the local ledger is not the money;
//   - GET /health says which chain and contract, how far the indexer got and the chain's head.
import type { Hono } from "hono";
import type { ChainMode } from "./mode.ts";

export const CHAIN_MODE_WRITES = [
  "/jobs",
  "/jobs/:id/commit",
  "/jobs/:id/reveal",
  "/jobs/:id/score",
  "/jobs/:id/finalize",
  "/jobs/:id/refund",
  "/jobs/:id/printing",
  "/jobs/:id/done",
  "/ledger/transfer",
  "/ledger/faucet",
] as const;

export function registerChainRoutes(app: Hono, chain: Pick<ChainMode, "health">): void {
  for (const path of CHAIN_MODE_WRITES) app.post(path, (c) => c.json({ code: "CHAIN_MODE" }, 409));
  app.get("/health", async (c) => {
    const h = await chain.health();
    return c.json(h.body, h.status);
  });
}
