# [Phase 1] Agent kit: MCP server, budget guard, client and designer tools (`packages/agent-kit`)
Labels: area:agent-kit, phase:1, track:W

---

**Goal:** any MCP-capable agent (the demo uses Claude Code) can act as the client or as a designer. The client side
**never pays an unverified quote** and never goes over budget.

## Scope (plan tasks W9, W10)
- [ ] **`BudgetGuard`:**
  - limits: per board, per day, bounty;
  - `ALREADY_PAID`;
  - the day rolls over at UTC midnight;
  - state kept in `$PCBX_KIT_HOME/state.json`.
- [ ] **Client functions:**
  - `postJob`: reads `eth.fabswarm.manufacturers`, merges their rules with the draft limits, uploads, posts.
  - `getQuotes`: verifies every 402 with `verifyQuote`, and posts a signed `QuoteLog` per manufacturer.
  - `payAndPrint`: always takes a fresh 402, then `verifyQuote`, then `BudgetGuard`, then pay, then retry, then
    record.
  - `jobStatus`, `printStatus`, `doctor`, `budgetStatus`.
- [ ] **Designer functions:**
  - `listOpenJobs`, and `getJob` (hash-checks the draft and rules);
  - `commitLayout` (the salt is stored locally), `revealLayout`;
  - `requestVerification` (pays the verifier fee).
- [ ] **MCP server** (`@modelcontextprotocol/sdk` 1.32.x, stdio):
  - the client and designer tools;
  - the `instructions` field holds the workflow and **"Never pay an unverified quote."**
- [ ] **Instruction files:** `AGENTS.md` and `skills/fabswarm/SKILL.md`.

## Done when
`pnpm -F @fabswarm/agent-kit test` passes:
- the sim is refused with no transfer;
- the mill is paid exactly `67640000` and the job reaches Printing;
- a stale card is re-verified and the old amount is never paid;
- over budget → "ask the human".

Also: `claude mcp add --transport stdio fabswarm -- node packages/agent-kit/dist/main.js`, then `/mcp` lists the tools.

## Depends on
#1 core, #2 backend API, #4 verifier, #5 manufacturer.

## Later
- Phase 2: real Hedera accounts (`kit init` import or hollow-account paths), x402 spend controls, a `doctor` check of
  the facilitator.
- Optional: a Streamable HTTP `/mcp` endpoint for ChatGPT.

## References
- `docs/HLD.md` §6.1, §6.6, §11.6
- `docs/research.md` "Agent kit (MCP)"
- Plan W9, W10
- Diagram 10
