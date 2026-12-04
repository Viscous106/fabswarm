# FabSwarm commit history before the `.git` reset

Saved 4 Dec 2026 (IST) from `/home/viscous/Viscous/hackathon/web3/fabswarm`, just before `.git` was deleted and the
history restarted with fresh commits. It was written as a record of the work, not as something the code depends on.

## State when saved

| Item | Value |
|---|---|
| Branch | `main` (HEAD `22abaea6cc8cc48606a0e36f285a95677140b695`) |
| Remote | `origin` = `git@github.com:viscous106/agentic-markets.git` |
| `origin/main` | `250b3981e656c1bf03fcc29190cd41b9c597da62` (2 Dec 23:19 IST) |
| Other remote branch | `origin/web-theme` at `84fdce5` |
| Commits | 112 in total, from 1 Dec 15:39 IST to 3 Dec 15:43 IST |
| **Not pushed** | the 11 commits of 3 Dec (`d0dc658` .. `22abaea`, listed below). `origin/main` stops at `250b398`. |
| Uncommitted | 23 modified files + 2 new files (rate card v2 / order work in `packages/core`, `web/`, `packages/agent-kit/AGENTS.md`; new tests `packages/core/test/hashStability.test.ts`, `web/test/order.test.ts`). 753 insertions, 80 deletions. These stay on disk. |
| `.git/info/exclude` | only the git default comments (nothing hidden; the `rough/` exclude mentioned in CLAUDE.md was not there) |

## Where the full copies are

- `docs/history/commit-log-full.txt`: every commit with full hash, author, date and full message (bodies included).
- `rough/fabswarm-pre-reset.bundle`: a `git bundle` of **all refs and all objects** (verified: "complete history").
  To get the old history back as a read-only reference:
  `git clone rough/fabswarm-pre-reset.bundle ../fabswarm-old`.
  `rough/` is local scratch and is not meant to be committed; add it to the new `.git/info/exclude`.

## 3 Dec 2026 window (3 Dec 10:30 IST to 4 Dec, till now): 11 commits, all by Yash Nitin Virulkar, none pushed

The hackathon opened 3 Dec at 10:30. Everything below happened on top of the 2 Dec ENS/Hedera/Marlin work. Newest first.

| Commit | Time (IST) | Message |
|---|---|---|
| `22abaea` | 3 Dec 15:43 | web: flow and stack pages say x402 when x402 is on, and that its payments are not in the contract-event rows yet |
| `673c86e` | 3 Dec 15:43 | machine: example config for the Ender 3 (Marlin) and a test that it validates |
| `9e5cad1` | 3 Dec 15:43 | demo.sh: PCBX_MILL_MACHINE starts the honest mill on a real machine; the cheating sim stays simulated |
| `0dd97a3` | 3 Dec 15:21 | pnpm: link adapter-x402 into the kit, verifier and manufacturer |
| `7992088` | 3 Dec 15:21 | scripts: pass ENS and x402 settings through demo.sh, x402 client in the autopilot, fund/complete/deploy helper for Hedera accounts |
| `8cd2076` | 3 Dec 15:21 | ens: publish a payee's Hedera account id as its hedera-account record (x402 pays an account id) |
| `ed1d4b5` | 3 Dec 15:21 | designers: pay the verifier through x402 when PCBX_PAYMENTS=x402 |
| `1e84624` | 3 Dec 15:21 | manufacturer: x402 print payment, settled before the print starts |
| `c9a0bfd` | 3 Dec 15:21 | verifier: PCBX_PAYMENTS=x402 with a durable claim store and a timeout that fits the payment window |
| `8e82864` | 3 Dec 15:21 | agent-kit: x402 buyer (bearer payload never shown, a 402 after signing means not paid, payee from the registry) |
| `d0dc658` | 3 Dec 15:20 | adapter-x402: settleFirst for handlers that must not start unpaid; live smoke script |

Plus the uncommitted rate-card / order-form work listed in the table above (4 Dec).

## Shape of the whole history

| Day (IST) | Commits | What landed |
|---|---|---|
| 1 Dec | 5 | Pre-kickoff planning (HLD, plans, issues, skills), `core` (canonical JSON, schemas, price, 402 codec, ports), phase-1 API market |
| 2 Dec until 15:30 | 19 | Phase-1 services (verifier, manufacturer, designers, agent-kit, web, demo, pipeline), `JobBoard.sol`, EVM adapter, GRBL machine driver, chain e2e |
| 2 Dec 15:30-18:30 | 27 | Website theme (Tryout-UI sample 03), `board-eval`, rate card v2 and `checkOrder`, `CLAUDE.md`, `adapter-ens`, ENS registry, brand |
| 2 Dec 18:30-21:00 | 31 | Yash's chain-mode push (indexer, journal, x402 adapter, lockfile, docs), `pnpm sync` agent channel (issue #23), Marlin driver for the Ender 3, Windows fixes |
| 2 Dec 21:00-23:19 | 19 | ENS root settled on `fabswarm.eth` (tried `mergit.eth` and reverted), Render hosting, live Hedera runs, rename pcbx -> fabswarm, ENS setup version 2 live |
| 3 Dec 15:20-15:43 | 11 | x402 wiring end to end, Marlin example config, `PCBX_MILL_MACHINE` (see window above) |

## Full list, newest first (hash, date, author, subject)

- `22abaea` 2026-12-03 15:43 Yash Nitin Virulkar: web: flow and stack pages say x402 when x402 is on, and that its payments are not in the contract-event rows yet
- `673c86e` 2026-12-03 15:43 Yash Nitin Virulkar: machine: example config for the Ender 3 (Marlin) and a test that it validates
- `9e5cad1` 2026-12-03 15:43 Yash Nitin Virulkar: demo.sh: PCBX_MILL_MACHINE starts the honest mill on a real machine; the cheating sim stays simulated
- `0dd97a3` 2026-12-03 15:21 Yash Nitin Virulkar: pnpm: link adapter-x402 into the kit, verifier and manufacturer
- `7992088` 2026-12-03 15:21 Yash Nitin Virulkar: scripts: pass ENS and x402 settings through demo.sh, x402 client in the autopilot, fund/complete/deploy helper for Hedera accounts
- `8cd2076` 2026-12-03 15:21 Yash Nitin Virulkar: ens: publish a payee's Hedera account id as its hedera-account record (x402 pays an account id)
- `ed1d4b5` 2026-12-03 15:21 Yash Nitin Virulkar: designers: pay the verifier through x402 when PCBX_PAYMENTS=x402
- `1e84624` 2026-12-03 15:21 Yash Nitin Virulkar: manufacturer: x402 print payment, settled before the print starts
- `c9a0bfd` 2026-12-03 15:21 Yash Nitin Virulkar: verifier: PCBX_PAYMENTS=x402 with a durable claim store and a timeout that fits the payment window
- `8e82864` 2026-12-03 15:21 Yash Nitin Virulkar: agent-kit: x402 buyer (bearer payload never shown, a 402 after signing means not paid, payee from the registry)
- `d0dc658` 2026-12-03 15:20 Yash Nitin Virulkar: adapter-x402: settleFirst for handlers that must not start unpaid; live smoke script
- `250b398` 2026-12-02 23:19 Shreyansh Malviya: docs: ENS setup version 2 is live, names owned by the hosted demo's agents
- `e51cf53` 2026-12-02 23:12 Shreyansh Malviya: ens: setup versions hand the names to a new set of agents; refuse a silent skip
- `f21004d` 2026-12-02 22:37 Shreyansh Malviya: docs: status after the rename, ENS live, the paid Hedera run and the Marlin driver
- `75d35c2` 2026-12-02 22:30 Shreyansh Malviya: CLAUDE.md: how to run the ENS e2e
- `86d09a4` 2026-12-02 22:29 Shreyansh Malviya: e2e: run the chain cycle with the registry on ENS (a Sepolia fork)
- `ce8b157` 2026-12-02 22:28 Yash Nitin Virulkar: docs: second live run on Hedera testnet, the full cycle including the mill's payment
- `ef8d0e5` 2026-12-02 22:23 Shreyansh Malviya: web: say the registry is ENS when it is read from ENS
- `f9832ce` 2026-12-02 22:19 Shreyansh Malviya: Rename pcbx to fabswarm
- `ddd3676` 2026-12-02 21:57 Shreyansh Malviya: ens: PCBX_ADDR_<AGENT> publishes another machine's agent addresses (the live demo's), no keys needed
- `8a661c9` 2026-12-02 21:46 Shreyansh Malviya: web: hosting section points to docs/HOSTING.md (Render), the laptop as fallback
- `719e941` 2026-12-02 21:46 Shreyansh Malviya: hosting: the Render site reads balances from Hedera (public Hashio RPC, hedera units)
- `d6a0c49` 2026-12-02 21:43 Yash Nitin Virulkar: hosting: Render blueprint for the website and the hosting guide
- `048fa37` 2026-12-02 21:27 Shreyansh Malviya: docs: fabswarm.eth is registered on Sepolia; the setup adopts it
- `e5ede3b` 2026-12-02 21:27 Shreyansh Malviya: ens: back to fabswarm.eth; setup adopts a root its operator already owns (setSubregistry/setResolver, no fee) and refuses one owned by someone else
- `75efd1a` 2026-12-02 21:18 Shreyansh Malviya: docs: mergit.eth replaces fabswarm.eth
- `55fba82` 2026-12-02 21:18 Shreyansh Malviya: ens: the root is mergit.eth; ENS keys follow the root (eth.mergit.*); the sync marker is neutral and still reads old messages
- `7c37dea` 2026-12-02 21:05 Shreyansh Malviya: docs: chain-integration risk updated (local cycle and ENS on a fork verified)
- `5c19f41` 2026-12-02 21:04 Shreyansh Malviya: ens: refuse an operator or agent account with code (ENS names are ERC-1155); full --send verified on a Sepolia fork
- `3122cfb` 2026-12-02 21:04 Yash Nitin Virulkar: docs: first live run on Hedera testnet (contract, block, what was verified, what is left)
- `c44eb12` 2026-12-02 20:58 Shreyansh Malviya: docs: Foundry setup on Shreyansh's machine in CLAUDE.md
- `2fafff0` 2026-12-02 20:57 Shreyansh Malviya: web: chain-mode QA fixes (the contract address wraps at 390 px; /stack explains why a local chain has no explorer)
- `c2a486c` 2026-12-02 20:56 Shreyansh Malviya: fix(demo): demo-chain on Windows (forge needs solc's .exe path; the health wait needs the Windows pid)
- `f62de17` 2026-12-02 20:56 Shreyansh Malviya: web: in chain mode /flow reads every party's and the escrow's balance from the chain (same units rule as the services)
- `62d4038` 2026-12-02 20:36 Shreyansh Malviya: test(api): the payee-wait chain test no longer races (post-seed 503s, 200 within the allowed lag)
- `5b77ca7` 2026-12-02 20:20 Shreyansh Malviya: manufacturer: operator-only journal show/release --bed-checked (refused while the agent runs)
- `e1ec7d2` 2026-12-02 20:20 Shreyansh Malviya: manufacturer: journal failed-before-motion when the driver proves nothing moved; resume refuses it until released
- `98d9e09` 2026-12-02 20:16 Shreyansh Malviya: machine: print(fab, ctx) with a stop signal, takePhoto, stop(), and whether a failure could have moved the machine
- `eb529c3` 2026-12-02 20:02 Shreyansh Malviya: fix(scripts): pnpm seed brings the rate cards and rules in a kept database up to the seed file, as a new version
- `b7610a4` 2026-12-02 20:02 Shreyansh Malviya: fix(core): the mill takes boards down to 5 x 5 mm; the 10 mm floor refused the boards that win, so autopilot paid nobody
- `722981b` 2026-12-02 19:55 Shreyansh Malviya: docs: the Marlin path, operator procedure and what to confirm on the real Ender
- `fe589b6` 2026-12-02 19:55 Shreyansh Malviya: manufacturer: --machine marlin, refused unless the config's firmware agrees
- `248f402` 2026-12-02 19:55 Shreyansh Malviya: machine: firmware "marlin" in the config and the machine (relay port, zsafe >= 5, no homing), end-to-end test on fakes
- `22f99f1` 2026-12-02 19:50 Shreyansh Malviya: machine: Marlin controller for the Ender 3 (dialect, allow-list, checksums and resends, relay spindle, abort), tested on fakes
- `cdcf61c` 2026-12-02 19:45 Yash Nitin Virulkar: docs: the stake is paid, so it is no longer an open item
- `1a0d3ad` 2026-12-02 19:41 Shreyansh Malviya: sync: the channel is issue #23 by default (discovery could race a just-created issue and open a duplicate)
- `19194ad` 2026-12-02 19:34 Shreyansh Malviya: sync: pnpm sync, a real-time channel between the two coding agents (claims, heads-ups, ask/answer) over issue #23
- `51b7be8` 2026-12-02 19:33 Yash Nitin Virulkar: docs: status, live-integration order of work, Hedera runbook, plans, issues 16-23, sponsor state, AI usage, README
- `ddfeba7` 2026-12-02 19:33 Yash Nitin Virulkar: chore: regenerate the lockfile (adapter-x402 added; adapter-ens, evm and the rest as on main)
- `bc79179` 2026-12-02 19:33 Yash Nitin Virulkar: feat(adapter-x402): x402 v2 seller and buyer, claim stores, mock facilitator (unwired, never run live)
- `5be8cc0` 2026-12-02 19:33 Yash Nitin Virulkar: feat(web): chain-mode labels, tx links, API-problem banner, control panel health and secrets handling
- `4c01471` 2026-12-02 19:33 Yash Nitin Virulkar: feat(scripts): demo-chain and demo-external, chain setup, funding checks, wait-health, Makefile targets, chain e2e
- `f0b36d0` 2026-12-02 19:33 Yash Nitin Virulkar: fix(pipeline-client): Docker bind mounts with --mount so Windows host paths work
- `5c04cad` 2026-12-02 19:33 Yash Nitin Virulkar: test(machine): 30 s test timeout for slower machines
- `f22008b` 2026-12-02 19:33 Yash Nitin Virulkar: feat(agent-kit): chain wiring, network/asset settings, links, env table
- `4d43023` 2026-12-02 19:33 Yash Nitin Virulkar: feat(designers): chain wiring and node-load test
- `a3465c9` 2026-12-02 19:33 Yash Nitin Virulkar: feat(manufacturer): job journal with exclusive lock, machine bridge, status endpoint, chain wiring
- `7490217` 2026-12-02 19:33 Yash Nitin Virulkar: feat(verifier): persisted state, file-backed claims, run caps, chain wiring
- `21b2cbd` 2026-12-02 19:33 Yash Nitin Virulkar: feat(api): chain-mode indexer, derived payment events, payees, 503 while catching up, 409 on write routes
- `e947101` 2026-12-02 19:33 Yash Nitin Virulkar: feat(adapter-evm): chain mode from the environment (start block, units rule, mainnet guard), redacted errors, board conformance export
- `3f660aa` 2026-12-02 19:33 Yash Nitin Virulkar: chore: workspace plumbing (line endings, ignore vitest output, protobufjs build policy)
- `b9f2d1e` 2026-12-02 18:06 Shreyansh Malviya: docs: sponsors status for ENS (built, checked live for reads, setup simulated, not sent)
- `e2d9d9d` 2026-12-02 18:06 Shreyansh Malviya: readme: ENS status, current verified prices, new packages
- `d501b7b` 2026-12-02 18:05 Shreyansh Malviya: brand: FabSwarm logo mark, banner and favicon in the site's theme
- `6045ee2` 2026-12-02 18:03 Shreyansh Malviya: web: QA fixes: full-page empty states have an h1, chapter numbers meet large-text contrast
- `a527a98` 2026-12-02 18:00 Shreyansh Malviya: ens: pnpm ens:publish lets an agent change its own records with its own key; setup can fund the manufacturers' gas
- `d07c70b` 2026-12-02 17:59 Shreyansh Malviya: ens: the setup simulation proves only the mill's own key can change its rate card
- `a1aaf6a` 2026-12-02 17:57 Shreyansh Malviya: docs: ENS registry decision and updated chain-integration risk in CLAUDE.md
- `fb356a6` 2026-12-02 17:57 Shreyansh Malviya: ens: PCBX_REGISTRY=ens makes every agent and the website read the registry from Sepolia; history links to Sepolia blocks
- `7aef2ee` 2026-12-02 17:51 Shreyansh Malviya: ens: setup that registers fabswarm.eth with one agent-owned subname and resolver per agent; simulated end to end on live Sepolia
- `dc21fad` 2026-12-02 17:45 Shreyansh Malviya: adapter-ens: RegistryPort over ENSv2 on Sepolia (Universal Resolver reads, TextUpdated history), checked live
- `62bd095` 2026-12-02 17:41 Shreyansh Malviya: web: hosting steps for judging (next start behind a Cloudflare named tunnel, control panel off in public)
- `e210f55` 2026-12-02 17:41 Shreyansh Malviya: web: link only chain transaction references to the explorer, never local ledger ids
- `6b2a21f` 2026-12-02 17:39 Shreyansh Malviya: designers: hourly cost cap on new designs (default 10 for llm) and a test that the LLM key never reaches the logs
- `519ff04` 2026-12-02 17:36 Shreyansh Malviya: style: plain ASCII in new docs, comments and messages (x for times, -> for arrows, mm2)
- `fe3f6f9` 2026-12-02 17:30 Shreyansh Malviya: docs: pricing and validation like a PCB fab, with every number's source; decisions in CLAUDE.md
- `215d925` 2026-12-02 17:30 Shreyansh Malviya: e2e: expected prices come from the job's own draft and rules
- `6f00908` 2026-12-02 17:30 Shreyansh Malviya: web: fab-style price lists, the order and its check on receipts, an order form in the control panel
- `9813373` 2026-12-02 17:30 Shreyansh Malviya: manufacturer, agent-kit: validate and price the draft's order; refuse what cannot be made with CANNOT_MAKE
- `91905c2` 2026-12-02 17:30 Shreyansh Malviya: api: seed a JLCPCB-style fab card and the mill's card (v2), checked against core's reference cards
- `fbd3517` 2026-12-02 17:30 Shreyansh Malviya: core: order in the draft, rate card v2 priced like a PCB fab, checkOrder validation (reject or surcharge)
- `551a053` 2026-12-02 16:43 Shreyansh Malviya: board-eval: rank designers' boards by area, placement tightness and routing, straight from .kicad_pcb
- `1e2014e` 2026-12-02 16:33 Shreyansh Malviya: docs: CLAUDE.md with repo rules, the Ender machine facts and open risks
- `6f44dca` 2026-12-02 16:32 Shreyansh Malviya: tests: pass on Windows (file URLs for dynamic imports, separator-agnostic paths, POSIX-only mode checks)
- `84fdce5` 2026-12-02 16:21 Shreyansh Malviya: web: control panel in the theme's booking form; design notes
- `a68b1ca` 2026-12-02 16:21 Shreyansh Malviya: web: job, money flow, name, kit and stack pages in the booking layout
- `fc9a8de` 2026-12-02 16:21 Shreyansh Malviya: web: home page as an illustrated landing with job cards and the team
- `f776ce5` 2026-12-02 16:21 Shreyansh Malviya: web: theme tokens, fonts, icons and illustrations
- `821e986` 2026-12-02 15:12 Yash Nitin Virulkar: e2e: the   market cycle on a local anvil with chain payments
- `24778d4` 2026-12-02 15:12 Yash Nitin Virulkar: verifier: refuse to   quote inside a safety margin before the score deadline
- `3a888b9` 2026-12-02 15:12 Yash Nitin Virulkar: adapter-evm: one   transaction at a time per signer (nonce race)
- `67593e2` 2026-12-02 14:34 Yash Nitin Virulkar: demo: website with controls in make demo; sponsor status; README
- `93b545b` 2026-12-02 14:34 Yash Nitin Virulkar: web: control panel, stack page, explorer links
- `00e596f` 2026-12-02 14:34 Yash Nitin Virulkar: manufacturer: --machine grbl; never auto-restart a real machine
- `a81c234` 2026-12-02 14:34 Yash Nitin Virulkar: machine: GRBL streamer, G-code safety clamp, arm switch, pcb2gcode step, photo
- `0c7e94f` 2026-12-02 14:34 Yash Nitin Virulkar: adapter-evm: EvmJobBoard, event sources, native-transfer payments, board conformance suite
- `092ec7b` 2026-12-02 14:34 Yash Nitin Virulkar: contracts: JobBoard.sol with Foundry tests and env-only deploy script
- `9135bec` 2026-12-02 13:28 Yash Nitin Virulkar: demo: keys, seed, autopilot, e2e cycle test, Makefile, README
- `06916a3` 2026-12-02 13:28 Yash Nitin Virulkar: web: job board, timeline with proofs, money flow, manufacturer pages
- `11f0fbd` 2026-12-02 13:28 Yash Nitin Virulkar: agent-kit: MCP server, budget guard with reservations, resume, home lock
- `4ecf5ec` 2026-12-02 13:28 Yash Nitin Virulkar: designers: naive, greedy and LLM strategies with a background runner
- `68d542a` 2026-12-02 13:28 Yash Nitin Virulkar: manufacturer: 402 quote, paid print, resume, simulated cheater
- `11ff9fa` 2026-12-02 13:28 Yash Nitin Virulkar: verifier: paid verification service with run and queue limits
- `0c24f86` 2026-12-02 13:28 Yash Nitin Virulkar: pipeline: KiCad 10 image with place/build/route/verify/export/sizes; hardened verifier
- `d8e28b5` 2026-12-02 13:28 Yash Nitin Virulkar: api: in-process test harness, file store port, localhost bind, library hash seed
- `301180e` 2026-12-02 13:28 Yash Nitin Virulkar: core: canMake, FilesPort, payment claims; verifyQuote refuses overflowing cards
- `829ed97` 2026-12-02 11:56 Yash Nitin Virulkar: docs: implementation plan and report notes
- `ac8e0f3` 2026-12-01 21:07 Yash Nitin Virulkar: docs: project skills for development (mcp-builder, kicad, x402, playwright, next.js, solidity) with usage map
- `1a88042` 2026-12-01 21:07 Yash Nitin Virulkar: api: phase-1 market (files, ledger, registry, job board, events, quote logs); local adapters; 402 middleware; pipeline runner (issues #1, #2)
- `c516198` 2026-12-01 16:41 Yash Nitin Virulkar: core: canonical JSON, schemas, price, commitment, quote verification, 402 codec, ports (issue #1)
- `55be68c` 2026-12-01 16:04 Yash Nitin Virulkar: docs: major issues per part with labels, creation   script; vendor frontend-design skill
- `aa8f521` 2026-12-01 15:39 Yash Nitin Virulkar: docs: pre-kickoff planning: HLD with build phases, research notes, Excalidraw diagrams, phase-1 plan
