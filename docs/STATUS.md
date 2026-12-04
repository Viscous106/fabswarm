# Where we are (2 Dec 2026, before kickoff) and how we split the rest

Hacking runs Thu 3 Dec 10:30pm IST to Sun 6 Dec 10:30pm IST. This page is the honest state of the project: what runs, what
was only tested locally, what is not built, and who takes what. Counts are from the last full run (2 Dec, 19:00 IST) and will drift: 2,209 TypeScript tests across 15 packages, 33 Solidity tests, 139 pipeline tests in the image, and 6 end-to-end tests (4 run without Docker).

## One-line summary

The whole market (post a job, three designer agents compete, a verifier judges with real KiCad, the client agent refuses
the cheating manufacturer and pays the honest one, the board is exported) **runs end to end today**, on a local ledger
and also on a local EVM chain, with a website and a control panel to drive it. **One cycle has run on Hedera testnet** (2 Dec,
through finalize; the mill's print payment did not happen, see below); x402 and ENS have not been sent live, and **no real machine has
been connected**.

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
| **ENS adapter** (`packages/adapter-ens`, Shreyansh; `PCBX_REGISTRY=ens` is wired into the kit, agents and website) | Reads checked live on Sepolia; `pnpm ens:setup` simulated end to end against live state, **not sent** | see its README and `docs/sponsors/README.md` |
| Board scoring (`packages/board-eval`, Shreyansh) | Done | 15 tests |
| **Phase 4 software:** G-code safety clamp, arm switch, pcb2gcode step, job journal; a **GRBL** driver | Done on fakes, but **the real machine is an Ender 3 (Marlin), not GRBL** (`CLAUDE.md`); the Marlin path is not written | 343 tests; never touched a real machine |
| Independent reviews | Several review rounds; the findings that the last whole-tree review raised were fixed in a final wave and re-reviewed (verdict in `rough/fixwave-review.md` when present). Minor findings are deferred, not fixed | the ledgers in `.superpowers/sdd/` (local, git-ignored) |

## What is NOT done

| Item | Why | Needs |
| --- | --- | --- |
| The mill's print payment on Hedera: the honest mill's card (min board 10 x 10 mm) refuses the 8 x 24 mm boards that win, so the live cycle ended "nothing was paid"; then the print, and the mirror-node event source live | decision on the mill's minimum size (Shreyansh: what the real machine can make) | one agreed number in `packages/core/src/cards.ts` and the seed |
| Real x402 payments (`@x402/*`): the adapter exists, unwired; it also has a documented "must fix before wiring" (signed payload lives ~120 s, a verifier run can take 180 s) | facilitator not reachable | the same, plus the facilitator |
| ENS on Sepolia: send `pnpm ens:setup -- --send` (names `fabswarm.eth`, one subname and resolver per agent) and run the agents with `PCBX_REGISTRY=ens` | not run live | the project name, a funded Sepolia key |
| The real machine: measurements, pcb2gcode, commissioning, tunnel, filming | hardware | the machine and a person next to it |
| Demo video, sponsor write-ups, logo/banner/screenshots, hosting | creative and decisions | both of you; rubrics appear at kickoff |
| Team page, Classic-vs-Continuity question (the stake is paid) | yours | you |

## Risks to decide on, not to hide

1. **AI authorship.** Most of the code was written by Claude Code under direction; the event says AI must assist, not
   build the whole project. `docs/AI_USAGE.md` says so plainly. Decide together what to do (reimplement parts by hand,
   ask the organisers).
2. **Pre-kickoff code.** The planning docs and the phase-1 code predate the hacking period; the Classic track forbids
   that. Ask in Discord (issue on blockers).
3. **Unverified live behaviour.** Hedera's JSON-RPC relay (weibar/tinybar split, rate limits), the mirror node, x402 and
   ENS are untested. The first live run will find bugs; budget time for it.
4. **Machine numbers are placeholders** until measured (`packages/machine/README.md` lists them).

## The split (two people, two tracks)

Ownership comes from `CLAUDE.md`: **Shreyansh = hardware, the mill and the website; Yash = market software.**

| Who | Issues |
| --- | --- |
| **Yash** (market software) | #10 Hedera contract live, #11 x402, #12 ENS (the adapter is Shreyansh's; what is left is sending the setup and checking the agents against it), new: engineering hardening backlog, sponsor write-ups, keep the demo alive (services side) |
| **Shreyansh** (hardware, website) | #13 real machine, new: **Marlin / Ender 3 driver path**, website chain-mode views and hosting, form assets and final README, LLM designer tuning (her `board-eval` is the scorer) |
| **Both** | #15 pre-kickoff blockers (the stake is paid), #14 submission (umbrella), new: demo video |

Rough order (the freeze is T-3h before Sun 6 Dec 10:30pm IST):

1. Tonight: blockers (track question, team page); read each other's code.
2. Thu night to Fri: Yash gets the contract and a payment live on Hedera testnet (`docs/HEDERA-RUNBOOK.md`); Shreyansh writes
   the Marlin path and measures the machine, and starts the website chain views against `make demo-chain`.
3. Sat: x402 and ENS (Yash); commissioning and the first real board (Shreyansh); write-ups from the rubrics.
4. Sun morning: freeze, record the video (the real-machine shot needs the machine ready), submit with 1 hour to spare.

The issues are created by `docs/issues/create-next.sh` (needs `SHREYANSH_GH`).
