# Where we are (2 Dec 2026 night, before kickoff) and how we split the rest

Hacking runs Thu 3 Dec 10:30pm IST to Sun 6 Dec 10:30pm IST. This page is the honest state of the project: what runs, what
was only tested locally, what is not built, and who takes what. Counts are from the last full run (2 Dec, 19:00 IST) and will drift: 2,209 TypeScript tests across 15 packages, 33 Solidity tests, 139 pipeline tests in the image, and 6 end-to-end tests (4 run without Docker).

## One-line summary

The whole market (post a job, three designer agents compete, a verifier judges with real KiCad, the client agent refuses
the cheating manufacturer and pays the honest one, the board is exported) **runs end to end today**, on a local ledger
and also on a local EVM chain, with a website and a control panel to drive it. **On Hedera testnet** (2 Dec) a full cycle ran
through the paid print: job 2's mill quote was recomputed by the client, the cheating sim was refused, and the mill was paid in
`0xe243951908f29f40d2484405014ff0dcbafce5bb183a64a1d205b82ebd39851d` (chain 296, block 43843589). **ENS is live on Sepolia**
(fabswarm.eth, from block 12257822). x402 has not been sent live, and **no real machine has been connected**.

## What is done, and how it was checked

| Area | State | Evidence |
| --- | --- | --- |
| Core library (hashing, schemas, price formula, commit-reveal, quote check, 402 codec) | Done | 122 tests, shared hash vectors with Python |
| Local API (files, ledger, registry, job board, events, signed quote logs, chain-mode indexer) | Done | 201 tests |
| PCB pipeline image (KiCad 10 + Freerouting: place, build, route, verify, export, sizes) | Done | 139 tests in the image; the verifier refuses copper shapes, zones, cutouts, text |
| Verifier service (paid, run limits, deadline margin, persisted state) | Done | 59 tests, real runs |
| Manufacturer agents (honest mill, cheating sim, paid print, job journal) | Done | 193 tests |
| Designer agents (naive, greedy, LLM-guided) | Done, LLM tuned only with a scripted stand-in | 79 tests |
| Agent kit (MCP server, budget guard, resume, home lock, network/asset settings) | Done | 208 tests |
| Website (redesign by Shreyansh + our control panel, API-problem handling) | Done and merged | 486 tests; real-browser checks (screenshots in `rough/playwright/`, local only) |
| End-to-end test with the real pipeline | Done | passes in ~20 s, exact balances asserted |
| **Phase 2 locally:** Solidity `JobBoard`, EVM adapter, chain indexer, `make demo-chain`, `make demo-external` | Done on a local anvil | 33 contract tests, 134 adapter tests, real runs of the full cycle on chain |
| **x402 adapter** (`packages/adapter-x402`) | **Written offline, not wired in, never run live.** Tested against a mock facilitator that wraps the real `@x402/hedera` verification | 121 tests; see `docs/LIVE-INTEGRATION.md` |
| **ENS adapter** (`packages/adapter-ens`, Shreyansh; `PCBX_REGISTRY=ens` is wired into the kit, agents and website) | **Live on Sepolia** since 2 Dec (fabswarm.eth, one agent-owned subname and resolver per agent, from block 12257822). The chain e2e runs with every name, rule and rate card read from ENS on a Sepolia fork, and a quote on a superseded card is refused `CARD_STALE` (`PCBX_E2E_ENS=1`) | issue #12 (closed), the adapter's README |
| Board scoring (`packages/board-eval`, Shreyansh) | Done | 15 tests |
| **Phase 4 software:** G-code safety clamp, arm switch, pcb2gcode step, job journal; a GRBL driver and the **Marlin driver for the Ender 3** (`--machine marlin`, relay spindle, allow-listed commands, checksums, abort) | Done on fakes (`FakeMarlin` / `FakeRelay`); the six checks to make on the real Ender are in `packages/machine/README.md` | 385 tests; never touched a real machine |
| Independent reviews | Several review rounds; the findings that the last whole-tree review raised were fixed in a final wave and re-reviewed (verdict in `rough/fixwave-review.md` when present). Minor findings are deferred, not fixed | the ledgers in `.superpowers/sdd/` (local, git-ignored) |

## What is NOT done

| Item | Why | Needs |
| --- | --- | --- |
| Real x402 payments (`@x402/*`): the adapter exists, unwired; it also has a documented "must fix before wiring" (signed payload lives ~120 s, a verifier run can take 180 s) | facilitator not reachable | the same, plus the facilitator |
| ENS names for the hosted agents: the live records list the agent keys on Shreyansh's machine; the hosted demo (Render, Yash) runs Yash's keys | hosting decided on 2 Dec | the hosted agents' six addresses, then a fresh setup that hands each name to them |
| Hosting the whole stack on Render: the verifier, manufacturers and designers start the KiCad pipeline with `docker run`, which a Render service cannot do | hosting | a pipeline runner that calls `python3 -m pcbpipe` inside an image built from `pipeline/Dockerfile` |
| The real machine: measurements, pcb2gcode, commissioning, tunnel, filming | hardware | the machine and a person next to it |
| Demo video, sponsor write-ups, logo/banner/screenshots, hosting | creative and decisions | both of you; rubrics appear at kickoff |
| Team page, Classic-vs-Continuity question (the stake is paid) | yours | you |

## Risks to decide on, not to hide

1. **AI authorship.** Most of the code was written by Claude Code under direction; the event says AI must assist, not
   build the whole project. `docs/AI_USAGE.md` says so plainly. Decide together what to do (reimplement parts by hand,
   ask the organisers).
2. **Pre-kickoff code.** The planning docs and the phase-1 code predate the hacking period; the Classic track forbids
   that. Ask in Discord (issue on blockers).
3. **Unverified live behaviour.** x402 and the mirror-node event source are untested live, and the hosted stack has never
   run. Budget time for the first hosted run.
4. **Machine numbers are placeholders** until measured (`packages/machine/README.md` lists them).

## The split (two people, two tracks)

Ownership comes from `CLAUDE.md`: **Shreyansh = hardware, the mill and the website; Yash = market software.**

| Who | Issues |
| --- | --- |
| **Yash** (market software) | #10 Hedera contract live, #11 x402, engineering hardening backlog, sponsor write-ups, hosting the whole demo on Render and keeping it alive (#21) |
| **Shreyansh** (hardware, website) | #13/#25 real machine (the Marlin driver is written; commissioning and the calibration cut remain), website chain-mode views, form assets and final README, LLM designer tuning (`board-eval` is the scorer) |
| **Both** | #15 pre-kickoff blockers (the stake is paid), #14 submission (umbrella), new: demo video |

Rough order (the freeze is T-3h before Sun 6 Dec 10:30pm IST):

1. Tonight: blockers (track question, team page); read each other's code.
2. Thu night to Fri: Yash gets the contract and a payment live on Hedera testnet (`docs/HEDERA-RUNBOOK.md`); Shreyansh writes
   the Marlin path and measures the machine, and starts the website chain views against `make demo-chain`.
3. Sat: x402 and ENS (Yash); commissioning and the first real board (Shreyansh); write-ups from the rubrics.
4. Sun morning: freeze, record the video (the real-machine shot needs the machine ready), submit with 1 hour to spare.

The issues are created by `docs/issues/create-next.sh` (needs `SHREYANSH_GH`).
