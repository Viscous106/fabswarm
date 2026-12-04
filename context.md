# ETHGlobal Agentic Markets: session context

Written 2026-11-30 and last updated 2026-12-01 ~3pm IST, **both before hacking began** (kickoff is Thu 3 Dec 2026, 10:30pm IST).
This file holds research, decisions and the agreed design from the planning sessions. It contains no code. If the
submission repo lives here, keep this file and say in the README that it was written before kickoff (ETHGlobal asks
for pre-existing work to be disclosed).

---

## 0. Current status (2026-12-01, ~3pm IST; kickoff Thu 3 Dec, 10:30pm IST)

**Phase:** planning is finished. **No project code exists.** Everything below is in this folder (not yet a git repo).

| File | What it is |
|---|---|
| `docs/HLD.md` | High-level design v1.0: scope, **§1.1 build phases**, the cycle, money flow, ENS design, data formats, contract interface, components, deployment, threat model, scope tiers, demo script. Assumptions A1–A7 (§2.3) stand in for unanswered questions |
| `docs/research.md` | Verified technical facts from primary docs, package sources and live endpoints: Hedera x402 and EVM, ENSv2 on Sepolia, KiCad 10 / Freerouting / pcb2gcode, MCP SDK, prior art. Nothing in it was run yet |
| `docs/diagrams/` | 12 editable Excalidraw diagrams (00–11), each validated, plus PNG previews in `preview/`. `README.md` covers editing, the colour key, the tags and how to regenerate |
| `docs/diagrams/src/` | The Python generators: `xl.py`, `xl2.py`, one `dNN.py` per diagram, `render.py`, `validate.py`. Regenerate with `cd docs/diagrams/src && OUT=../ PYTHONPATH=. python3 dNN.py .` |
| `docs/superpowers/plans/2026-12-01-phase1-basic-app.md` | **Build plan for phase 1:** 18 tasks in two tracks (H = Python pipeline and designers, W = TypeScript core, API, verifier, manufacturer, agent kit, website), TDD steps, milestones M1/M2, five edge cases pinned to tests |

**Build phases (decided by Yash on 1 Dec; HLD §1.1)**
1. **Basic app, no chain.** The whole cycle runs on a local job board, a local ledger and a local registry inside one
   API, with a simulated manufacturer. **This is what gets built first.**
2. **Hedera.** The JobBoard contract and x402 payments replace the local job board and ledger.
3. **ENS.** ENS v2 records on Sepolia replace the local registry.
4. **Real machine.** pcb2gcode, clamps, the armed switch and the GRBL driver. Can run in parallel once the machine is
   measured.
5. **Partner-prize add-ons,** only after 1–4 work.

**How phases 2 and 3 stay simple:** code talks only to three ports in `packages/core` (`JobBoardPort`, `PaymentsPort`
with `PaymentVerifierPort`, and `RegistryPort`), and the local versions already use the final data shapes. Those are:
- keccak hashes and ABI commitments;
- tinybars;
- ENS-style record keys (`eth.fabswarm.*`);
- 402-shaped quotes with x402 v2 header names;
- versioned rate-card history.

**Diagrams.** 00–10 show the target after phase 3. Later-phase parts carry top-left tags: **PHASE 2** (Hedera),
**PHASE 3** (ENS) and **PHASE 4** (real machine). **Diagram 11** shows exactly what phase 1 builds. The pitch diagram is
**03** (the cheapest quote caught, the honest one paid).

**Decisions made**
- **The idea:**
  - an open PCB market;
  - designer agents compete on the smallest board that passes DRC;
  - manufacturer quotes must equal their own published rate card × the measured board;
  - the client agent refuses a cheater and pays the honest one.
- **Out of scope:** whether the circuit works.
- **The demo cheater must be the cheapest quote**, so the refusal proves "caught", not just "outbid". Example numbers:
  - the mill quotes 0.6764 HBAR and is honest;
  - the sim's own card gives 0.3882, but it quotes 0.54348 (×1.4).
- **Hedera stays the chain, but its published prizes don't fit us** (Most Profitable Agent needs outside revenue;
  Smartest DeFi Agent needs a DeFi action). So we aim at the finalist round and ENS. Prize add-ons wait for phase 5.
- **Working name in code: `fabswarm`**, until the real name is chosen; renaming is a search-and-replace. The diagrams say
  `<project>`.
- **No partner-prize work** until the core flow works.

**Still open (Yash)**
1. **Staking:** 0.0025 ETH, plus the teammate's own stake. Deadline to apply is Wed 2 Dec, 10:30pm IST. Not confirmed
   done.
2. **Classic track vs these pre-kickoff docs.**
   - Classic forbids pre-existing project-specific code, designs or assets.
   - Options:
     - (a) keep `docs/`, disclose it prominently, and ask in Discord;
     - (b) keep `docs/` out of the submission repo until kickoff;
     - (c) enter the Continuity track.
   - Ask the organisers before creating the repo.
   - **The plan says to write code only from kickoff.**
3. **Machine facts** (A1): process, minimum trace and spacing, minimum drill, maximum board size, layers, which copper
   side it cuts, minutes per board, and how it takes a job. Then update the HLD and regenerate the tagged diagrams.
4. **The machine PC** (A2): x86 or ARM, and whether it can stay online behind a tunnel through judging.
5. **Teammate:** confirmed and staked? Strongest skills? That decides the H/W track split.
6. **Project name** (this becomes `<name>.eth` and replaces `fabswarm`), **hosting** (A6), and **which LLM** the
   LLM-guided designer uses (A5).
7. **Execution method** for the plan: subagent-driven (recommended) or native.

**For a new agent picking this up (e.g. for design work)**
- **Read in this order:** this section → `docs/HLD.md` §1, §1.1, §6, §9, §11 → `docs/diagrams/preview/11-phase1-basic-app.png`
  and `03-quote-check-cheater-caught.png` → the phase-1 plan.
- **The HLD wins over this file** where they differ. Values marked (A#) are assumptions, not facts.
- **Website design is left to the builder** (HLD §17).
  - **Pages and their content are fixed** (HLD §11.8; plan W11):
    - `/` job board;
    - `/jobs/[id]` timeline with a proof and a copy-paste "verify it yourself" command for each step;
    - `/flow` money flow, where a refused quote shows as a red "REFUSED, no payment" row;
    - `/m/[name]` rules, rate card and rate-card history;
    - `/kit` install instructions.
  - **SIMULATED is always a red badge.**
- **Diagram changes:** edit `docs/diagrams/src/dNN.py`, regenerate, run `validate.py`, re-render the preview and look at
  it. Once a diagram is hand-edited in Excalidraw, the file becomes the source; don't regenerate it after that.
- **Git:** Yash runs every git command himself. Print the commands; never add a Claude attribution.

**Next steps, in order**
1. Stake; confirm the teammate; join Discord.
2. Settle the Classic-track question.
3. Measure the machine (A1/A2) and update the HLD.
4. Set up accounts and tools (section 7). Build the pipeline image early, because it's the biggest download.
5. At kickoff: start the phase-1 plan with W1 and H1 in parallel. Read the ENS and Uniswap rubrics, but add nothing for
   prizes until phase 1 works.

### Earlier notes kept for the record
- **1 Dec, from the live Hedera rubric:** the $15k is three prizes. Built on Hedera ($1,000) is Continuity-only. Most
  Profitable Agent and Smartest DeFi Agent ($7,000 each) have no track limit but don't fit our idea (details in
  section 1).
- **Changes from the 30 Nov design** (the HLD wins):
  - default budget 2 HBAR per board and 10 per day;
  - x402.org is the primary facilitator, Blocky402 the backup;
  - the verifier rebuilds the rules and checks pad geometry, with no network;
  - ENS on Sepolia is v2, using a `PermissionedResolver` and `TextUpdated` history;
  - the machine path assumed is GRBL, single-sided B.Cu, pcb2gcode, USB serial;
  - Hedera Agent Accounts don't exist for us.

---

## 1. The event

- **Page:** https://ethglobal.com/events/agenticmarkets (async, online)
- **Dates (IST):**
  - Apply deadline: Wed 2 Dec, 10:30pm.
  - Idea and team-formation sessions: Thu 3 Dec, 8:30pm, and Fri 4 Dec, 12:00am.
  - **Opening ceremony and hacking begin: Thu 3 Dec, 10:30pm.**
  - Project feedback session: Fri 4 Dec, 11:30pm.
  - **Submissions due: Sun 6 Dec, 10:30pm** (12:00pm EST). Late submissions are not accepted.
  - Week 2 (Mon 7 Dec): finalist live judging. Event ends Thu 10 Dec.
- **Our status:**
  - Yash is **accepted but not yet confirmed**.
  - Must stake **0.0025 ETH** to confirm. It was 0.005 ETH; the verified X post gave a 50% discount.
  - Networks: Ethereum, Optimism, Polygon, Arbitrum or Base.
  - Staking is done at https://ethglobal.com/events/agenticmarkets/apply?role=hacker. **Not done yet. Do it before kickoff.**
  - The stake is returned within about 4 weeks if a project is submitted.
- **Team:** 2 people (Yash plus teammate). Each member must be accepted and stake individually. Maximum 5.

### Prizes
- **Partner prizes:** Hedera $15,000 · Uniswap Foundation $5,000 · ENS $5,000 · Tachi $1,750.
  - On 30 Nov every partner page said "Prize details coming soon". **Re-read live on 1 Dec: Hedera and Tachi now
    have rubrics (below); ENS and Uniswap Foundation still say "coming soon".**
  - **Hedera ($15,000) is three prizes, and only one is Continuity-only:**

    | Prize | Pool | Track limit | Core requirement |
    |---|---|---|---|
    | Built on Hedera | $1,000 (split evenly) | **Continuity Track only** | A project that already existed on Hedera, with substantive new work, and a README separating old from new |
    | Most Profitable Agent | $7,000 (4k / 2k / 1k) | None stated | An agent with its own Hedera account that earns and spends. Revenue must come from counterparties **other than the builder**; payments from your own wallets don't count. Revenue and cost ledger visible on HashScan |
    | Smartest DeFi Agent | $7,000 (4k / 2k / 1k) | None stated | An AI agent that decides on and executes at least one DeFi action (trade, order, deposit, repayment, vote) on Hedera testnet or mainnet |

  - Hedera's own demo video limit is 5 minutes. ETHGlobal's is 2–4 minutes, so follow the shorter one.
  - **Tachi ($1,750), one prize:** "Best Agentic App on Bitcoin with Tachi" (1st 1,000 / 2nd 500 / 3rd 250). It requires
    deploying a smart contract with Tachi on **Bitcoin Signet** and showing a working end-to-end flow. Its example ideas
    include x402 on Tachi, an ERC-8004 agent marketplace and test-token escrow with an evaluator.
  - Not checked: the Project tab's track picker, because the test browser wasn't logged in.
  - Up to **3 partner prizes** can be chosen on the last step of the submission form. For each one we explain the
    integration and give feedback.
- **Finalist (top 10 teams):** amounts are **per person**.

  | Team size | Prize / person | Travel / person |
  |---|---|---|
  | Solo | 250 USDC | none |
  | 2 people | 250 USDC | 250 USDC |
  | 3–5 people | 1,000 USDC | 500 USDC |

  - Travel is a reimbursement toward one in-person ETHGlobal hackathon within 365 days. It is not cash.
  - Every finalist also gets a hoodie, $828 off ETHGlobal Plus and $10k in AWS credits. It is unclear whether the
    credits are per person or per team.
  - A real third teammate would raise the per-person prize from 250 to 1,000 USDC.
  - The "$50,000 in prizes" headline doesn't reconcile with this table. Don't rely on any guess about the pool.

### Rules that matter (from /info/details and /rules)
- **Tracks:**
  - Classic ("From Scratch"): no pre-existing project-specific code, designs or assets. Using them makes a project
    ineligible for partner prizes and the finalist round.
  - Continuity ("Extend Open Source" or "Ship a Feature"): existing code is allowed if documented. Partner
    eligibility may vary.
  - The Project tab still says "start from scratch", which contradicts the overview page.
- **Version control:** commit often. A single large commit is presumed disqualifying.
- **AI use:** say where and how AI was used (files, parts). AI must assist, not build the whole project. If we use
  spec-driven tooling, commit every spec, prompt and planning file.
- **Demo video: 2–4 minutes, at least 720p.** Uploads outside that range are rejected.
  - **No** speeding up, **no** text-to-speech or AI voiceover, **no** recording on a phone, **no** music with text
    in place of talking.
  - Cutting out waiting time is allowed.
  - The `hackathon-demo-video` skill uses Piper TTS and fast-forward. **Neither is allowed here.** Use a real voice
    and plain cuts.
- **Judging:**
  - Criteria: Technicality, Originality, Practicality, Usability (UI/UX/DX) and WOW.
  - The first round is async; the top ~20% go to live judging (7 minutes: a 4-minute demo, then 3 minutes of Q&A).
  - Partner judging is separate and async. Most prize money goes to projects that don't reach live judging.

---

## 2. How we got to the idea

1. **Rejected: an NFC/card solenoid lock** for access control or metro fares.
   - **It isn't agentic:** a human taps a card or phone.
   - **Prior art exists:** cronLock (ESP32 x402 locker), x4 Pay (ESP32 BLE tap-to-pay), ChainMachina (ENS for IoT
     plus x402), ChainGate and Partage lock.
   - **It doesn't work in practice:** credit-card EMV taps give tokenised data, not a stable identity, and metro fare
     systems are closed.
2. **Weighed next:** (a) a PCB-fab agent using the machine we already have, which has made PCBs, and (b) a
   TurtleBot (2D LiDAR plus camera) that buys things.
   - **TurtleBot dropped:**
     - No real vendors accept x402, so the market would be staged.
     - Nav2 tuning is risky and the motors only work indoors.
     - Prior art exists: MyZubster, Robot Task Protocol, RoboBazaar.
     - It is hard to answer "why a blockchain?".
3. **Chosen:** an open market for making PCBs. The problem is that **a client can't trust a manufacturer's price.**
   - The final scope: **we don't check whether the circuit works.** The client's own agent owns function (it writes
     the draft).
   - We provide the layer that designs, prices and prints.
   - Designs are judged by **DRC pass plus smallest board area**.
   - **Cut from scope:** payment released on a physical board test.
4. The teammate's input added:
   - **"Bring your own agent".** We ship a downloadable agent kit, and every proof is visible on our website.
   - **Drafts posted publicly**, so any designer agent can pick one up.

### What is genuinely different (vs Fabyn, Formicarium, Printly)
- **Fabyn:** x402 checkout on Base Sepolia with live printer progress. Its page returned 403, so this comes from
  search summaries.
- **Formicarium:** describes an on-chain auction, USDC escrow and ERC-8004 reputation. The chain isn't stated (the
  repo name suggests Arbitrum) and no deployment was found.
- **Printly:** x402 on X Layer, 0.05 USDT0 per 3D model. No contracts, and it hands off to an external print service.
- **None of them does PCBs.** None verifies quotes. None scores designs by machine.
- **Our differences:**
  1. **Verifiable quotes.** The price must equal the manufacturer's own ENS rate card applied to measured board
     features. An overcharger gets *caught*, not merely outbid.
  2. **A design contest checked by machine.** DRC plus a nets check plus area, deterministic and re-runnable by
     anyone. Commit-reveal stops copying.
  3. **Agents as economic actors.** The client agent holds a budget, compares quotes, refuses a cheater and pays.
     Designer agents pay verifier fees and earn bounties.
- "Unique" means "not found in shallow searches". The ETHGlobal showcase has thousands of projects. Scan it for
  "PCB", "quote" and "manufacturing" before relying on the claim.

---

## 3. Agreed design (30 Nov summary; superseded by docs/HLD.md where they differ)

**Pitch:** every number in a PCB deal (the design score, the price, the payments) can be recomputed by a stranger,
and agents act on that themselves. They pay, earn, and refuse to pay a cheater.

### Actors
| Actor | What it is | Who runs it |
|---|---|---|
| Human | Needs a board; funds the agent once and sets budget rules | Anyone |
| Client agent | Any LLM (Claude/GPT/Cursor) with our **agent kit** | Human's machine |
| Designer agents | Lay out boards for bounties | Anyone; we run 3 for the demo |
| Verifier | Checks and scores layouts; anyone can reproduce it | Us (Docker) |
| Manufacturer agents | Quote, take payment, print | Our real machine plus 1 **labelled simulated** manufacturer with a cheat mode |
| JobBoard contract | Bounty, commit-reveal, scores, payout, print log | Hedera testnet |
| ENS | Identity, machine rules, rate cards, endpoints | Sepolia |
| Website + API | Job board, files, proofs, money flow | Us |

### Client side
1. **Setup:**
   - `npx <kit> init` creates the agent's Hedera wallet and writes the budget rules, e.g. max 20 HBAR per board, max
     50 HBAR per day, only manufacturers under `<brand>.eth`, ask the human only if over budget.
   - It prints the MCP setup for the agent app.
   - The human funds the wallet once.
   - `doctor` checks the wallet, API, ENS, payment service and rules.
2. **The draft:**
   - The human asks for a board.
   - The agent writes a **JSON netlist draft** (parts with footprints from our fixed library, plus nets).
3. **Posting the job:**
   - The agent reads ENS and picks eligible manufacturers. The job's rules are the **strictest** of their rules, so
     any of them can print the winner.
   - `post_draft` uploads the draft and calls `postJob(draftHash, rulesHash, deadlines)` with a locked bounty.
     **Payment ①.**
4. **Quotes:** after the winner is chosen, `get_quotes` hits each manufacturer's `/print`, which answers "402: pay N"
   with a breakdown and the hash of the rate card used.
5. **Checking the quotes:** the agent **recomputes N** from the ENS rate card and the winning layout's features.
   - Mismatch: **refuse** and log the reason. This is the demo moment.
   - Cheapest valid quote within budget: `pay_and_print` via x402. **Payment ②.**
6. **Over budget:** if nothing valid fits, the agent stops and asks the human.

### Server side
- **Designer agents:**
  - `list_open_jobs`.
  - Placement (3 demo strategies: LLM-guided, greedy compact, naive), then **Freerouting** for routing.
  - Verify locally for free (Docker).
  - **Commit** `hash(layout, designer, salt)` before the deadline, **reveal** after.
  - Pay the x402 fee for the official check. **Payment ③.**
- **Verifier** (pinned Docker image; its image ID is published in ENS). For each revealed layout it checks:
  1. Parts match the draft exactly.
  2. Nets match, with no extras.
  3. Zero unconnected items.
  4. `kicad-cli pcb drc` against the job rules gives zero errors.
  5. It measures area in mm², drill count and layers. These are the pricing features.
  6. It writes a canonical JSON report, hashes and signs it, then calls
     `postScore(jobId, designer, reportHash, pass, area)`.
- **JobBoard contract (Solidity on Hedera EVM):**
  - `postJob` (payable), `commit`, `reveal`, `postScore` (verifier only).
  - `finalize`: the smallest passing area wins, and the bounty is paid automatically. **Payment ④.**
  - `refund` if no layout is valid.
  - `markPrinting(jobId, paymentRef)` and `markDone(jobId, photoHash)`.
- **Manufacturer agent** (on the machine's computer):
  - ENS records on `mill.<brand>.eth`:
    - `pcb.rules` = `{minTrace, minClearance, minDrill, maxW, maxH, layers}`
    - `pcb.ratecard` = `{base, perCm2, perDrill, perLayer}` in HBAR, priced in integer tinybars
    - `pcb.endpoint`
    - Hedera payout address.
  - Its x402 `/print` endpoint charges `base + perCm2×area + perDrill×drills + …`.
  - After payment: `markPrinting`, then Gerber → toolpath with **safety clamps** (bounds, depth, feed), then the
    machine, then a webcam photo and `markDone`.
  - The simulated manufacturer is the same code with `--simulate --cheat 1.4`, labelled "simulated" everywhere.
- **API + website:**
  - The API (Node) stores files with hashes on-chain and indexes contract events from Hedera's public transaction
    history service.
  - Pages:
    - Job board.
    - Job timeline with a "verify it yourself" command for each step.
    - **Money-flow panel** (from → to, the reason, a transaction link).
    - Machine pages (live ENS records).
    - Agent kit download.

### Proofs and the trust that remains
| Claim | Evidence | Check | Remaining trust |
|---|---|---|---|
| Draft unchanged | `draftHash` on-chain | Hash the downloaded draft | None |
| Bounty real | Contract balance | HashScan | None |
| No copying | Commit before reveal | Compare hashes | None |
| Layout valid, area correct | Signed report plus hash on-chain | `docker run verifier …` gives the same hash | Verifier posts scores; no on-chain dispute yet |
| Rules from the machines | `rulesHash` vs ENS | Read ENS and hash | None |
| Winner is the smallest valid | `finalize` logic | Read the scores | Depends on the verifier |
| Quote fair | Rate-card hash plus report features | Recompute | Rate card can change, but publicly |
| Payment is for this job | `markPrinting(jobId, paymentRef)` | Match transaction to job | Manufacturer's own statement |
| Printed well | Photo hash | Look at it | **Out of scope** |
| Agent kept to budget | Kit rules plus payment history | Sum the payments | Kit-enforced, unless Hedera Agent Accounts can enforce it on-chain |

### Final architecture
```
 HUMAN ── funds once + sets budget rules
   │
   ▼
 ┌──────────────────┐   MCP    ┌─────────────────────────────────────────┐
 │ CLIENT AGENT      │◄───────►│ AGENT KIT (npm): wallet, budget rules,   │
 │ (Claude/GPT/...)  │         │ post_draft · get_quotes · verify_quote · │
 └──────────────────┘         │ pay_and_print · status · doctor          │
                              └───────┬─────────────────┬────────────────┘
 ┌──────────────────┐   MCP           │ HTTP            │ x402 pay ②
 │ DESIGNER AGENTS ×N│◄──────────────►│                 ▼
 │ placement + Free- │                │     ┌────────────────────────────┐
 │ routing, local    │──x402 fee ③──┐ │     │ MANUFACTURER AGENTS         │
 │ verifier (free)   │              │ │     │ real: quote 402 → toolpath  │
 └────────┬─────────┘              │ │     │  → MACHINE  (+ webcam)       │
          │ commit/reveal          ▼ ▼     │ simulated: same code, cheat │
          │               ┌──────────────────┐  └──────┬──────────────────┘
          │               │ API + FILE STORE │         │ markPrinting/Done
          │               │ + VERIFIER       │         │
          │               │ (Docker: kicad-  │         │
          │               │ cli DRC, nets,   │         │
          │               │ area, features)  │         │
          │               └───────┬──────────┘         │
          ▼                       ▼ postScore          ▼
 ┌────────────────────────────────────────────────────────────────────┐
 │ HEDERA TESTNET   JobBoard contract: bounty ① · commit/reveal ·      │
 │                  scores · finalize → payout ④ · refund · print log  │
 │                  x402 payments ②③ (payment service settles)         │
 └────────────────────────────────────────────────────────────────────┘
 ┌────────────────────────────────────────────────────────────────────┐
 │ ENS (SEPOLIA)    mill.<brand>.eth / sim.<brand>.eth: rules,        │
 │                  rate card, endpoint, payout address                │
 │                  verifier.<brand>.eth: docker image ID, signing key │
 └────────────────────────────────────────────────────────────────────┘
          ▲ reads everything
 ┌────────────────────────────────────────────────────────────────────┐
 │ WEBSITE: job board · job timeline + "verify it yourself" ·          │
 │          money-flow panel · machine pages · agent kit download      │
 └────────────────────────────────────────────────────────────────────┘
```

### Calls made by Claude (open to override)
- The orchestrator is the client's own agent. Function is its responsibility.
- The human funds the agent once and sets rules; the agent asks only when over budget.
- Currency is HBAR. An HTS stablecoin can come later.
- Draft = small JSON netlist limited to a fixed footprint library, not free-form KiCad schematics.
- Designers only choose placement; Freerouting routes.
- The verifier is reproducible, not trustless, and we say so plainly.
- Files live on our server with hashes on-chain. No IPFS.
- The agent kit is an MCP server plus one instruction file.
- Sponsors: **Hedera** (contract plus x402) and **ENS** (identity, rules, rate cards). The third slot is open.
  **Update 1 Dec: the Hedera pick is not safe.** The published rubric has no "best use of Hedera" prize. Its two big
  prizes are for a self-funding agent and a DeFi agent, and our design fits neither cleanly (see "Prizes" in section 1).
- Out of scope, to be listed as future work: whether the board works, print-quality disputes, reputation and
  slashing, milestone payments, royalties.

### Video moment (for the 2–4 minute demo)
1. The human types the need once.
2. Agents post the job, compete and get paid, with about 5 payments on the money-flow panel.
3. The **client agent refuses the cheating manufacturer** on screen.
4. It pays the honest one, and the real machine starts.

---

## 4. Sponsor and tech facts gathered
- **Hedera x402:**
  - The `exact` scheme pays HBAR or HTS tokens.
  - Package `@x402/hedera` (in the x402 repo under `typescript/packages/mechanisms/hedera`).
  - Spec: `x402-foundation/x402/specs/schemes/exact/scheme_exact_hedera.md`.
  - Facilitator: Blocky402 (https://blocky402.com/).
  - Docs: https://docs.hedera.com/solutions/ai/x402. The docs page doesn't mention USDC or testnet.
  - x402 is stateless and per-request, with no subscriptions.
  - Hedera also has an Agent Kit, and a blog mentions "Agent Accounts" (on-chain spending limits). Not verified.
  - That docs page carried embedded "agent instructions" text, which we ignored.
- **ENS:**
  - Agent and device naming. ERC-8004 lists an ENS name as an agent endpoint (https://ens.domains/blog/post/ens-ai-agent-erc8004).
  - Prior ENS-prize winners include AgentIndex, Skillname and Daemonium.
  - Policy stored in ENS text records already exists (allowance.eth, Agent Vault), so don't pitch that as new.
- **Uniswap:**
  - The AI skills and trading tools are a swap layer (uniswap-trading, uniswap-viem, uniswap-driver,
    uniswap-trading-tools).
  - There is no checkout product.
  - A "pay in any token" angle overlaps uniswapx402arc.
- **Tachi:**
  - "Bitcoin's agentic execution layer". Docs at https://docs.tachibtc.com.
  - SDK `@tachibtc/tachi-sdk-ts`, regtest `https://rpc-regtest.tachibtc.com`, signet `https://rpc-signet.tachibtc.com`.
  - On 30 Nov: no payment or 402 API found in the docs. **Superseded on 1 Dec:** the published rubric lists x402 on
    Tachi (paid with a test ERC-20) as an example. Still a low prize that means moving the contract to Bitcoin Signet.
- **Machine-limit references:** Bantam documents a 6 mil (0.15 mm) minimum trace. The Purdue guide gives Voltera
  0.2 mm minimum clearance, ≥0.4 mm recommended trace width, and difficult vias.
- **ERC-8004 caveat:** an empirical study (arXiv 2606.26028) found most registrations are placeholders and the
  registry not yet usable as a trust signal.

---

## 5. Open questions (need answers)
The HLD (`docs/HLD.md` section 2.3) filled several of these with assumptions A1–A7 so the design could be finished.
Those are placeholders, not answers.
1. **Machine** (HLD assumes a GRBL desktop mill, single-sided, 0.40 mm track/clearance, 0.80 mm drill, 100 × 75 mm):
   - Process: milling, ink or etching?
   - Minimum trace and spacing, minimum drill, maximum board size, one or two layers, minutes per board.
   - These become `pcb.rules`, the rate card and the demo board.
2. Third partner prize: Uniswap, Tachi or none?
3. Third teammate? It changes the finalist payout a lot.
4. The brand or ENS parent name.
5. Who builds what: hardware and toolpath vs agents, chain and web.

## 6. Verify first at kickoff (the design depends on them)
Status on 1 Dec: researched in `docs/research.md` from docs and live endpoint reads, **nothing executed**. Each item
below still needs a smoke test.
- `@x402/hedera` 2.32.0 and the x402.org facilitator working on **Hedera testnet**, with an HBAR price and a custom
  deterministic `extra`. (Researched: the facilitator's `/supported` responded; no payment was made.)
- HBAR units on Hedera's EVM: contracts see **tinybars (8 decimals)** while JSON-RPC uses 18-decimal values.
  (Researched and documented in `research.md`, not tested with a deployed contract.)
- `kicad-cli pcb drc --schematic-parity`: **answered**, it is a silent no-op without a `.kicad_sch`, so we write our own
  nets check. Still to confirm on the real image: KiCad 10 `export stats` output and the definition of `layers`.
- Freerouting running headless from a script (KiCad → DSN → route → import). The native `freerouting-cli` 2.6.0 binary
  and its flags are documented; not run.
- ENS on Sepolia (v2): deploy the resolver, register the name (MockUSDC fee, 60 s commit wait), write text records and
  the coin type 2147483944 address through the DNS-encoded-name setters. Documented; not run.
- Hedera Agent Accounts: **answered**, not available (early-access form only). The budget is enforced in the kit.
- Read every partner rubric once published, then adjust which sponsors we pick.

## 7. Before kickoff (allowed now)
- [ ] **Stake 0.0025 ETH** (Yash) and the teammate's stake, if they are accepted.
- [ ] Join Discord and the team; add the teammate via the Team page invite link.
- [ ] Accounts only, no project code: Hedera testnet account plus faucet, Sepolia ETH, ENS name on Sepolia, KiCad
      plus kicad-cli installed, Freerouting downloaded, Docker/Podman working.
- [ ] Measure the machine's limits (section 5.1).
- [ ] Write down the AI-use disclosure policy we'll follow (which parts Claude Code helps with).
- [ ] Do **not** write project code, designs or assets before Thu 3 Dec, 10:30pm IST.
  - **Already breached in spirit on 1 Dec:** `docs/HLD.md` and `docs/diagrams/` are designs. See section 0 for the
    options. No project code has been written.

## 8. Session tooling notes
- **Browser:** the ETHGlobal pages were read with Playwright over CDP from a throwaway Chrome on Hyprland workspace 5.
  - Profile and scripts are in the Claude scratchpad.
  - `playwright-core` was installed there with `--cache` pointed at the scratchpad, because npm's cache is read-only
    in the sandbox.
- **Cloudflare:** ethglobal.com shows a bot check, and the user passed it by hand. Loading pages less than ~8 s apart
  brings the check back.
- The submission form and track picker were not visible: the Project tab is locked until staking.

---

## 9. Session log

### 2026-11-30: planning session
- Read the event pages, rules, prizes and partner pages (section 1).
- Rejected the NFC lock and the TurtleBot; chose the verifiable PCB market with the teammate's "bring your own agent"
  and public-drafts ideas (section 2).
- Agreed the design and wrote it into section 3 of this file.
- Gathered sponsor facts (section 4) and listed the open questions and the smoke tests (sections 5 and 6).

### 2026-12-01: HLD, research and diagrams
- **Research:** research agents read primary docs, package sources and live endpoints; the result is
  `docs/research.md`. Findings that changed the design:
  - Hedera spend controls block HBAR by default, so the kit must allow it explicitly.
  - A custom `extra` in the 402 response must be deterministic or the paid retry fails.
  - Sepolia runs ENSv2, so the resolver must be deployed and custom record keys namespaced.
  - `--schematic-parity` is a silent no-op, so we check nets ourselves.
  - Hedera Agent Accounts are not available.
  - Prior art to position against: AgentRouter, Tally and the budget-capped MCP wallets (end of `research.md`).
- **HLD:** wrote `docs/HLD.md` v1.0 with 18 sections, Mermaid sketches and assumptions A1–A7 (changes from the 30 Nov
  design are listed in section 0).
- **Diagrams:** generated 9 of 11 Excalidraw files and previews into `docs/diagrams/` (the method is in its README).
  04-money-flow and 09-deployment are missing.
- **Left undone:** staking, the Classic-track question, the machine measurements, the third sponsor.
- Nothing has been committed from this session. Yash commits and pushes himself.
- **Rubric re-check (later on 1 Dec):** re-read the prize pages live through Playwright. Hedera and Tachi now publish
  rubrics; ENS and Uniswap Foundation still say "coming soon". Hedera's $15,000 is three prizes and only the $1,000 one
  is Continuity-only, but the two $7,000 prizes don't fit our design (section 0). The Project tab track picker was not
  seen because the test browser wasn't logged in.
