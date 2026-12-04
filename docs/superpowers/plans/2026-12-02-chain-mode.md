# Chain mode: the whole market, website included, on an EVM chain (local anvil)

> **For agentic workers:** use superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** `make demo-chain` starts a local anvil, deploys `JobBoard.sol`, and runs the complete market (API, verifier,
two manufacturers, three designers, website and control panel) with the **job board and payments on the chain**: the
website's timeline, money flow and control panel all work and show chain transaction references. Files and the name
registry stay on the local API (phase 3 replaces the registry with ENS). Hedera testnet is the same code with another RPC
URL and units; **nothing here touches Hedera, x402, ENS or a mirror node** (this build environment cannot reach them).

**Spec:** `docs/issues/10-contracts-jobboard-hedera.md`, `docs/HLD.md` §6 and §11, the previous chain e2e
(`tests/e2e/test/chain-cycle.test.ts`, `chainMarket.ts`) and its report of swap gaps (ledger of the previous plan,
`.superpowers/sdd/2026-12-01-phase1-basic-app/progress.md`, lines starting "Swap gaps").

## Global Constraints

- **No git writes.** Nobody runs git add/commit/push/stash/etc. (the owner's rule overrides the SDD "commit" step). Changes
  stay uncommitted; the controller prints commit commands for the owner.
- **TDD:** failing test first (watch it fail for the right reason), implement, then mutation-check the important rules
  (break the rule, a test must fail, restore). Source files must load under plain Node type-stripping (no enums, parameter
  properties or namespaces; `.ts` import extensions) with a `node-loads` test where a package has none.
- **Environment:** pnpm installs INSIDE the sandbox with
  `export npm_config_store_dir=$TMPDIR/pnpm-store npm_config_cache_dir=$TMPDIR/pnpm-cache npm_config_state_dir=$TMPDIR/pnpm-state XDG_CACHE_HOME=$TMPDIR/xdg-cache XDG_STATE_HOME=$TMPDIR/xdg-state XDG_DATA_HOME=$TMPDIR/xdg-data`.
  Use `$TMPDIR`, never `/tmp`. Never `rm` with a variable plus a glob. Servers started in one Bash command are unreachable
  from the next: start, use and stop in ONE command (anvil too: tests spawn their own). Docker and Chrome commands need
  `dangerouslyDisableSandbox: true`. Foundry (`forge`, `anvil`, `cast`) and `solc` are installed; build contracts with
  `FOUNDRY_SOLC=$(command -v solc)`. Stop every process you start, using an ANCHORED `pgrep -f '^bash scripts/demo...'`
  pattern, never one that matches your own shell.
- **No network** beyond npm. No `@x402/*`, `@hiero-ledger/*` or ENS libraries.
- **Secrets:** private keys come from env or the keys file and are never written to logs, HTML, responses or build output.
- **Security model:** phase-1 services have no authentication and bind 127.0.0.1; keep that. Chain-mode API write routes for
  the board and ledger must be refused, not silently ignored.
- **Do not weaken or delete existing tests.** The suites that must keep passing: core 122, api 88, verifier 24,
  manufacturer 70, agent-kit 181, designers 74, adapter-evm 90, scripts 22, web 401, machine 343, e2e (no Docker) 4,
  forge 33. Run the suites of every package you touch.
- Keep each package's `typecheck` clean.

## Decisions (rulings made by the controller; the spec does not settle them)

- **One event stream.** In chain mode the API runs an **indexer** that ingests chain events (and derived `Payment` events)
  into the API's own SQLite event log, next to the signed `QuoteLog` events, assigning the API's own sequential `seq`.
  So the website, SSE and every reader keep working unchanged and `seq` is one number space. Ingestion is idempotent
  (cursor by block, tx index and log index) and survives restarts.
- **Reads from the chain, writes by the actors.** In chain mode the API serves `GET /jobs` and `GET /jobs/:id` from the
  chain (`EvmJobBoard` reads) and refuses every job-board and ledger WRITE route with `409 CHAIN_MODE`; each agent signs its
  own transactions with its own key.
- **Clock:** chain mode uses the wall clock for `now()` in agents (anvil and Hedera block times track real time); the
  contract's own `block.timestamp` is authoritative, and the verifier's safety margin covers the gap.
- **Payments** stay native EVM transfers with the quote memo as calldata (`ChainPayments`), clearly NOT x402.

### Task 1: Chain ports from the environment (`packages/adapter-evm`)

**Files:** create `packages/adapter-evm/src/fromEnv.ts` (+ export from `index.ts`), tests, README section.

Provide `chainPortsFromEnv(env, { key })` returning `{ board, payments, paymentVerifier, network, asset, units, address }`
for one actor, where `env` has `PCBX_CHAIN_RPC_URL`, `PCBX_JOBBOARD_ADDRESS`, optional `PCBX_CHAIN_ID` (default: read from
the node) and `PCBX_CHAIN_UNITS` (`native` or `hedera`; default from the chain id as `unitsFor` does), and `key` is the actor's
0x private key. `board` is `EvmJobBoard` and `payments` / `paymentVerifier` are `ChainPayments` / `ChainPaymentVerifier`, all
sharing one client set and the per-signer send queue. `network` is `chain:<chainId>` (the x402-style id the quotes will
carry) and `asset` is `"HBAR"` for hedera units, `"ETH"` for native. Refuse loudly (typed error naming the variable) when a
required variable is missing, the key is malformed, or the contract has no code at that address.
Tests against a spawned anvil (reuse `packages/adapter-evm/src/testing.ts` helpers): a full board call and a payment through
the returned ports, each error case, and that the key never appears in any error message.

### Task 2: Kit: configurable network and asset, chain-aware links (`packages/agent-kit`)

**Files:** modify `packages/agent-kit/src/{ctx,client,paid,designer}.ts` as needed, tests, AGENTS.md.

The kit hardcodes `NETWORK = "local"` and `ASSET = "HBAR"` (`client.ts`) and builds `printStatusLink`/`photoLink` and the
`doctor` funds check from the local API. Make network and asset properties of `KitCtx` (`ctx.network`, `ctx.asset`,
defaults `local`/`HBAR`, so every existing test passes unchanged), used everywhere the constants were: quote checks
(`verifyQuote` `expectedNetwork`/`expectedAsset`), the verifier-fee check and the 402 requirement checks. Make the status
links optional and chain-aware: an optional `ctx.links?: { job(jobId): string; file(hash): string; tx(ref): string }`; with no
`links` the result fields are omitted or point to the local API as before. Make `doctor`'s funds check use
`ctx.ports.payments`-independent logic: when the ledger endpoint is absent, report "funds: not checked (chain mode)" instead
of failing. `createCtx` gains optional `ports` and `network`/`asset`/`links` overrides so a chain context can be built from
`chainPortsFromEnv` (do not import adapter-evm into the kit: accept the ports). Add the gas caveat to AGENTS.md and
`budget_status`: the budget counts value only, not gas. Tests: a quote whose network is `chain:31337` verifies when
`ctx.network` matches and is refused when it does not (ASSET reason); links present/absent.

### Task 3: API chain mode: indexer and read-through (`services/api`)

**Files:** create `services/api/src/chain/*` (indexer, payment derivation, chain board view), modify `app.ts`, `main.ts`
(env `PCBX_CHAIN_RPC_URL`, `PCBX_JOBBOARD_ADDRESS`, `PCBX_CHAIN_START_BLOCK`), tests, README. Depends on nothing else but
`@fabswarm/adapter-evm` (add as a dependency).

When both chain env vars are set the API runs in chain mode:
1. **Indexer:** poll the chain (interval configurable, default 1 s) for `JobBoard` logs via `JsonRpcEventSource` and ingest
   them into the SQLite event log as the same event shapes the local board emits (`JobPosted`, `Committed`, `Revealed`,
   `Scored`, `Finalized`, `Refunded`, `PrintStarted`, `PrintDone`), each carrying `txRef` (the tx hash) in `data`, idempotently
   (a unique key on block/tx/log index) and with a persisted cursor; restart-safe; tolerant of RPC errors (log, back off, keep
   going).
2. **Derived `Payment` events** (the website's money flow is built from these; read `web/lib/events.ts`, `flow.ts`,
   `timeline.ts` for the exact fields they use): `bounty` (JobPosted: client to the contract), `award` (Finalized: contract to
   winner), `refund`, and `402-payment` for native transfers whose calldata is the quote memo (`paymentMemo` in adapter-evm):
   scan block transactions for the memo, emit from/to/amount (converted to integer tinybars)/reason/`jobId`/`txRef`. Order
   events by block, transaction index, log index, then assign `seq`. A deferred payout (`PayoutDeferred`, `Withdrawn`) is
   surfaced as a `Payment` too.
3. **Read-through:** `GET /jobs`, `GET /jobs/:id` read the chain (`EvmJobBoard`); `GET /events` and `/events/stream` serve the
   ingested table unchanged. `GET /health` reports `{ ok, mode: "chain", chainId, contract, indexedBlock, head }`.
4. **Writes refused:** every job-board and ledger WRITE route (`POST /jobs`, commit/reveal/score/finalize/refund,
   printing/done, `POST /ledger/transfer`, faucet) answers `409 { code: "CHAIN_MODE" }`. Files, the registry and signed
   quote logs keep working; `POST /logs/quote` must verify the job on the CHAIN board (it currently checks the local board and
   404s for chain jobs).
5. Phase-1 mode (no chain env) behaves exactly as before; every existing api test passes unchanged.
Tests with a spawned anvil and the real contract: ingestion of a full job lifecycle gives the expected ordered events with
Payment derivations; idempotent re-ingestion; restart resumes from the cursor; the write routes answer CHAIN_MODE; the quote
log works for a chain job; a reorg-free but late-arriving log still lands in order. Mutation-check idempotency, the
memo-to-payment derivation and the CHAIN_MODE guard.

### Task 4: Wire the services to chain mode and ship `make demo-chain`

**Files:** modify `services/verifier/src/main.ts`, `agents/manufacturer/src/main.ts`, `agents/designers/src/main.ts`,
`packages/agent-kit/src/main.ts`, `web/lib/control/kit.ts` (and wherever the control panel builds its context),
`scripts/src/autopilot.ts`; create `scripts/chain-demo.sh` (or extend `demo.sh` with `PCBX_CHAIN=1`), `scripts/src/chain-seed.ts`
(if needed), `Makefile` target `demo-chain`, README section. Depends on Tasks 1 to 3.

When `PCBX_CHAIN_RPC_URL` and `PCBX_JOBBOARD_ADDRESS` are in an agent's environment, its `main.ts` builds its board, payments
and payment verifier from `chainPortsFromEnv` (with its own `PCBX_AGENT_KEY`) instead of the HTTP adapters, and passes
`network`/`asset` to the kit; the verifier's and manufacturers' payment verification uses `ChainPaymentVerifier`. Files and
the registry still use the API. `make demo-chain` starts anvil on a free port (kept alive until Ctrl-C, mining on demand with
a 1 s block time so timestamps track the wall clock), builds and deploys the contract with the verifier actor's address,
funds the actors from anvil's dev accounts (the API's faucet does not exist in chain mode), starts the API in chain mode,
seeds the registry (`scripts/src/seed.ts` without the faucet step in chain mode), then the verifier, mill, sim, three
designers and the website with the control panel and `PCBX_EXPLORER_TX_URL` unset (local chain: no explorer). Cleanup stops
everything, anvil included. Update `/stack` and `/control` text to say which mode is active (read `/health`). The
autopilot and control panel must work unchanged in chain mode (the control panel's context comes from the same ports).
Acceptance: a REAL run (Docker + the pipeline image): `make demo-chain` plus the autopilot completes the cycle (refused
sim, paid mill, Done); the website's `/jobs/1` timeline and `/flow` show the chain transaction hashes and all four payments;
screenshots at 1280 px of `/control`, `/jobs/1` and `/flow` that you look at. Existing phase-1 `make demo` still works.
