# Hardening and Hedera readiness (issue #17 and the groundwork for #10, #11, #21)

> **For agentic workers:** use superpowers:subagent-driven-development. Steps use checkbox syntax.

**Goal:** close the review follow-ups that are fixable offline, and make the first live Hedera run on Thursday night mostly
configuration: an external-chain mode for the demo stack, a runbook, and the real-machine safety gaps. Nothing here touches
Hedera, x402, ENS or a mirror node (this build environment cannot reach them).

**Spec:** `docs/issues/17-engineering-hardening-backlog.md`, `docs/issues/10-contracts-jobboard-hedera.md`,
`docs/issues/21-keep-the-demo-alive.md`, `docs/issues/13-real-machine.md`; the parked minors in
`.superpowers/sdd/2026-12-02-chain-mode/progress.md`.

## Global Constraints

- **No git writes** (owner rule): no git add/commit/push/stash/checkout/merge/etc. Changes stay uncommitted. Read-only git is fine.
- **TDD:** failing test first (watch it fail for the right reason), implement, then mutation-check the important rules.
  Source files must load under plain Node type-stripping (no enums/parameter properties/namespaces; `.ts` import
  extensions).
- **Environment:** pnpm installs INSIDE the sandbox with
  `export npm_config_store_dir=$TMPDIR/pnpm-store npm_config_cache_dir=$TMPDIR/pnpm-cache npm_config_state_dir=$TMPDIR/pnpm-state XDG_CACHE_HOME=$TMPDIR/xdg-cache XDG_STATE_HOME=$TMPDIR/xdg-state XDG_DATA_HOME=$TMPDIR/xdg-data`.
  Use `$TMPDIR`, never `/tmp`. Never `rm` with a variable plus a glob. Servers started in one Bash command are unreachable
  from the next: start, use and stop in ONE command (anvil too). Docker commands need `dangerouslyDisableSandbox: true`.
  Foundry and `solc` are installed (`FOUNDRY_SOLC=$(command -v solc)`). Stop every process you start with an ANCHORED
  `pgrep -f '^bash scripts/demo.sh'` pattern, never one that matches your own shell.
- **No network** beyond npm; no `@x402/*`, `@hiero-ledger/*` or ENS libraries.
- **Secrets** never in logs, HTML, responses or command output.
- **Do not weaken or delete existing tests.** Suites that must stay green: core 122, api 132, verifier 30, manufacturer 76,
  agent-kit 208, designers 79, adapter-evm 121, scripts 30, machine 343, web 446 (a website merge is in flight in `web/`:
  do NOT touch `web/`), e2e 4 (no Docker), forge 33.
- **Concurrency:** several tasks run in parallel in DIFFERENT packages; touch only your task's files, re-read a file just
  before editing it, and list every file you changed.

## Decisions

- The external-chain mode takes the chain from the environment (`PCBX_CHAIN_RPC_URL`, `PCBX_JOBBOARD_ADDRESS`,
  `PCBX_CHAIN_START_BLOCK`, `PCBX_CHAIN_UNITS`) and per-actor keys, deploys nothing, spawns no anvil; it is tested against an
  anvil the TEST starts itself, standing in for a remote chain.
- Payment labelling by payee: a transfer with a well-formed memo is labelled a ②/③ payment only when its recipient is a
  registered payee (the registry's `eth.fabswarm.hedera-account` of a listed manufacturer or the verifier).

### Task 1: External-chain mode for the demo stack and the Hedera runbook (`scripts/`, `docs/`)

**Files:** modify `scripts/demo.sh` (chain branch), `scripts/src/chain-setup.ts` (or a sibling), `Makefile` (a target
`demo-external` or a flag on `demo-chain`), README section; create `docs/HEDERA-RUNBOOK.md`; tests under `scripts/test/`.

`make demo-chain` today spawns an anvil, deploys the contract and funds actors from anvil's dev accounts. Add a mode for an
EXISTING chain (Hedera testnet on the day): `PCBX_CHAIN_EXTERNAL=1 make demo-chain` (or `make demo-external`) reads
`PCBX_CHAIN_RPC_URL`, `PCBX_JOBBOARD_ADDRESS`, `PCBX_CHAIN_START_BLOCK` (required unless 31337), `PCBX_CHAIN_UNITS` (one of
native|hedera; `scaled` refused outside anvil by the existing shared rule) and the actors' keys from the env file, and:
spawns NO anvil, deploys NOTHING, funds NOBODY (it checks each actor's balance through the chain RPC and prints a clear
table of who still needs funding and the address to fund, then exits non-zero if a required actor is empty, without ever
printing a private key), verifies the contract has code and that its `verifier()` equals the verifier actor's address
(refuse with a precise message otherwise), then starts the API in chain mode, seeds the registry without a faucet, and
starts the services as `make demo-chain` does. The key rules stay: each process gets only its own key. `docs/HEDERA-RUNBOOK.md`
is the step-by-step for the day: create ECDSA accounts in the Hedera portal (ED25519 cannot deploy), faucet funding, the
exact deploy command from `contracts/README.md`, the env variables to set (Hashio URL `https://testnet.hashio.io/api`,
chain id 296, `PCBX_CHAIN_UNITS=hedera`, the deployment block), how to run the external mode, how to read the first
failures (units, rate limits, mirror-node lag, nonce), and the rollback to the local demo. Mark everything that has never
been run against a live network as such.
Tests: the readiness checks (no code at the address, wrong verifier, empty actor, malformed units) as pure functions with a
spawned anvil standing in for the remote chain; the script's argument/env validation. Acceptance: a REAL run of the
external mode against an anvil started by you in the SAME command, where you deploy the contract yourself with the existing
deploy script and fund actors with `cast`, then the autopilot completes the cycle (sim refused, mill paid, Done).

### Task 2: Real-machine safety: job-aware prints, a journal of boards already cut, print status (`agents/manufacturer`)

**Files:** modify `agents/manufacturer/src/app.ts` (the `Machine` interface and print flow), `src/main.ts` as needed; tests.

From the review of the machine work: `Machine.print(fab)` gets no job id, and after a restart nothing can tell whether a board
was already cut. Change the interface to `print(fab, ctx: { jobId: number; signal?: AbortSignal; onProgress?: (p) => void })`
(update `agents/manufacturer`'s own simulated machine and the `GrblMachine` adapter in `packages/machine` ONLY IF its
signature must change: you may NOT edit `packages/machine`; if it needs a change, keep the old one-argument call working
and report it). Add a small JOURNAL file (path from config, default in the manufacturer's data dir) that records, per job,
`started`, `milled` (written the moment the machine reports the cut finished, before the photo) and `done`, written atomically
and fsynced, so a restart can tell a never-started board from a milled-but-unphotographed board. `resume()` for a real machine
must: never re-mill a job journaled `milled` or `done` (it only takes the photo / marks done), and keep refusing to restart a
job journaled `started` but not `milled` automatically (operator decision, loud log). Add `GET /print/:jobId/status` returning
`{ jobId, state: "queued|printing|milled|done|failed", progress?: {...} }` (no payment needed, no secrets) fed by the
journal and the progress hook, and wire progress from the machine. Tests: journal atomicity and crash points (before, between
and after each write), resume decisions for every journal state, the status endpoint, the interface compatibility, and that
the simulated flow is unchanged (the 76 existing tests pass).

### Task 3: API and adapter cleanups, payee-based payment labelling (`services/api`, `packages/adapter-evm`)

**Files:** `services/api/src/chain/*`, `services/api/test/*`, `packages/adapter-evm/src/*`, `packages/adapter-evm/package.json`.

- [ ] `GET /jobs` in chain mode rescans the whole log on every request: add a short TTL cache (default 2 s, configurable,
      invalidated when the indexer ingests a new batch), tested with a counting RPC.
- [ ] Add `logsInRange(fromBlock, toBlock)` to adapter-evm's `JsonRpcEventSource` (it must return transaction index and the
      deferred-payout/withdrawal events the indexer needs) and use it in the API indexer instead of its own `eth_getLogs`.
      Keep behaviour identical (the 35+ chain tests pass unchanged).
- [ ] Break the pnpm dependency cycle `adapter-evm` (devDependency `@fabswarm/api` for `conformance.local.test.ts`) <-> `api`:
      move the local conformance run into `services/api/test` (it already depends on adapter-evm) sharing the
      `boardConformance` helper through an exported test entry, and drop the devDependency; `pnpm install` must show no
      cycle warning.
- [ ] Derived `402-payment` events: label a transfer with a well-formed memo as a ②/③ payment only when its recipient is a
      registered payee (registry `eth.fabswarm.hedera-account` of a listed manufacturer or the verifier); other memo transfers
      are ignored (and counted in a metric visible on `/health` as `ignoredMemoTransfers`). Tests: spoofed memo to a stranger
      is not labelled; to the real payee it is; payee changes in the registry are honoured.
- [ ] `/health` tests for `head: null` (node down) and the confirmations offset in the lag arithmetic; a `main.ts`-level test
      that a missing start block on a non-dev chain exits non-zero with the clear message.
- [ ] Tidy: one list of local dev chain ids shared by units.ts and mode.ts.

### Task 4: Verifier: keep the run counts across restarts (`services/verifier`)

**Files:** `services/verifier/src/*`, tests.

`runsStarted` (the 3-runs-per-fee cap) lives in memory, so a restart resets it and a crash-looping layout can buy unlimited
runs again. Persist the counters in a small JSON file (path from config `stateFile`, optional; default: none, in-memory as
today), atomic write plus fsync, loaded at start, with a corrupt file refusing to start with a clear message (never silently
reset). Key by `(jobId, designer)`; prune entries for jobs whose score window is long past. Wire `PCBX_VERIFIER_STATE_FILE` in
`main.ts`. Also persist consumed payment references the same way (`claims`): today `MemoryClaims` forgets them on restart,
so a consumed fee reference could be replayed against a fresh request after a restart; add a file-backed `PaymentClaims`
implementation in `services/verifier` (do not edit packages/core) used when the state file is configured, with the same
claim/release/complete semantics and tests for restart behaviour (pending claims after a crash are released, completed ones
replay the stored response only for the same quote hash). Existing 30 tests unchanged and passing.
