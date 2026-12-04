# Keep the demo alive through judging (~10 Dec)
Labels: area:submission, area:hardware
Assignees: yash

---

**Goal:** a stranger who opens our links after we submit still sees a working market.

## Scope
- [ ] **The machine PC and its tunnel belong to Shreyansh (issue #13); everything else here is Yash's.**
- [ ] **Where each piece runs:** API, verifier, both manufacturers, designers, website, and the machine PC; which of them
      are local, which hosted, which behind a Cloudflare Tunnel. Write it in `docs/` (one table).
- [ ] **Funded accounts** for every role (and the fee payer different from `payTo` on Hedera), with enough balance for
      the judging window; note the amounts.
- [ ] **`/health` monitoring** for each service with an alert that reaches both of you.
- [ ] **A fallback:** if the chain is down, the local-ledger demo (`make demo`) must still be one command; document it.
- [ ] **Never expose the control panel or the phase-1 API publicly** (they have no authentication): confirm the hosted
      setup keeps them localhost-only.

## Done when
After a full restart of the machine PC and the hosts, everything comes back with one documented procedure, and the
checks are green.

## Depends on
The Hedera, hosting and real-machine issues.
