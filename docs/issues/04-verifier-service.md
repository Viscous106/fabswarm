# [Phase 1] Verifier service: paid `/verify` (`services/verifier`)
Labels: area:backend, phase:1, track:W

---

**Goal:** the official judge. Designers pay a small fee (③) through the 402 flow. The verifier runs the pipeline's
`verify` on the revealed layout, stores the signed report and posts the score to the job board.

## Scope (plan task W7)
- [ ] **`POST /verify {jobId, designer}` behind `requirePayment`:**
  - price from the registry key `eth.fabswarm.verifier.price` (`10000000` = 0.1 HBAR);
  - `payTo` = the verifier's `eth.fabswarm.hedera-account`;
  - `extra = {jobId, designer}`.
- [ ] **After payment:**
  - load the reveal (`409 NOT_REVEALED` if there is none);
  - fetch the layout, draft and rules by hash;
  - run `verify` with `--network none` and `--image` set;
  - store the report bytes;
  - `reportHash = hashBytes(bytes)`;
  - `postScore`.
- [ ] **Configuration:** the verifier address comes from `PCBX_AGENT_KEY`, and is the same address the job board
      trusts.

## Done when
`pnpm -F @fabswarm/verifier test` passes:
- no payment → `402` with amount `10000000`;
- a valid payment → the pipeline is called with the right hashes and `postScore` is called;
- a `paymentRef` replayed for another designer → `402`;
- an unrevealed designer → `409`.

## Depends on
#1 core, #2 backend API, #3 pipeline (`verify`).

## Later
Phase 2 swaps the ledger payment for x402 on Hedera. Phase 3 reads the price and image digest from ENS.

## References
- `docs/HLD.md` §6.4, §7
- Plan W7
- Diagrams 02, 04
