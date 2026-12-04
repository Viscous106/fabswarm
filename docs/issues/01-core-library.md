# [Phase 1] Core library (`packages/core`)
Labels: area:core, phase:1, track:W

---

**Goal:** the shared TypeScript library that every service, agent and the website use. It fixes the final data
shapes now, so Hedera (phase 2) and ENS (phase 3) are adapter swaps later.

## Scope (plan tasks)
- [ ] **W1:** pnpm monorepo scaffold; `canonicalize`, `canonicalBytes`, `hashJson`, `hashBytes` (keccak256);
      `test-vectors.json`, which the Python pipeline also reads.
- [ ] **W2:** zod schemas `Draft`, `Rules`, `Report`, `RateCard`; `LIBRARY_FOOTPRINTS`; `mergeRules`; `price`;
      `commitment` (ABI-encoded, so it matches Solidity later).
- [ ] **W3:** `verifyQuote` (reason codes `LAYOUT_HASH`, `REPORT_HASH`, `CARD_HASH`, `CARD_STALE`, `AMOUNT`,
      `PAY_TO`, `RULES`); ports `JobBoardPort`, `PaymentsPort`, `PaymentVerifierPort`, `RegistryPort`; the 402 header
      codec (`PAYMENT-REQUIRED`, `PAYMENT-SIGNATURE`, `PAYMENT-RESPONSE`).
- [ ] **W6:** local adapters `HttpJobBoard`, `HttpRegistry`, `LedgerPayments`, `LedgerVerifier`; the
      `@fabswarm/pipeline-client` `runPipeline()`.
- [ ] **W7 (the shared part):** the `requirePayment` Hono middleware (`pay402Server.ts`), used by the verifier and the
      manufacturers.

## Provides
Every exact signature is in the plan's Interfaces blocks for W1–W3 and W6. **Other parts depend only on these
ports and functions.**

## Done when
- `pnpm -F @fabswarm/core test` passes.
- **Demo numbers hold:**
  - mill price `67640000`;
  - sim honest price `38820000`;
  - the sim's ×1.4 quote `54348000` is refused with `AMOUNT`.
- The `commitment()` vector matches an inline viem computation.
- No chain library (`@x402/*`, `@hiero-ledger/sdk`, ENS clients) is imported. viem is used only for `keccak256`,
  `encodeAbiParameters` and `privateKeyToAccount`.

## Depends on
Nothing. **This is first, and it blocks everything else.**

## References
- `docs/HLD.md` §1.1, §9
- Plan `docs/superpowers/plans/2026-12-01-phase1-basic-app.md`: W1–W3, W6, W7
- Diagram 11
