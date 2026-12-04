# x402 and ENS adapters, written offline (issues #11 and #12)

> **For agentic workers:** use superpowers:subagent-driven-development.

**Goal:** write the two adapters that the live Hedera / ENS work needs, as separate packages that are OFF by default, so that
when network access and funded keys exist the remaining work is configuration and fixing what the live network reveals.
They are written against the REAL packages' type definitions (installed from npm, which is reachable) and tested against
local stand-ins. **They have never run against Hedera, an x402 facilitator, Sepolia or the ENS contracts, and every README
and test name must say so.** Nothing is wired into the service mains in this plan.

**Spec:** `docs/issues/11-payments-x402-hedera.md`, `docs/issues/12-ens-registry.md`, `docs/research.md` ("Hedera (testnet)
and x402", "ENS (Sepolia runs ENSv2)"), `docs/HLD.md` sections 6.6, 7, 8, 11.6, `CLAUDE.md` (repo rules).

## Global Constraints

- **No git writes** (owner rule and `CLAUDE.md`): no git add/commit/push/stash/checkout/merge/etc. Read-only git is fine.
- **Honesty:** nothing is described as working on a live network. Mark everything unverified live as such (README, test
  names, code comments where it matters). No hard-coded values in a demo path.
- **TDD** where logic is testable: failing test first, then implement, then mutation-check the important rules. Source
  files must load under plain Node type-stripping (no enums, parameter properties, namespaces; `.ts` import extensions);
  add a node-loads test using `pathToFileURL(...).href`. Tests must also pass on Windows (`CLAUDE.md`): no `'/'`
  assumptions in path assertions, POSIX mode checks skipped on win32.
- **Environment:** pnpm installs INSIDE the sandbox with
  `export npm_config_store_dir=$TMPDIR/pnpm-store npm_config_cache_dir=$TMPDIR/pnpm-cache npm_config_state_dir=$TMPDIR/pnpm-state XDG_CACHE_HOME=$TMPDIR/xdg-cache XDG_STATE_HOME=$TMPDIR/xdg-state XDG_DATA_HOME=$TMPDIR/xdg-data`.
  Use `$TMPDIR`, never `/tmp`. Never `rm` with a variable plus a glob. Servers started in one Bash command are
  unreachable from the next: start, use and stop in ONE command (anvil too). Foundry and `solc` are installed
  (`FOUNDRY_SOLC=$(command -v solc)`). The network is limited to npm: hashio.io, x402.org, the mirror node and Sepolia are
  NOT reachable and must not be tried.
- **Two tasks run in parallel and both add a workspace package:** never hand-edit `pnpm-lock.yaml`; if it changes under
  you, re-run `pnpm install`. Touch only your own new package directory (plus `pnpm-workspace.yaml` only if the package
  glob does not already cover it; `packages/*` does).
- **Secrets** never in logs, files or output. Keys come from env only.
- **Do not weaken or delete existing tests.** Do not edit other packages; if something outside your package must change
  (a port, an export), report it instead.
- Pin versions exactly as `docs/research.md` says (all `@x402/*` at 2.32.0; ensjs 5.4.0; viem as the repo already uses).

## Decisions

- Each adapter is a NEW package (`packages/adapter-x402`, `packages/adapter-ens`), because `CLAUDE.md` says only adapter
  files import chain libraries.
- Where a live fact is unknown, the code takes it as configuration and the README lists it under "Unverified live".

### Task 1: x402 adapter (`packages/adapter-x402`)

**Files:** create `packages/adapter-x402/{package.json,tsconfig.json,vitest.config.ts,README.md,src/*,test/*}`.

Goal: the seller and buyer halves of x402 v2 on Hedera, built so the rest of the project can switch to it with a small,
documented wiring change.
1. **Install and read the real packages first** (`@x402/core`, `@x402/hono`, `@x402/fetch`, `@x402/hedera`, all 2.32.0; import
   `PrivateKey`/`AccountId` from `@x402/hedera`, never a separate `@hiero-ledger/sdk`). Read their `.d.ts` and sources in
   `node_modules` to learn the REAL API (exports, option names, hooks); `docs/research.md` is from memory of the docs and
   may be wrong in details: when they disagree, the installed package wins, and you record each difference in the README.
2. **Seller side (`src/seller.ts`):** a Hono middleware factory `requireX402Payment({ getRequirements, facilitator, network,
   assetId })` with the SAME shape and behaviour as `requirePayment` in `packages/core/src/server/index.ts` (read it:
   `getRequirements` preconditions BEFORE money is asked for; 402 with the `PAYMENT-REQUIRED` header; `PAYMENT-SIGNATURE`
   on the retry; the handler runs; on 2xx the payment is SETTLED and `PAYMENT-RESPONSE` set; on a handler failure
   (>=400) NOTHING is settled and the payment stays usable; a consumed payload is never replayed for different
   requirements). Verification and settlement go through the facilitator client (`HTTPFacilitatorClient`) AFTER the
   handler succeeds, which closes the pay-first problem of the local ledger. `extra` must be DETERMINISTIC between the 402
   and the paid retry (no timestamps/nonces), and the adapter must fill `extra.feePayer` from the facilitator's
   `/supported` for `hedera:testnet`. Prices are `{ amount: "<tinybars>", asset: "0.0.0" }`, never a `"$"` string.
3. **Buyer side (`src/buyer.ts`):** a `PaymentsPort`-compatible `X402Payments` (read `packages/core/src/ports.ts` and
   `packages/core/src/payments.ts`) that, given the seller's requirements and the payer, builds the signed payment payload
   with `ExactHederaScheme` + `createClientHederaSigner`, WITHOUT submitting any transaction (settlement is the seller's
   facilitator's job). Spend controls: allow ONLY `{ network: "hedera:testnet", asset: "0.0.0", maxAmountPerPayment }`
   (HBAR is blocked by default); `payTo` must come from the caller-supplied expected payee; a hook point for the kit's
   budget/verification (`onBeforePaymentCreation`). Document precisely what `paymentRef` is under x402 (the encoded payload
   that goes in `PAYMENT-SIGNATURE`) and what the kit's `paid.ts` would need to send it as the header value instead of
   `{ paymentRef }` (read `packages/agent-kit/src/paid.ts`; do NOT edit it: describe the change in the README).
4. **Tests against a LOCAL MOCK FACILITATOR** (a small Hono app in `test/` implementing `/supported`, `/verify`, `/settle` in the
   wire format the real `@x402/core` types define; mark it MOCK everywhere): the full 402 -> sign -> paid retry -> settle
   flow; no settlement when the handler fails; a payload for other requirements is refused; non-deterministic `extra` is
   detected (the "No matching payment requirements" failure); HBAR spend control blocks other assets/networks and
   over-cap amounts; the payload is built offline (find out whether `ExactHederaScheme` can sign with an explicit
   feePayer and node list without a network: if it cannot, say so and test the parts that can run). Mutation-check the
   "settle only after success" rule and the spend controls.
5. **README** with: what exists, what is MOCK-tested, **Unverified live** (facilitator behaviour, real signatures, fee payer
   alias policy, rate limits), the exact wiring plan for the services and the kit (`PCBX_PAYMENTS=x402`, which files
   change), and the funded-account steps (ECDSA `0.0.x` accounts; fee payer different from `payTo`).
Acceptance: `pnpm -F @fabswarm/adapter-x402 test` and `typecheck` pass; the package is not imported by any other package yet.

### Task 2: ENS registry adapter (`packages/adapter-ens`)

**Files:** create `packages/adapter-ens/{package.json,tsconfig.json,vitest.config.ts,README.md,src/*,test/*,scripts/ens-setup.ts,contracts/*}`.

Goal: `EnsRegistry implements RegistryPort` (read `packages/core/src/ports.ts`; `getText`, `getAddress`, `textHistory`,
`currentBlock`; keys and names as in `docs/HLD.md` section 8 and `services/api/registry.seed.json`), reading live records and
history from ENS v2 on Sepolia, plus the setup script.
1. **Install and read the real packages first** (`viem` at the repo's version, `@ensdomains/ensjs` 5.4.0): learn the real
   API from the installed `.d.ts`; `docs/research.md` may be wrong in details: the installed package wins, record
   differences in the README.
2. **`EnsRegistry` (`src/registry.ts`):** `getText`/`getAddress` through viem (`normalize()` every name; `getEnsText`,
   `getEnsAddress` with coin type `0x80000000 | 296` = 2147483944 for the Hedera address; viem's `sepolia` chain carries the
   Universal Resolver, never hard-code it); a `direct resolver` mode taking an explicit resolver address (reads
   `text(bytes32,string)` / `addr(bytes32,uint256)` directly) for deterministic tests and a fallback. `textHistory(name,
   key)` and `currentBlock(name, key)` from the resolver's `TextUpdated(uint256 indexed recordId, string indexed keyHash,
   string key, string value)` logs, with `Linked(recordId, node, name)` mapping name -> recordId (see research.md
   "Audit trail"); `block` = the Sepolia block number; `currentBlock` = the block of the latest change to THAT record (a
   quote's `rateCardBlock` must equal it). History pagination for large ranges, ordering, and no hard-coded values.
3. **A MOCK resolver for tests** (`contracts/MockEnsResolver.sol`, clearly named and commented MOCK, built with
   `FOUNDRY_SOLC=$(command -v solc)`): mimics ONLY what the adapter reads and the event shapes above (`setText(bytes name,
   string key, string value)` emitting `Linked` on first use and `TextUpdated`, `text`, `addr`, `setAddress`). Tests spawn
   an anvil (in the test process), deploy it, write records and history through it, and run the REAL `EnsRegistry` in direct
   resolver mode against it: values, history order, `currentBlock` after several updates, two names/keys independent,
   unknown record returns null, a record updated twice in one block, `rateCardBlock` semantics with
   `packages/core` `verifyQuote` (a quote built for the old block is CARD_STALE after an update). Mutation-check the
   history/currentBlock rules. State plainly that the real ENSv2 resolver's exact ABI/event semantics are UNVERIFIED LIVE.
4. **`scripts/ens-setup.ts`:** the live setup per research.md (deploy the Permissioned Resolver through the
   VerifiableFactory, register `<name>.eth` with commit -> wait 60 s -> approve MockUSDC -> register with
   `resolverAddress`, one multicall of setText/setAddress for every name in the seed), typechecked against the REAL
   ensjs/viem types, key from env only, refusing to run without an explicit `--yes-send-transactions` flag and the Sepolia
   chain id, with a `--dry-run` that prints what it would do (names, records, no key). It is NEVER run in this plan.
5. **README:** what exists, what is MOCK-tested, **Unverified live**, the exact steps and env for the live setup, how the
   website's `/m/[name]` would read it, and what needs the project name (issue #15).
Acceptance: `pnpm -F @fabswarm/adapter-ens test` and `typecheck` pass; the package is not imported by any other package yet.
