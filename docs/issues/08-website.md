# [Phase 1] Website: job board, timeline with proofs, money flow (`web`)
Labels: area:frontend, phase:1, track:W

---

**Goal:** judges and users can watch a job happen and check every claim themselves.

## Scope (plan task W11)
- [ ] `/`: the job board.
- [ ] `/jobs/[id]`: the timeline (`buildTimeline`). Each step shows its proof (a hash, a ledger tx, or a command), and
      a copy button gives the `docker run fabswarm-pipeline:dev verify …` command with the real hashes filled in.
- [ ] `/flow`: every payment as from → to, the reason, and HBAR to 4 decimals. A refused quote shows as a red
      **"REFUSED, no payment"** row with the quoted and expected amounts.
- [ ] `/m/[name]`: the current rules, the rate card and the rate-card history.
- [ ] `/kit`: install instructions for the agent kit.
- [ ] **Live updates** over SSE (`/events/stream`).
- [ ] **SIMULATED is always a red badge** wherever `agent-context` starts with "SIMULATED".
- [ ] **Visual design:** use the `frontend-design` skill in `.claude/skills/frontend-design/` and
      `.agents/skills/frontend-design/`. Pages and content are fixed; the look is open (HLD §17).

## Done when
- `pnpm -F web test` passes: `buildTimeline` gives the right step order and includes the bounty payment.
- Against a seeded stack, every page shows a full cycle including the refusal row.

## Depends on
#2 backend API. It can be built against seed data before the agents exist.

## Later
- Phase 2: HashScan links in place of ledger tx ids.
- Phase 3: rate-card history read from ENS `TextUpdated` logs.

## References
- `docs/HLD.md` §11.8, §16 (demo script)
- Plan W11
- Diagrams 00, 03, 04
