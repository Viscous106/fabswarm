# [Phase 1] End-to-end cycle, local demo stack, AI disclosure (milestone M2)
Labels: area:demo, phase:1, track:W, track:H

---

**Goal:** prove the whole phase-1 cycle works with the real pipeline, and make it one command to run.

## Scope (plan task W12)
- [ ] `scripts/dev-keys.ts`: writes `.env.local` (git-ignored) with fresh keys for the client, d1–d3, verifier, mill,
      sim and operator.
- [ ] `pnpm seed`: fills the registry addresses and `hedera-account` values, and faucets the seed amounts.
- [ ] `pnpm demo` (`scripts/demo.sh`): starts the API, verifier, mill, sim, the 3 designers and the website.
- [ ] `tests/e2e/cycle.test.ts` (`PCBX_DOCKER=1 pnpm e2e`):
  - the winner has the smallest passing area;
  - the sim is refused with `AMOUNT`;
  - the mill is paid and the job reaches Done;
  - **final ledger:**
    - the client paid exactly bounty + `67640000`;
    - the winner received the bounty;
    - the verifier received `10000000` × the number of checks;
    - the sim received 0.
- [ ] `docs/AI_USAGE.md` (tools used, which files had AI help, and where the specs are).
- [ ] `README.md` with the pre-kickoff planning disclosure.

## Done when
- The e2e test passes.
- **By hand:** in Claude Code with the kit, "make me a breakout board for a 4-pin sensor with a status LED" posts,
  waits, gets quotes, refuses the sim, pays the mill, and `/flow` shows every payment.
- **That is milestone M2 = phase 1 done.**

## Depends on
All phase-1 issues (#1–#8).

## References
- Plan W12
- `docs/HLD.md` §16
- Diagram 11
