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
| Claude subagents | the control panel and API-problem handling in `web/`, the agent kit, the chain adapters, hardening work, independent code reviews (every task had a separate reviewer agent) |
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
| `web/` | **the redesign (theme, landing page, page layouts, illustrations) is Shreyansh Malviya's commits `f776ce5`..`84fdce5`**; the control panel, explorer links, API-problem handling and chain-mode views were written by AI subagents and merged into his design | **Shreyansh: add how AI was used in the redesign, if at all** |
| `scripts/`, `tests/e2e/` | AI, test-first | keys, seeding, demo stack (local, chain, external-chain), autopilot, end-to-end cycles |
| `contracts/` | AI, test-first (Foundry), mutation-checked | `JobBoard.sol`; reviewed by a separate Opus reviewer |
| `packages/adapter-evm/` | AI, test-first | EVM job board, native payments, env-driven ports, units rules |
| `packages/adapter-x402/` | AI, written against the real package types, mock-tested | **never run against a live network**; each had two review rounds by a separate reviewer |
| `packages/machine/` | AI, test-first on a fake serial port | a GRBL driver; the real machine is an Ender 3 (Marlin), whose path is not written |
| `packages/board-eval/`, `CLAUDE.md`, the Windows test fixes (`6f44dca`) | Shreyansh Malviya | **Shreyansh: add how AI was used, if at all** |
| `packages/pipeline-client/` | AI, test-first | Docker runner; the `--mount` form for Windows paths was added after an audit |

## What the humans did

- Chose the problem, the market design and the demo (a manufacturer that is cheapest *because* it cheats, refused by the
  client agent's own recomputation).
- Decided scope and order: no chain in phase 1, Hedera and ENS as later adapter swaps, the real machine last.
- Decided what the verifier is (DRC checks only, not circuit function).
- Reviewed and committed every change themselves; the model was never allowed to run git write commands.
- Built the website's design, the hardware side (the Ender 3 machine) and the repo rules (`CLAUDE.md`); decided what to build next each day.

## What the model got wrong, as found by tests and review (examples)

- A two-reviewer pass over the whole tree found, among others: a double-sided board that passed a single-layer job (copper shapes and zones bypassed the checks), a payment that could be lost when a seller failed after the buyer paid, and chain readers that would have scanned from block 0 on a real network. Each was fixed test-first.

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
