# [Phase 1] Backend API: files, ledger, registry, local job board, events (`services/api`)
Labels: area:backend, phase:1, track:W

---

**Goal:** one service on `:8787` that *is* the market in phase 1. It covers content-addressed files, a local ledger
for money, a local registry with ENS-style records, the local job board with its deadline rules, the event log with
SSE, and signed quote logs.

## Scope (plan tasks)
- [ ] **W4: storage and money.**
  - `node:sqlite` database.
  - `POST/GET /files`: content-addressed, 2,000,000 bytes max, `413` above that.
  - `LocalLedger` and `/ledger/*`: transfer, tx, balances, and a faucet only when `PCBX_DEV_FAUCET=1`.
    `INSUFFICIENT_FUNDS` gives `409`.
  - `LocalRegistry` with versioned history (`block` +1 per change), seeded from `registry.seed.json`.
  - `PUT` on the registry needs the operator token.
  - `/health`.
- [ ] **W5: the job board.**
  - `LocalJobBoard`:
    - commit before `commitDl`;
    - reveal in [`commitDl`, `revealDl`) that must match the commitment;
    - `postScore` by the verifier only, before `scoreDl`;
    - the best score tracked as scores arrive (smallest area; a tie goes to the earlier reveal);
    - `finalize` pays escrow to the winner; `refund` returns it to the client;
    - `markPrinting` / `markDone`.
  - `BoardError` codes map to `409 {code}`.
  - `/jobs/*` routes.
  - `/events` and `/events/stream` (SSE).
  - `POST /logs/quote`: signed with EIP-191, `401 BAD_SIGNATURE` otherwise.

## Provides
The HTTP surface used by the `@fabswarm/core` local adapters. Keep the route and payload shapes stable: phase 2 replaces
only the internals behind the ports.

## Done when
- `pnpm -F @fabswarm/api test` passes, including the equal-area tie (the earlier reveal wins) and the signed-log
  tamper test.
- **Milestone M1:** post → commit → reveal → score → finalize works by hand with `curl`.

## Depends on
#1 core library.

## Later
- Phase 2 swaps `LocalJobBoard` → Hedera JobBoard (contracts issue) and `LocalLedger` → x402 (payments issue).
- Phase 3 swaps `LocalRegistry` → ENS.

## References
- `docs/HLD.md` §6, §6.9, §7, §11.7
- Plan W4, W5
- Diagrams 06, 07, 11
