# AI usage

ETHGlobal asks every team to say where and how AI was used, and that AI should assist rather than build the whole
project. This file is the plain account. **Read the first section before judging the rest.**

## How much of this repository was written by AI

**Most of the code in this repository was written by Claude Code (Anthropic), working from specifications the team
wrote with it.** The team directed the work: the idea, the architecture, the scope decisions, the review of every
result and every commit. But the typing of the implementation, the tests and most of the documents was done by the
model, in long agentic sessions. This is more than "assisted". If the rules read that AI must not build the whole
project, the team should treat that as a live risk and decide, before submitting, what to do about it (reimplement
parts by hand, or ask the organisers).

## Tools

| Tool | Used for |
| --- | --- |
| Claude Code (Sonnet 5.5, Opus) | planning, HLD and diagrams, the whole monorepo below, tests, reviews |
| Claude subagents | the website (`web/`), parts of the agent kit, independent code reviews |
| Playwright + Chrome | reading the hackathon pages, screenshots of the website |

## Where, by directory

| Path | Written by | Notes |
| --- | --- | --- |
| `docs/HLD.md`, `docs/research.md`, `docs/diagrams/` | AI, from the team's idea and decisions | the team chose the product, the cheating-manufacturer demo, the phases |
| `docs/superpowers/plans/` | AI | the implementation plan; every task there maps to commits |
| `packages/core/` | AI, test-first | canonical JSON, price, commitment, `verifyQuote`, 402 codec, ports |
| `services/api/` | AI, test-first | local job board, ledger, registry, file store, events |
| `services/verifier/` | AI, test-first | the paid verification service |
| `agents/manufacturer/`, `agents/designers/` | AI, test-first | |
| `packages/agent-kit/` | AI subagent, test-first | MCP server for client and designer agents |
| `pipeline/` | AI, test-first | KiCad 10 + Freerouting image: place, build, route, verify, export |
| `web/` | AI subagent | Next.js site; screenshots reviewed by the model |
| `scripts/`, `tests/e2e/` | AI, test-first | |

## What the humans did

- Chose the problem, the market design and the demo (a manufacturer that is cheapest *because* it cheats, refused by the
  client agent's own recomputation).
- Decided scope and order: no chain in phase 1, Hedera and ENS as later adapter swaps, the real machine last.
- Decided what the verifier is (DRC checks only, not circuit function).
- Reviewed and committed every change themselves; the model was never allowed to run git write commands.

## What the model got wrong, as found by tests and review (examples)

- A payment reference could replay a *different* request's response (`requirePayment`); found writing the verifier tests.
- KiCad's Python API segfaults on several calls; found by probing in the container, encoded as comments and tests.
- The first router run produced DRC violations because the exported DSN still held KiCad's default clearance.

## Specs, prompts and planning files

Committed: `docs/HLD.md`, `docs/research.md`, `docs/superpowers/plans/`, `docs/issues/`, `context.md`, and the project
skills under `.claude/skills/` with `skills-lock.json`.

## Timeline note

The planning documents, and, because of how this session went, a large part of the phase-1 code, were produced **before**
the hackathon's hacking period (Thu 3 Dec 2026, 10:30pm IST). See the README's disclosure and the open Classic-track
question in `context.md`.
