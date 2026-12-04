# [Phase 1] Manufacturer agent: rate-card quotes, cheat mode, paid print (`agents/manufacturer`)
Labels: area:agents, phase:1, track:W

---

**Goal:** the seller side of the market:
- `mill.fabswarm.eth` (`:8791`) quotes honestly;
- `sim.fabswarm.eth` (`:8792`, **SIMULATED**) publishes a cheaper rate card but charges ×1.4.

Each answers `POST /print` with a 402 quote computed from its own rate card and the winner's report. After payment it
exports the Gerbers and marks the job printing, then done. In phase 1 the print itself is simulated.

## Scope (plan task W8)
- [ ] **`buildQuote(...)`:**
  - `amount = round(price(card, features) × cheat)`;
  - `extra = {jobId, layoutHash, reportHash, rateCardHash, rateCardBlock, breakdown}`, which is **deterministic**:
    no time and no randomness.
- [ ] **Requests:** `409 JOB_NOT_FINALIZED` before finalize. The current card is re-read on every request.
- [ ] **A paid print:**
  1. `markPrinting(jobId, paymentRef)`
  2. `export`
  3. store the fab files
  4. wait `printSeconds`
  5. `markDone(jobId, hashJson(fabManifest))`
- [ ] **Idempotency:** the same `paymentRef` again gets the same 200. A different second payment gets
      `409 ALREADY_PAID`.
- [ ] **Flags:** `--simulate` and `--cheat <factor>`. `SIMULATED` is shown in its `agent-context`.

## Done when
`pnpm -F @fabswarm/manufacturer test` passes:
- the mill quotes `67640000`;
- the sim quotes `54348000`, with breakdown total `38820000`;
- a rate-card change between the 402 and the paid retry gets a fresh 402 and no print starts;
- replays and double payments behave as above.

## Depends on
#1 core (with `requirePayment`), #2 backend API, #3 pipeline (`export`).

## Later
Phase 4 (the real machine issue) adds the real fabrication driver behind `--simulate=false`.

## References
- `docs/HLD.md` §6.6, §6.7, §9.4, §11.5
- Plan W8
- Diagrams 03, 04
