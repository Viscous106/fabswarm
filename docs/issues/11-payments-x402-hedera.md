# [Phase 2] Payments: x402 on Hedera replaces the local ledger
Labels: area:payments, phase:2, track:W

---

**Goal:** payments ② (client → manufacturer) and ③ (designer → verifier) settle as real x402 payments on Hedera
testnet. `X402Payments` / `X402Verifier` implement `PaymentsPort` / `PaymentVerifierPort`. The 402 header names
already match x402 v2.

## Scope
- [ ] **Packages:** pin **every** `@x402/*` package to 2.32.0. Import `PrivateKey` and `AccountId` from
      `@x402/hedera`, not a separate `@hiero-ledger/sdk` (that breaks at runtime).
- [ ] **Seller side** (verifier and manufacturers):
  - `@x402/hono` `paymentMiddleware` with `x402ResourceServer` and `HTTPFacilitatorClient`;
  - facilitator `https://x402.org/facilitator` (testnet, no key), with Blocky402 testnet as the backup;
  - network `hedera:testnet`;
  - price `{ amount: "<tinybars>", asset: "0.0.0" }` (HBAR);
  - `DynamicPrice` / `DynamicPayTo`.
- [ ] **`extra` stays deterministic** between the 402 and the paid retry (no timestamps or nonces). Otherwise:
      "No matching payment requirements".
- [ ] **Buyer side (agent kit):**
  - `wrapFetchWithPayment`, `ExactHederaScheme`, `createClientHederaSigner`;
  - `setSpendControls` with `allowedAssets: [{ network: "hedera:testnet", asset: "0.0.0", maxAmountPerPayment }]`.
    **HBAR is blocked by default;**
  - `registerPolicy`: `payTo` must come from the registry;
  - `onBeforePaymentCreation`: verified quote, not already paid, within budget.
- [ ] **Accounts:**
  - real `0.0.x` ECDSA accounts for every role, and the fee payer must differ from `payTo`;
  - `kit init`: (a) import a portal account, or (b) generate → faucet → hollow → look up `0.0.x` → complete with a
    self-paid transaction;
  - `doctor` checks the account is complete and the facilitator's `/supported` lists `hedera:testnet`.
- [ ] **Bounty ① and payout ④** go through the JobBoard contract (the contracts issue), not x402.

## Done when
- A verifier fee ③ and a print payment ② settle on Hedera testnet, with HashScan links on `/flow`.
- The e2e test passes with `PAYMENTS=x402`.
- The sim is still refused before any transaction is built.

## Depends on
Phase 1 done (#9). It can run in parallel with #10.

## References
- `docs/research.md` "Hedera (testnet) and x402"
- `docs/HLD.md` §6.6, §7, §11.6
- Diagrams 04, 10
