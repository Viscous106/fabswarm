# AI usage

ETHGlobal asks every team to say where and how AI was used, and that AI should assist rather than build the whole
project. This file is the plain account.

## In short

**AI (Claude Code, Anthropic) was used as a tool to build FabSwarm. It was not "vibe coded".** The idea, the market design,
the architecture, every scope decision, the review of every change, the testing and the live runs on the chains were the team's
(Shreyansh Malviya and Yash Virulkar). The model did a large share of the typing.

**How much:** the team's own estimate is that **roughly 60% of the code was AI-generated**. That is an estimate, not a
measurement: nothing in the repository tags lines by author. The table below says which areas the AI generated, so a reader can
judge for themselves.

## Tools

| Tool | Used for |
| --- | --- |
| Claude Code (Sonnet 5.5, Opus) | planning, HLD and diagrams, large parts of the monorepo below, tests, reviews |
| Claude subagents | the control panel and API-problem handling in `web/`, the agent kit, the chain adapters, hardening work, independent code reviews (every task had a separate reviewer agent) |
| Playwright + Chrome | reading the hackathon pages, screenshots of the website, the browser test of the whole flow (`testing/control-2026-12-06/`), recording the demo |

## Where, by directory

| Path | Written by | Notes |
| --- | --- | --- |
| `docs/HLD.md`, `docs/research.md`, `docs/diagrams/` | AI, from the team's idea and decisions | the team chose the product, the cheating-manufacturer demo, the phases |
| `docs/superpowers/plans/` | AI | the implementation plan; every task there maps to commits |
| `packages/core/` | AI, test-first | canonical JSON, price, commitment, `verifyQuote`, 402 codec, ports |
| `services/api/` | AI, test-first | job board, ledger, registry, file store, events, `register_agent` endpoint |
| `services/verifier/` | AI, test-first | the paid verification service |
| `agents/manufacturer/`, `agents/designers/` | AI, test-first | |
| `packages/agent-kit/` | AI subagent, test-first | MCP server for client and designer agents |
| `pipeline/` | AI, test-first | KiCad 10 + Freerouting image: place, build, route, verify, export |
| `web/` | **the redesign (theme, landing page, page layouts, illustrations) is Shreyansh Malviya's commits `f776ce5`..`84fdce5`**; the control panel, explorer links, API-problem handling and chain-mode views were written by AI subagents and merged into his design | **Shreyansh: add how AI was used in the redesign, if at all** |
| `scripts/`, `tests/e2e/` | AI, test-first | keys, seeding, demo stack (local, chain, external-chain), autopilot, end-to-end cycles |
| `contracts/` | AI, test-first (Foundry), mutation-checked | `JobBoard.sol`, `PrintEscrow.sol`, `Ratings.sol`, the Tachi contracts; reviewed by a separate Opus reviewer; the three Hedera contracts are source-verified on Sourcify |
| `packages/adapter-evm/` | AI, test-first | EVM job board, native payments, env-driven ports, units rules |
| `packages/adapter-x402/` | AI, written against the real package types, mock-tested, then **run live on Hedera testnet** (6 Dec, job 7) | each had two review rounds by a separate reviewer |
| `packages/adapter-tachi/` | AI | run live on Tachi signet (`docs/tachi.md`) |
| `packages/machine/` | AI, test-first on a fake serial port | GRBL driver and the Marlin driver for the Ender 3; never connected to a real machine in the recorded runs |
| `packages/board-eval/`, `CLAUDE.md`, the Windows test fixes (`6f44dca`) | Shreyansh Malviya | **Shreyansh: add how AI was used, if at all** |
| `packages/pipeline-client/` | AI, test-first | Docker runner; the `--mount` form for Windows paths was added after an audit |

## What the humans did

- Chose the problem, the market design and the demo (a manufacturer that is cheapest *because* it cheats, refused by the
  client agent's own recomputation).
- Decided scope and order: no chain in phase 1, Hedera and ENS as later adapter swaps, the real machine last, and later
  x402, escrow, ratings and Tachi as prize-track add-ons.
- Decided what the verifier is (DRC checks only, not circuit function).
- **Checked and tested everything the model produced:** reviewed and committed every change themselves (the model was never
  allowed to run git write commands); ran the market live on Hedera testnet, ENS (Sepolia) and Tachi signet and read the
  transactions back on the explorers; tested the whole flow by hand in a browser and fixed what broke
  (`testing/control-2026-12-06/ISSUES.md`); ran the suites on Linux and Windows.
- Built the website's design, the hardware side (the Ender 3 machine) and the repo rules (`CLAUDE.md`); decided what to build next each day.

## What the model got wrong, as found by tests and review (examples)

- A two-reviewer pass over the whole tree found, among others: a double-sided board that passed a single-layer job (copper shapes and zones bypassed the checks), a payment that could be lost when a seller failed after the buyer paid, and chain readers that would have scanned from block 0 on a real network. Each was fixed test-first.
- A payment reference could replay a *different* request's response (`requirePayment`); found writing the verifier tests.
- KiCad's Python API segfaults on several calls; found by probing in the container, encoded as comments and tests.
- The first router run produced DRC violations because the exported DSN still held KiCad's default clearance.
- A live run on a 3-day-old board overwrote the ENS payee records with EVM addresses, so payments went to the wrong kind of account; found on the live run, not in tests (`docs/HEDERA-RUNBOOK.md`, "Third run").
- An x402-paid print showed as "not paid yet" on the job page; found in the browser test, fixed (ISS-009).

## Specs, prompts and planning files

Committed: `docs/HLD.md`, `docs/research.md`, `docs/superpowers/plans/`, `docs/issues/`, `context.md`, and the project
skills under `.claude/skills/` with `skills-lock.json`.

## Timeline note

We entered the **Classic** track. The planning documents and a large part of the phase-1 code were produced **before** the
hackathon's hacking period (Thu 3 Dec 2026, 10:30pm IST), along with the first live Hedera run and the ENS setup (2 Dec). What
came during it is listed in the README's disclosures. The pre-reset history (112 commits, 1 to 3 Dec) is kept in `docs/history/`.
