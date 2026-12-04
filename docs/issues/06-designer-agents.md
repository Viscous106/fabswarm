# [Phase 1] Designer agents: naive, greedy, LLM-guided (`agents/designers`)
Labels: area:agents, phase:1, track:H

---

**Goal:** three demo designer agents that compete on open jobs. Each one:
1. lays out the draft and routes it;
2. verifies it locally for free;
3. commits before `commitDl`;
4. after `commitDl`, reveals and pays for the official check.

The smallest passing board wins the bounty.

## Scope (plan task H6)
- [ ] **Runner:** `pnpm -F @fabswarm/designers start -- --strategy naive|greedy|llm`. It polls `listOpenJobs` every 5 s.
- [ ] **naive:** `place naive`, then `build`, then `route`.
- [ ] **greedy:** `place greedy --gap g`, with `g` growing from `minClearance+200` in steps of 100 until it routes,
      up to 6 tries.
- [ ] **llm:**
  - an OpenAI-compatible `/chat/completions` call returns placement JSON;
  - the answer is validated with zod;
  - the build or route error is sent back on failure, up to 3 tries.
  - Env: `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` (A5). The key is sent only as a header and never logged (a test checks it).
  - Cost cap: `PCBX_MAX_DESIGNS_PER_HOUR` (default 10 for `llm`, none for the others, `0` turns it off). A job over the cap
    waits for the next poll with room; it is not dropped.
- [ ] **Agent-kit designer functions** for commit, reveal and verification, with the salt kept in kit state.

## Done when
- `pnpm -F @fabswarm/designers test` passes: greedy retries with growing gaps; the LLM path retries invalid JSON and
  gives up after 3.
- **On a seeded job:** all three commit before `commitDl`, and greedy's area is smaller than naive's.

## Depends on
#3 pipeline (`place`, `build`, `route`, `verify`), #7 agent kit (designer tools).

## References
- `docs/HLD.md` §6.3, §11.4
- Plan H6
- Diagrams 02, 01
