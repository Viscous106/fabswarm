# Major issues (epics)

One issue per part of the build. Each one has:
- a goal;
- a checklist that maps to the phase-1 plan tasks (W1–W12, H1–H6) or to later phases;
- what it provides to other parts;
- **when it's done**;
- what it depends on;
- references into the HLD, `research.md` and the diagrams.

**Creating them:** `bash docs/issues/create-issues.sh` (you need `gh` logged in). It also creates the labels. Run it
before any other issue or PR exists, because the bodies refer to each other by number.

**Once they're created, GitHub is the source of truth.** Tick the boxes and update the issues there. These files are
the starting text only.

| GitHub # | File | Issue | Phase | Track |
|---|---|---|---|---|
| #1 | `01-core-library.md` | Core library (`packages/core`) | 1 | W |
| #2 | `02-backend-api.md` | Backend API: files, ledger, registry, local job board, events | 1 | W |
| #3 | `03-pcb-pipeline.md` | PCB pipeline image: place, build, route, verify, export | 1 | H |
| #4 | `04-verifier-service.md` | Verifier service: paid `/verify` | 1 | W |
| #5 | `05-manufacturer-agent.md` | Manufacturer agent: rate-card quotes, cheat mode, paid print | 1 | W |
| #6 | `06-designer-agents.md` | Designer agents: naive, greedy, LLM-guided | 1 | H |
| #7 | `07-agent-kit.md` | Agent kit: MCP, budget guard, client and designer tools | 1 | W |
| #8 | `08-website.md` | Website: job board, timeline with proofs, money flow | 1 | W |
| #9 | `09-e2e-demo-stack.md` | End-to-end cycle and demo stack (milestone M2) | 1 | W + H |
| #10 | `10-contracts-jobboard-hedera.md` | **Contracts:** JobBoard on Hedera + adapter | 2 | W |
| #11 | `11-payments-x402-hedera.md` | Payments: x402 on Hedera | 2 | W |
| #12 | `12-ens-registry.md` | ENS registry on Sepolia | 3 | W |
| #13 | `13-real-machine.md` | Real machine: the mill makes the board | 4 | H |
| #14 | `14-submission.md` | Submission: video, write-ups, README, keep the demo alive | — | both |
| #15 | `00-pre-kickoff-blockers.md` | Pre-kickoff blockers: stake, team, track rules, machine, accounts | 0 | both |

**Order:**
- #1 and #3 start in parallel at kickoff.
- #2 follows #1.
- #4, #5 and #7 follow #2.
- #6 needs #3 and #7.
- #8 can start on seed data after #2.
- #9 closes phase 1.
- #10 and #11 can run in parallel after that.
- #12 follows.
- #13 runs alongside, once the machine is measured.

## Added for the two-person split (see `docs/STATUS.md`)

Created by `SHREYANSH_GH=<handle> bash docs/issues/create-next.sh`, which also assigns #10-#15.

| File | Issue | Assignee |
|---|---|---|
| `16-website-chain-mode-and-hosting.md` | Website: chain-mode views, explorer links, QA and hosting | Shreyansh |
| `17-engineering-hardening-backlog.md` | Engineering hardening backlog (review follow-ups) | Yash |
| `18-demo-video.md` | Demo video (2-4 minutes, real voices) | both |
| `19-sponsor-writeups.md` | Sponsor write-ups | Yash |
| `20-form-assets-and-readme.md` | Submission form assets and final README | Shreyansh |
| `21-keep-the-demo-alive.md` | Keep the demo alive through judging | Yash |
| `22-llm-designer.md` | LLM-guided designer: model, tuning, evaluation | Shreyansh |
| `23-marlin-ender-driver.md` | Marlin / Ender 3 driver path (supersedes GRBL in #13) | Shreyansh |

Existing issues assigned by the script: #10, #11, #12 to Yash; #13 to Shreyansh; #14 and #15 to both.
