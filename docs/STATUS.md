# Where we are (6 Dec 2026, submission day)

Hacking runs Thu 3 Dec 10:30pm IST to Sun 6 Dec 10:30pm IST (submission closes 22:30 IST). This page is the honest state of the
project: what runs, what was only tested locally, what is not built. The per-track evidence is in `docs/sponsors/`, and
the step-by-step of what remains is `docs/NEXT-STEPS.md`. Test counts below are from 2 Dec (2,209 TypeScript tests across 15 packages, 33 Solidity tests, 139 pipeline tests in the image, 6 end-to-end tests); they have grown since, so run `make test` for the current numbers.

## One-line summary

The whole market (post a job, three designer agents compete, a verifier judges with real KiCad, the client agent refuses
the cheating manufacturer and pays the honest one, the board is exported) **runs end to end**, on a local ledger, on a local
EVM chain, and **live on three networks**:

- **Hedera testnet:** native HBAR (2 Dec, job 2), **x402 through the x402.org facilitator** (6 Dec, job 7: three verification fees and
  the print, every one `SUCCESS` on the mirror node; "Third run" in `HEDERA-RUNBOOK.md`), and the print **locked in `PrintEscrow`,
  released after delivery and rated on chain** (jobs 9, 10, 12). JobBoard, PrintEscrow and Ratings are source-verified on Sourcify.
- **ENS on Sepolia:** fabswarm.eth, one agent-owned subname and resolver per agent (from block 12258100); rules and rate cards are
  read from ENS records.
- **Tachi signet:** a full cycle with x402 from `AgentWallet`s (job 1; `docs/tachi.md`).
- **`register_agent`:** a newcomer manufacturer registers over MCP and the next client's `get_quotes` lists it.
- **Hosted:** the website on Render (https://fabswarm-web.onrender.com), the API on a rented box behind a tunnel, the agents on a laptop
  (`docs/HOSTING.md`). The hosted API depends on a free public Hedera relay that rate-limits, so it can go slow.

**No real machine was connected** for any of these runs: the prints are simulated, and the cheating manufacturer is our own
SIMULATED agent. The Marlin driver for the Ender 3 is tested on a simulated printer only; `--machine manual` lets an operator make the
board by hand, its photo hash becoming `PrintDone`.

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
| **x402 adapter** (`packages/adapter-x402`) | **Wired in (`PCBX_PAYMENTS=x402`) and run live on Hedera testnet** on 6 Dec: a full market cycle (job 7) paid the verifier's fees and the mill's print through the public facilitator; the live smoke script also passes | tx links in `docs/HEDERA-RUNBOOK.md` "Third run"; mock-facilitator tests |
| **Escrow and ratings** (`contracts/src/PrintEscrow.sol`, `Ratings.sol`) | Live on Hedera testnet and source-verified; the client weighs verified quotes by on-chain rating; run end to end (jobs 9, 10, 12) | `docs/ratings.md`, `docs/sponsors/hedera.md` |
| **Tachi adapter** (`packages/adapter-tachi`, `JobBoardToken`, `AgentWallet`) | Full market cycle on Tachi signet with x402 from agent wallets (job 1) | `docs/tachi.md`, `docs/sponsors/tachi.md` |
| **`register_agent`** (kit tool + `POST /registry/register`) | Done; a new manufacturer joined live on a local Hedera stack and was quoted | `docs/NEXT-STEPS.md` "Just landed" |
| **Whole-flow browser test** | The control panel drove a full cycle (job 12); 9 issues found and fixed | `testing/control-2026-12-06/ISSUES.md` |
| **ENS adapter** (`packages/adapter-ens`, Shreyansh; `PCBX_REGISTRY=ens` is wired into the kit, agents and website) | **Live on Sepolia** since 2 Dec (fabswarm.eth, one agent-owned subname and resolver per agent, from block 12258100). The chain e2e runs with every name, rule and rate card read from ENS on a Sepolia fork, and a quote on a superseded card is refused `CARD_STALE` (`PCBX_E2E_ENS=1`) | issue #12 (closed), the adapter's README |
| Board scoring (`packages/board-eval`, Shreyansh) | Done | 15 tests |
| **Phase 4 software:** G-code safety clamp, arm switch, pcb2gcode step, job journal; a GRBL driver and the **Marlin driver for the Ender 3** (`--machine marlin`, relay spindle, allow-listed commands, checksums, abort) | Done on fakes (`FakeMarlin` / `FakeRelay`); the six checks to make on the real Ender are in `packages/machine/README.md` | 385 tests; never touched a real machine |
| Independent reviews | Several review rounds; the findings that the last whole-tree review raised were fixed in a final wave and re-reviewed (verdict in `rough/fixwave-review.md` when present). Minor findings are deferred, not fixed | the ledgers in `.superpowers/sdd/` (local, git-ignored) |

## What is NOT done

| Item | Why | Needs |
| --- | --- | --- |
| Running the verifier, manufacturers and designers on Render: they start the KiCad pipeline with `docker run`, which a Render service cannot do | hosting | a pipeline runner that calls `python3 -m pcbpipe` inside an image built from `pipeline/Dockerfile`. Today only the website and the API are hosted; the agents run on a laptop |
| The real machine: measurements, commissioning, a calibration cut and a milled board | hardware | the machine, a person next to it and his explicit "go" for every motion |
| Machine numbers (min track, clearance, drill, board size) are placeholders until measured | hardware | `packages/machine/README.md` lists them |
| A hosted demo that stays fast: the public Hedera relay (Hashio) rate-limits the API's address | hosting | a keyed relay, or a higher `PCBX_CHAIN_POLL_MS` |

## Risks to decide on, not to hide

1. **AI authorship.** AI (Claude Code) was used as a tool; the idea, decisions, review and testing were ours, and we estimate
   roughly 60% of the code was AI-generated (an estimate, not a measurement). `docs/AI_USAGE.md` says where, by directory.
   The event says AI must assist, not build the whole project; we disclose it and leave the judgement to the organisers.
2. **Pre-kickoff code.** We entered the **Classic** track (decided 6 Dec). The planning docs and the phase-1 code predate the
   hacking period; this is disclosed in the README and `docs/AI_USAGE.md`, with what was built during it.
3. **Hosted demo.** It depends on a rented box, a tunnel URL that changes when its container restarts, and a rate-limited public
   relay. Check `/health` before judging.
4. **Machine numbers are placeholders** until measured (`packages/machine/README.md` lists them).

## The split (two people, two tracks): the 2 Dec plan, kept for the record

This is how the work was planned on 2 Dec, before the hacking period; most of it has happened (see the summary above and
`docs/NEXT-STEPS.md`). Ownership comes from `CLAUDE.md`: **Shreyansh = hardware, the mill and the website; Yash = market software.**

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
