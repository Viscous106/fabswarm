# HLD: Verifiable PCB market for agents (working name `<project>`)

| | |
|---|---|
| Event | ETHGlobal Agentic Markets (async), Classic track. Hacking runs Thu 3 Dec 2026, 10:30pm IST to Sun 6 Dec, 10:30pm IST |
| Team | 2 |
| Version | 1.0, 2026-12-01. **Written before kickoff; disclose it in the README.** No code exists yet. |
| Companion docs | `context.md` (why and how we chose this), `docs/research.md` (verified technical facts with sources) |
| Placeholders | `<project>` = name not chosen yet. Values marked **(A#)** are assumptions from section 2.3; change them there |

---

## Diagrams

Every part of the design has an editable [Excalidraw](https://excalidraw.com) source in [`diagrams/`](diagrams/).
- The `.excalidraw` file is the source of truth.
- The PNG in [`diagrams/preview/`](diagrams/preview/) is an approximate preview (plain font, no Excalidraw
  styling).
- See [`diagrams/README.md`](diagrams/README.md) to edit, save and export.

| # | Diagram | Source | Preview | Section |
| --- | --- | --- | --- | --- |
| 00 | System overview: every component on one page | [`00-system-overview.excalidraw`](diagrams/00-system-overview.excalidraw) | [png](diagrams/preview/00-system-overview.png) | §4, §5, §12 |
| 01 | The job cycle, numbered steps from need to milled board | [`01-job-cycle.excalidraw`](diagrams/01-job-cycle.excalidraw) | [png](diagrams/preview/01-job-cycle.png) | §6.2–6.8 |
| 02 | Design contest and the verifier pipeline | [`02-design-contest-and-verifier.excalidraw`](diagrams/02-design-contest-and-verifier.excalidraw) | [png](diagrams/preview/02-design-contest-and-verifier.png) | §6.3, §6.4, §11.3, §11.4 |
| 03 | Quote check: the cheapest quote caught, the honest one paid | [`03-quote-check-cheater-caught.excalidraw`](diagrams/03-quote-check-cheater-caught.excalidraw) | [png](diagrams/preview/03-quote-check-cheater-caught.png) | §6.6, §9.4 |
| 04 | Money flow: ①–④, the refusal, the refund | [`04-money-flow.excalidraw`](diagrams/04-money-flow.excalidraw) | [png](diagrams/preview/04-money-flow.png) | §7 |
| 05 | ENS naming layer: names, records, rate-card history | [`05-ens-naming-layer.excalidraw`](diagrams/05-ens-naming-layer.excalidraw) | [png](diagrams/preview/05-ens-naming-layer.png) | §8 |
| 06 | Chain layer: JobBoard, events, mirror node, indexer | [`06-chain-layer.excalidraw`](diagrams/06-chain-layer.excalidraw) | [png](diagrams/preview/06-chain-layer.png) | §11.2, §11.7 |
| 07 | Job states and failure behaviour | [`07-job-states-and-failures.excalidraw`](diagrams/07-job-states-and-failures.excalidraw) | [png](diagrams/preview/07-job-states-and-failures.png) | §6.9 |
| 08 | Trust boundaries, keys and threats | [`08-trust-boundaries-and-keys.excalidraw`](diagrams/08-trust-boundaries-and-keys.excalidraw) | [png](diagrams/preview/08-trust-boundaries-and-keys.png) | §10, §12, §14 |
| 09 | Deployment: hosts, tunnels, Vercel, chains | [`09-deployment.excalidraw`](diagrams/09-deployment.excalidraw) | [png](diagrams/preview/09-deployment.png) | §12 |
| 10 | Agent kit: install, account, tools, budget rules | [`10-agent-kit.excalidraw`](diagrams/10-agent-kit.excalidraw) | [png](diagrams/preview/10-agent-kit.png) | §6.1, §11.6 |
| 11 | **Phase 1, the basic app:** local job board, ledger and registry, and what swaps in later | [`11-phase1-basic-app.excalidraw`](diagrams/11-phase1-basic-app.excalidraw) | [png](diagrams/preview/11-phase1-basic-app.png) | §1.1 |

**Phase tags:** diagrams 00–10 show the target after phase 3. Parts that arrive later carry a tag:
- **PHASE 2:** Hedera.
- **PHASE 3:** ENS.
- **PHASE 4:** the real machine.

Diagram 11 shows what is actually built first.

The Mermaid diagrams below stay as text summaries. If a Mermaid diagram and an Excalidraw diagram disagree, that's a
defect: fix both.

---

## 1. Summary

A client's AI agent posts what a PCB must contain, together with a bounty. Designer agents compete to lay it out,
and the **smallest board that passes the design-rule check wins**. Manufacturer agents then quote over x402, and
**each quote must equal the manufacturer's own rate card published in ENS, applied to the measured board**. The
client agent recomputes every quote, **refuses a cheater** and pays the honest one. Then our real machine makes the
board.

Every number in the deal can be recomputed by a stranger:
- the design score;
- the price;
- the payments.

**Pitch:** *nobody has to trust the manufacturer's price, and the agents enforce that themselves.*

**Stack** (these are the build's own technology choices; aiming at partner prizes is an add-on decided later, see §15):
- **Hedera:** JobBoard contract, x402 payments, mirror node. **Phase 2**, not in the basic app.
- **ENS v2 on Sepolia:** agent identity, machine rules, rate cards with an on-chain change history, agent endpoints.
  **Phase 3.**

### 1.1 Build phases (decided 2026-12-01 by Yash: basic app first, Hedera after)

| Phase | What works at the end | Swaps in |
|---|---|---|
| **1. Basic app** | **The whole cycle, with no chain.** Draft → designers → verifier → winner → quotes → refuse the cheater → pay → simulated print, all visible on the website and usable from the agent kit. Money moves on a **local ledger**, the job rules are enforced by a **local job board**, and names and records come from a **local registry** | — |
| **2. Hedera** | The bounty, commit-reveal, scores and print log on the JobBoard contract; payments ② ③ over x402 | `JobBoardPort` → Hedera contract; `PaymentsPort` → x402 |
| **3. ENS** | Names, rules, rate cards and rate-card history read from ENS v2 on Sepolia | `RegistryPort` → ENS |
| **4. Real machine** | The mill makes the board (pcb2gcode, clamps, armed switch, GRBL). Can run in parallel once A1 is measured | Manufacturer's fabrication driver |
| **5. Add-ons** | Partner-prize extras (§15), only after 1–4 work | — |

**The rule that makes phases 2 and 3 swaps, not rewrites:**
- Application code talks to three **ports** defined in `packages/core`: `JobBoardPort`, `PaymentsPort` and
  `RegistryPort`.
- Only adapter files import chain libraries.
- The local adapters keep the final data shapes:
  - keccak256 hashes and ABI-encoded commitments;
  - tinybar amounts;
  - ENS-style record keys (`eth.<project>.pcb.ratecard`…);
  - 402-shaped quotes;
  - versioned rate-card history.

The diagrams show the target after phase 3. In phase 1, read "JobBoard (Hedera)" as the local job board, "x402" as
the local ledger, and "ENS" as the local registry.

---

## 2. Scope

### 2.1 Goals
1. **One complete job, end to end on real testnets,** ending with our **real machine** making the winning board, filmed
   as the *same* on-chain job **(A3)**.
2. **Every claim on the website comes with proof:** a hash, a transaction link or a command to re-run.
3. **Any MCP-capable agent can join,** as client or designer, by installing our **agent kit**.
4. **The demo moment:** the client agent refuses a manufacturer whose quote is the *cheapest on offer* but doesn't
   match its own rate card, then pays the honest one.

### 2.2 Non-goals and anti-goals
- **Non-goals:**
  - whether the circuit works (the client agent owns that);
  - print-quality disputes, slashing, reputation;
  - general PCB design by LLM (designers choose placement; Freerouting routes);
  - bolting on a feature only to qualify for a partner prize;
  - mainnet, real money, fiat.
- **Anti-goals:** these would make it a failure even if it runs.
  - A hard-coded or staged value in the demo path.
  - Calling it "decentralized" while we run every participant. The simulated manufacturer is labelled
    **SIMULATED** everywhere.
  - Claiming trust we don't remove. Section 10 lists what remains.

### 2.3 Assumptions (open items, filled so the work can start; correct any of these)
| # | Assumption | If wrong, what changes |
|---|---|---|
| A1 | **Machine:** a desktop CNC mill (GRBL, e.g. a 3018-class machine) doing isolation routing on **single-sided** copper-clad board, cutting the **bottom copper (B.Cu)**. Min track 0.40 mm, min clearance 0.40 mm, min drill 0.80 mm, edge clearance 1.0 mm, max board 100 × 75 mm, ~30 min per small board, G-code streamed over **USB serial** | The rules values; the toolpath stage (pcb2gcode vs another tool); the machine driver |
| A2 | **Machine PC:** an x86 laptop next to the machine, running Docker, exposed publicly with **Cloudflare Tunnel** through judging (to ~10 Dec) | ARM needs a separate export path, since the KiCad image is amd64 only. No public URL means another way to receive `/print` |
| A3 | **Final video:** the same on-chain job runs from post to print. Machine rehearsals on Day 2 use test jobs | If filmed separately, disclose that in the video |
| A4 | **Two tracks** (section 12): **H** hardware and Python (pipeline, library, designers, machine) and **W** web3 and web (contract, core, kit, verifier service, API, ENS, site). Who takes which is open | Must-tier scope |
| A5 | **LLM-guided designer** through an OpenAI-compatible endpoint (e.g. OpenRouter; model set by env). **Demo client app: Claude Code** | Configuration only |
| A6 | **Hosting:** one x86 Docker host (a laptop or VM) runs the API, verifier, designers and simulated manufacturer behind Cloudflare Tunnel. The website goes on Vercel. It can be the same machine as A2 | Deployment section only |
| A7 | **Currency: HBAR.** x402 prices are written as `{amount, asset: "0.0.0"}` in tinybars | Moving to USDC means token association everywhere |

---

## 3. Approaches considered
| | Approach | Verdict |
|---|---|---|
| A | **Checkout:** fixed or estimated price via x402, then print | Rejected. Already built (Fabyn, Printly, cronLock); nothing can be verified; the agent is just a payer |
| B | **Auction plus reputation** | Rejected. Already built (Formicarium, AgentRouter). An overcharger is at best *outbid*, never *caught* |
| C | **Verifiable quotes plus a design contest checked by machine** | **Chosen.** A gap we found (see `context.md`), and it makes the agent's refusal meaningful |

Also dropped:
- **An ML price model:** no data, and it can't verify private costs.
- **Payment released on a physical board test:** no test rig, and function is out of scope.

---

## 4. System context

```mermaid
flowchart LR
  H([Human]) -- "need + budget (once)" --> CA[Client agent<br/>any LLM + agent kit]
  CA -- "post job + bounty ①" --> JB[(JobBoard contract<br/>Hedera testnet)]
  DA[Designer agents ×N] -- "commit / reveal" --> JB
  DA -- "x402 fee ③" --> V[Verifier]
  V -- "postScore" --> JB
  JB -- "bounty payout ④" --> DA
  CA -- "x402 quote → verify → pay ②" --> M1[Manufacturer: real mill]
  CA -. "x402 quote → REFUSED" .-> M2[Manufacturer: SIMULATED, cheat mode]
  M1 -- "markPrinting / markDone" --> JB
  M1 --> MC[[CNC machine]]
  ENS[(ENS v2 · Sepolia<br/>rules · rate cards · endpoints)] -. "read live" .-> CA & DA & V & M1 & WEB
  API[API + indexer + file store] <--> CA & DA & V & M1
  JB -. "events via mirror node" .-> API --> WEB[Website]
```

---

## 5. Actors and responsibilities
| Actor | Runs on | Identity | Money in / out |
|---|---|---|---|
| Human | Anywhere | — | Funds the client agent once |
| Client agent | User's machine (Claude Code / Desktop / Cursor plus the kit over MCP) | Hedera ECDSA account (`0.0.x` + EVM alias) | Pays ① bounty and ② print |
| Designer agents (3 demo, anyone can join) | Host (A6) | Hedera account; `d1/d2/d3.<project>.eth` | Pays ③ verification, earns ④ bounty |
| Verifier | Host (A6), pinned Docker image | `verifier.<project>.eth` plus signing key | Earns ③ |
| Real manufacturer | Machine PC (A2) | `mill.<project>.eth` | Earns ② |
| Simulated manufacturer | Host (A6) | `sim.<project>.eth`, marked SIMULATED | Gets refused |
| JobBoard contract | Hedera testnet | — | Holds ①, pays ④ or refunds |
| API, indexer, website | Host plus Vercel | `<project>.eth` | — |

---

## 6. The cycle

### 6.1 Setup (once per participant)
- **Kit install:** `claude mcp add --env HEDERA_ACCOUNT_ID=… --env HEDERA_PRIVATE_KEY=… --transport stdio <project> -- npx -y <project>-agent-kit`
  (or the Desktop/Cursor JSON).
- **Account.** Creating a `0.0.x` account needs a funded payer, so `kit init` offers two paths:
  - **(a) Import (recommended):** an ECDSA testnet account made at portal.hedera.com.
  - **(b) Generate:**
    1. Make a new key.
    2. The human funds its EVM address from the faucet, which creates a hollow account.
    3. The kit looks up the `0.0.x` id on the mirror node.
    4. It **completes** the account with one self-paid transaction.
- **Budget policy** (default, editable): `{maxPerBoard: 2 HBAR, maxPerDay: 10 HBAR, maxBounty: 5 HBAR, askHumanAbove: maxPerBoard}`.
- **`doctor`** checks:
  - the balance, and that the account is complete;
  - Hashio and the mirror node;
  - the x402 facilitator `/supported`;
  - Sepolia ENS reads;
  - API health.
- **Operators** run `scripts/ens-setup.ts` once (names and records, section 8), deploy JobBoard, and fund the agent
  accounts.

### 6.2 Post a job (client agent)
1. **Draft.** The human states a need. The agent writes the **draft** (9.1), using footprints only from our pinned
   library.
2. **Find manufacturers.** Read `eth.<project>.manufacturers` on `<project>.eth` (a JSON list of names), then each
   name's `rules`.
3. **Job rules** = the strictest of them, plus the draft `limits`:
   - the max of the minimums;
   - the min of the maximums;
   - the min of the layer counts.

   These are the **only** rules the verifier uses. `rulesHash = keccak256(canonical(rules))`.
4. **Upload.** `POST /files` uploads the draft and the rules (content-addressed).
5. **On-chain.** Call `postJob(draftHash, rulesHash, commitDl, revealDl, scoreDl)` with `value = bounty`. **① client → contract.**

### 6.3 Design (designer agents)
1. **Find work.** `list_open_jobs`, then fetch the draft and rules, then check both hashes against the chain.
2. **Lay out.** Choose a placement (strategy, 11.4), then `build`, then `route`, then **`verify` locally for free**
   with the same image as the official verifier. Iterate to shrink the area.
3. **Commit.** Before `commitDl`: `commit(jobId, keccak256(abi.encode(jobId, designer, layoutHash, salt)))`.
4. **Reveal.** Between `commitDl` and `revealDl`: `POST /files` (the layout), then `reveal(jobId, layoutHash, salt)`.
5. **Official check.** `POST /verify {jobId, designer}` over x402. **③ designer → verifier.**

### 6.4 Verify (verifier)
1. **Check the inputs.**
   - The layout hash equals the on-chain reveal.
   - The draft and rules hashes equal the job's.
   - The designer revealed and hasn't been scored yet.
2. **Neutralise the upload.**
   - Copy only the `.kicad_pcb` into a clean directory.
   - Regenerate the design settings and `.kicad_dru` from `rules.json`. Anything the designer supplied is ignored.
3. **Check:**
   - **parts:** refs and footprint names equal the draft;
   - **footprint geometry:** each footprint's pads (shape, size, drill, relative position) equal the pinned library;
   - **nets:** every pad's net equals the draft, with no extra connections;
   - **DRC:** 0 error-severity violations and 0 unconnected items (gated on the JSON, not the exit code);
   - **outline:** valid, and fits `maxWidth`/`maxHeight`;
   - **layers:** copper layers carrying tracks ≤ `rules.layers`.
4. **Measure** `features = {areaMm2, width, height, holes, layers}`.
5. **Report.** Write the canonical report (9.3) with `--image <digest from ENS>`, then `reportHash = keccak256(bytes)`.
   Sign it, store it at `/reports/<hash>`, and call `postScore(jobId, designer, pass, areaMm2, reportHash)`.

### 6.5 Pick the winner (contract)
- After `scoreDl`, anyone calls `finalize(jobId)`.
- The winner is the smallest `areaMm2` among passes. Ties go to the earlier reveal.
- `call{value:}` pays the bounty. **④ contract → designer.**
- If nothing passed, `refund(jobId)` returns the bounty to the client.

### 6.6 Buy the print (client agent ↔ manufacturers)
1. **Request quotes.** `get_quotes(jobId)` sends an unpaid `POST /print {jobId}` to each manufacturer's
   `agent-endpoint[web]`. Each replies **402** with:
   - `amount` (tinybars);
   - `payTo` (`0.0.x`);
   - a deterministic `extra`: `{jobId, layoutHash, reportHash, rateCardHash, rateCardBlock, breakdown}`.
2. **`verify_quote`** checks:
   1. `layoutHash` and `reportHash` equal the winner's on-chain values. Re-hash the fetched report.
   2. The rate card at `rateCardBlock` (from the resolver's `TextUpdated` logs) hashes to `rateCardHash` **and is the
      current card**.
   3. `amount == price(rateCard, features)` (9.4).
   4. `payTo` == the ENS `eth.<project>.hedera-account`.
   5. The job rules satisfy the manufacturer's rules.
3. **Outcomes.**
   - **SIMULATED manufacturer:**
     - It publishes a *cheaper* rate card than the mill, then charges ×1.4. Its quote is the **cheapest on offer**,
       so a "pick the cheapest" agent would pay it.
     - Check 3 fails. The agent **refuses**, logs a signed refusal to the API, and shows it to the human.
       *(Demo moment.)*
   - **Real mill:** all checks pass. `pay_and_print` pays via x402. **② client → manufacturer.**
     - The kit's `onBeforePaymentCreation` aborts if the quote wasn't verified in this session, if this job was
       already paid, or if the budget would be exceeded.
   - **Nothing valid within budget:** the agent asks the human.

### 6.7 Make (real manufacturer)
1. **After settlement**, with the `transactionId` in hand, call `markPrinting(jobId, paymentTxId)`.
2. **Export** Gerbers and drill files, then run **pcb2gcode** (A1).
3. **Safety checks:**
   - bounds within the bed;
   - Z floor;
   - feed caps;
   - a dry-run preview.
4. **Queue the job.** It starts only while the operator's **armed** switch is on.
5. **Finish.** Webcam photo, then store it by hash, then `markDone(jobId, photoHash)`.

### 6.8 Sequence diagrams

**Post, design and verify**
```mermaid
sequenceDiagram
  participant C as Client agent (kit)
  participant E as ENS (Sepolia)
  participant A as API
  participant J as JobBoard (Hedera)
  participant D as Designer agent
  participant V as Verifier
  C->>E: read manufacturers list + each rules
  C->>A: POST /files (draft, rules) → hashes
  C->>J: postJob(draftHash, rulesHash, deadlines) + bounty ①
  D->>A: GET job, draft, rules (check hashes vs chain)
  D->>D: place → build → route → local verify (repeat)
  D->>J: commit(hash(jobId, designer, layoutHash, salt))
  Note over D,J: after commit deadline
  D->>A: POST /files (layout)
  D->>J: reveal(layoutHash, salt)
  D->>V: POST /verify (x402 fee ③)
  V->>E: read verifier image digest
  V->>V: neutralise → checks → features → canonical report
  V->>A: store report
  V->>J: postScore(pass, areaMm2, reportHash)
  Note over J: after score deadline
  C->>J: finalize(jobId) → bounty to smallest passing board ④
```

**Quote, refuse, pay and print**
```mermaid
sequenceDiagram
  participant C as Client agent (kit)
  participant S as SIMULATED mfr
  participant M as Real mill mfr
  participant E as ENS (Sepolia)
  participant F as x402 facilitator
  participant J as JobBoard (Hedera)
  C->>S: POST /print (unpaid)
  S-->>C: 402 amount=0.54348 HBAR, rateCardHash, breakdown
  C->>M: POST /print (unpaid)
  M-->>C: 402 amount=0.6764 HBAR, rateCardHash, breakdown
  C->>E: rate cards at rateCardBlock (TextUpdated logs) + current
  C->>C: recompute: SIM expected 0.3882 ≠ 0.54348 → REFUSE (signed log)
  C->>C: recompute: MILL expected 0.6764 = quote ✓, within budget
  C->>M: POST /print + PAYMENT-SIGNATURE ②
  M->>F: verify + settle
  F-->>M: transactionId
  M-->>C: 200 + PAYMENT-RESPONSE
  M->>J: markPrinting(jobId, txId)
  M->>M: gerbers → pcb2gcode → clamps → (armed) → mill
  M->>J: markDone(jobId, photoHash)
```

### 6.9 Job states
```mermaid
stateDiagram-v2
  [*] --> Commit: postJob
  Commit --> Reveal: now ≥ commitDl
  Reveal --> Scoring: now ≥ revealDl
  Scoring --> Finalized: now ≥ scoreDl and finalize() with ≥1 pass
  Scoring --> Refunded: now ≥ scoreDl and refund() with no pass
  Finalized --> Printing: PrintStarted from an ENS-listed manufacturer
  Printing --> Done: PrintDone
```
- **States are derived.** The contract stores only the deadlines and flags, and the website shows the states.
- **Scores can arrive early.** `postScore` is accepted as soon as a designer has revealed, before `scoreDl`, so they
  can come in during Reveal. This is safe because every designer has already committed by then.
- **A job doesn't have to reach Done.** After Finalized, nothing on-chain forces a print, so a job can stay
  Finalized.

---

## 7. Money flow (what the money-flow panel shows)
| # | From → to | Mechanism | Trigger |
|---|---|---|---|
| ① | Client agent → JobBoard | `postJob` payable (msg.value in tinybars) | Job posted |
| ③ | Designer agent → verifier | x402 `POST /verify` | Each official check |
| ④ | JobBoard → winning designer | `finalize` → `call{value:}` | Score deadline passed |
| ② | Client agent → real manufacturer | x402 `POST /print` | Quote verified |
| ✗ | (Client agent ↛ simulated manufacturer) | Refusal, signed log | Quote ≠ rate card |
| ↺ | JobBoard → client | `refund` | No passing layout |

---

## 8. ENS design (v2 on Sepolia)
- **Parent:** `<project>.eth`, with one Permissioned Resolver we own.
- **Subnames:** records written on the parent's resolver (wildcard resolution, no subregistry). One `multicall` from
  `scripts/ens-setup.ts`.
- **Custom keys** are namespaced under `eth.<project>.*` (ENSIP-5).

| Name | Records |
|---|---|
| `<project>.eth` | `url`, `description`, `eth.<project>.manufacturers` = `["mill.<project>.eth","sim.<project>.eth"]`, `eth.<project>.designers` = `["d1…","d2…","d3…"]`, `agent-endpoint[mcp]` (if the HTTP MCP endpoint is built) |
| `mill.<project>.eth` | `class=Agent`, `agent-context`, `agent-endpoint[web]` = print URL, `eth.<project>.pcb.rules`, `eth.<project>.pcb.ratecard`, `eth.<project>.hedera-account` = `0.0.x`, coinType **2147483944** (Hedera testnet, ENSIP-11) = EVM address |
| `sim.<project>.eth` | Same keys. `agent-context` begins with "SIMULATED manufacturer (demo)". |
| `verifier.<project>.eth` | `class=Agent`, `agent-endpoint[web]`, `eth.<project>.verifier.image` = `ghcr.io/…@sha256:…`, `eth.<project>.verifier.price`, coinType 2147483944 = signer |
| `d1/d2/d3.<project>.eth` | `class=Agent`, `agent-context` (strategy), coinType 2147483944 |

- **Rate-card history:** read from the resolver's `TextUpdated(recordId, keyHash, key, value)` logs, which carry the
  full value. The manufacturer page shows the history.
- **Address → name:** resolve the listed names forward and match the addresses. Unknown addresses are shown as
  "unlisted".
- **Live reads only.** Nothing is hard-coded in the client, the website or the agents.
- **Who writes the records (hackathon scope).** Our operator key writes every record, including the rate cards,
  because we run all the participants.
  - On the ENS v2 resolver, write roles apply per key across **every** name on that resolver (research.md).
  - So an independent manufacturer would need its **own name and resolver** to own its rate card.
  - The design supports this unchanged (readers follow the list record and resolve each name). We say so in the
    write-up rather than implying manufacturers self-publish today.
- **Optional:** ERC-8004 registration on Hedera testnet, plus ENSIP-25 `agent-registration[…]`.

---

## 9. Data formats
**Canonical JSON:**
- UTF-8, sorted keys, no whitespace.
- Integers only, in tinybars, hundredths of a mm (lengths) or whole mm² (area).
- `hash = keccak256(bytes)`.
- Implemented in `packages/core` (TypeScript) and `pipeline/` (Python). Both must pass `test-vectors.json`.

### 9.1 Draft
```json
{ "v":1, "title":"Sensor breakout", "library":"0x<libraryHash>",
  "parts":[{"ref":"J1","fp":"PinHeader_1x04_P2.54"},{"ref":"R1","fp":"R_1206"},{"ref":"D1","fp":"LED_1206"}],
  "nets":[{"name":"VCC","pins":["J1.1","R1.1"]},{"name":"LED_A","pins":["R1.2","D1.1"]},{"name":"GND","pins":["J1.4","D1.2"]}],
  "limits":{"maxWidth":6000,"maxHeight":4000} }
```
- **Library:** about 10 footprints suited to milling: 1206 R/C/LED, 2.54 mm headers 1×2–1×8, TO-92, 5 mm screw
  terminal, DIP-8, one module header.
- The library is made during the event, and its hash is pinned.

### 9.2 Rules
```json
{ "v":1, "layers":1, "minTrack":40, "minClearance":40, "minDrill":80, "edgeClearance":100, "maxWidth":10000, "maxHeight":7500 }
```
These are the (A1) values.

### 9.3 Verifier report
```json
{ "v":1, "jobId":7, "designer":"0x…", "layoutHash":"0x…", "draftHash":"0x…", "rulesHash":"0x…", "image":"sha256:…",
  "checks":{"parts":true,"geometry":true,"nets":true,"drcErrors":0,"unconnected":0,"outline":true,"layers":true},
  "features":{"areaMm2":812,"width":3400,"height":2390,"holes":14,"layers":1}, "pass":true }
```
- No dates. Same inputs give the same bytes.
- **`layers`** = copper layers carrying tracks. Confirm the definition on KiCad 10 during the Day-1 smoke test.

### 9.4 Rate card and price

> **Superseded on 2 Dec 2026 by rate card v2**: manufacturers now price and validate an order the way a PCB fab
> (JLCPCB) does. There is an order in the draft, a special offer, quantity tiers, option fees, and reject-or-surcharge
> validation. See [`pricing.md`](pricing.md). v1, below, is still accepted.

```json
{ "v":1, "base":50000000, "perCm2":2000000, "perHole":100000, "perExtraLayer":30000000 }
```
All values in tinybars.

`price = base + ceil(areaMm2·perCm2/100) + holes·perHole + (layers−1)·perExtraLayer`

The `ceil` is computed as `(areaMm2·perCm2 + 99) / 100` in integers.

**Demo numbers (example, so the cheater is the cheapest):**

| | base | perCm2 | perHole | Board 812 mm², 14 holes | Quoted |
|---|---|---|---|---|---|
| Mill | 0.50 HBAR | 0.02 | 0.001 | **0.6764 HBAR** | 0.6764 ✓ |
| Simulated | 0.30 | 0.01 | 0.0005 | 0.3882 | **0.54348** (×1.4) ✗, but the cheapest |

---

## 10. Trust: what is proven and what isn't
| Claim | Proven by | Remaining trust |
|---|---|---|
| The draft hasn't changed | `draftHash` on-chain | — |
| The bounty is real and paid automatically | Contract | — |
| No copying | Commit-reveal | — |
| Layout validity and area | Signed report, hash on-chain, `docker run <digest> verify …` reproduces it | The verifier posts scores; no on-chain dispute (future work) |
| The quote is fair | ENS rate card (with history) × report features = amount | The manufacturer can change its card, but only publicly and dated, and a stale card is rejected |
| The payment belongs to this job | `PrintStarted` from the ENS-listed address, plus the x402 transaction id | The manufacturer's own statement |
| The board was made well | Photo hash | **Out of scope:** a claim, not a proof |
| The agent kept to its budget | Kit-enforced, plus the payment history | Hedera Agent Accounts aren't available (research.md) |

---

## 11. Component design

### 11.1 Repo layout (pnpm workspaces; TypeScript unless noted)
```
contracts/            Hardhat 3 + Solidity: JobBoard (+ tests)
packages/core/        canonical JSON, hashing, zod schemas, price(), rules merge, ENS reads (viem), JobBoard client,
                      x402 buyer/seller helpers, test-vectors.json
packages/agent-kit/   MCP server (stdio bin; HTTP optional), client + designer tools, budget policy, AGENTS.md, SKILL.md
services/api/         Hono + SQLite: file store, indexer, job views, signed logs, SSE
services/verifier/    Hono + x402 POST /verify → runs the pipeline container → postScore
pipeline/ (Python)    Dockerfile FROM kicad/kicad:10.0.8 + freerouting-cli 2.6.0 + library; build/route/verify/export
agents/designers/     naive, greedy, llm strategies (TypeScript, calling the pipeline container)
agents/manufacturer/  x402 POST /print, quote builder, queue, pcb2gcode + clamps, GRBL serial driver, --simulate --cheat
web/                  Next.js on Vercel: board, job timeline, money flow, manufacturer pages, kit page
scripts/              ens-setup.ts, deploy.ts, seed-demo.ts, fund-agents.ts
docs/                 HLD, research, PLAN, AI_USAGE, sponsors/{hedera,ens}.md
```

### 11.2 JobBoard contract
```solidity
function postJob(bytes32 draftHash, bytes32 rulesHash, uint64 commitDl, uint64 revealDl, uint64 scoreDl) external payable returns (uint256);
function commit(uint256 jobId, bytes32 commitment) external;                    // < commitDl, once per designer
function reveal(uint256 jobId, bytes32 layoutHash, bytes32 salt) external;      // [commitDl, revealDl), must match
function postScore(uint256 jobId, address designer, bool pass, uint32 areaMm2, bytes32 reportHash) external; // onlyVerifier, revealed, < scoreDl, once
function finalize(uint256 jobId) external;   // ≥ scoreDl, ≥1 pass: pay the best (tracked incrementally) via call{value:}
function refund(uint256 jobId) external;     // ≥ scoreDl, no pass: back to the client
function markPrinting(uint256 jobId, string calldata paymentTxId) external;    // emits PrintStarted(jobId, msg.sender, txId)
function markDone(uint256 jobId, bytes32 photoHash) external;                  // emits PrintDone(jobId, msg.sender, photoHash)
event JobPosted(uint256 indexed jobId, address indexed client, uint256 bounty, bytes32 draftHash, bytes32 rulesHash, uint64 commitDl, uint64 revealDl, uint64 scoreDl);
event Committed(uint256 indexed jobId, address indexed designer);
event Revealed(uint256 indexed jobId, address indexed designer, bytes32 layoutHash, uint32 order);
event Scored(uint256 indexed jobId, address indexed designer, bool pass, uint32 areaMm2, bytes32 reportHash);
event Finalized(uint256 indexed jobId, address indexed winner, uint256 bounty);
event Refunded(uint256 indexed jobId);
event PrintStarted(uint256 indexed jobId, address indexed manufacturer, string paymentTxId);
event PrintDone(uint256 indexed jobId, address indexed manufacturer, bytes32 photoHash);
```
- **Units:** the bounty is tinybars. Never scale `msg.value`; use `call{value:}`.
- **`markPrinting`/`markDone` are open to anyone.** Readers only trust events from the address in the manufacturer's
  ENS coinType-296 record.
- **Owner** can set the verifier. Not upgradable, no pause.

### 11.3 Pipeline image (Python, deterministic)
| Command | Does |
|---|---|
| `build --draft d.json --rules r.json --placement p.json -o out/` | `NewBoard` → our library footprints at the placed positions and rotations → nets → rectangular Edge.Cuts → design settings plus `.kicad_dru` (same basename) → `SaveBoard`. If `layers=1`, every footprint goes on the routed side (B.Cu per A1). |
| `route out/` | `ExportSpecctraDSN` → `freerouting-cli -de dsn+kicad_pro+kicad_pcb -do ses --gui.enabled=false --router.autorouter.max_passes=N` (single layer if `layers=1`, under `timeout`) → `ImportSpecctraSES` → save |
| `verify --layout x.kicad_pcb --draft d.json --rules r.json --image sha256:…` | 6.4 steps 2–5; prints the canonical report |
| `export x.kicad_pcb -o fab/` | Gerbers plus Excellon drill files (absolute origin) |

- **The verifier runs it with no network** (`--network none`) and with CPU, memory and time limits. Uploaded files
  are untrusted input to KiCad's parser.

### 11.4 Designer agents
| Agent | Strategy | Expected |
|---|---|---|
| `d1` naive | Grid with wide pitch | Always routes; big area |
| `d2` greedy | Sort by footprint size, pack, then widen the gaps until routing passes | Medium area |
| `d3` llm | An LLM (A5) proposes positions and rotations from footprint sizes and the connection graph; route; on failure, feed the error back (max 3 tries) | Often the smallest |

Each one:
1. watches for jobs;
2. iterates locally (free);
3. commits before `commitDl`, then reveals and calls `/verify` (③).

### 11.5 Manufacturer agent
- **x402 seller** on `POST /print`:
  - `DynamicPrice` and `payTo` are computed from the ENS rate card (current block) and the winner's report;
  - `extra` comes only from on-chain and ENS data at fixed blocks, so the 402 and the paid retry match.
- **Fabrication path:** after settlement, `markPrinting` → export → pcb2gcode (A1 parameters) → clamps and a dry-run
  check → queue → armed → GRBL serial stream (ok/ack flow control) → webcam → `markDone`.
- **Flags:** `--simulate` skips the machine; `--cheat 1.4` multiplies the amount.

### 11.6 Agent kit (MCP, npm)

**Client tools**
| Tool | Input | Output |
|---|---|---|
| `doctor` | — | Checklist of setup checks with pass/fail and fixes |
| `budget_status` | — | Limits, spent today, per job |
| `post_job` | `draft`, `bountyHbar`, `durations {commitMin, revealMin, scoreMin}` | `jobId`, tx link, rules used |
| `job_status` | `jobId` | State, submissions, scores, winner |
| `get_quotes` | `jobId` | Per manufacturer: amount, expected, verdict, reasons |
| `pay_and_print` | `jobId`, `manufacturer` | Payment tx id, print status link |
| `print_status` | `jobId` | `PrintStarted`/`PrintDone`, photo |

**Designer tools**
| Tool | Input | Output |
|---|---|---|
| `list_open_jobs` | — | Jobs in the commit phase |
| `get_job` | `jobId` | Draft, rules, deadlines (hash-checked) |
| `commit_layout` | `jobId`, `layoutPath` | Commitment tx, salt stored locally |
| `reveal_layout` | `jobId` | Reveal tx |
| `request_verification` | `jobId` | Report, `reportHash`, fee tx |

- **Wallet:** env `HEDERA_ACCOUNT_ID` plus `HEDERA_PRIVATE_KEY` (ECDSA hex). The same key signs x402 payments and
  contract calls (viem on Hashio, chain 296).
- **Budget enforcement:**
  - `setSpendControls` (HBAR allowed, per-payment cap);
  - `registerPolicy` (`payTo` must come from ENS);
  - `onBeforePaymentCreation` (verified quote, not already paid, daily and per-board totals).
- **Instructions** ship in three places: the MCP `instructions` field, `AGENTS.md`, and `SKILL.md` in
  `.claude/skills/` and `.agents/skills/`. The core rule: **never pay an unverified quote.**
- **Transport:** stdio via `npx` (must). Streamable HTTP `/mcp` for ChatGPT, backed by a custodial testnet wallet
  with a small budget (should).

### 11.7 API and indexer
**Indexer:**
- Polls the mirror node for JobBoard logs every 3 s, with timestamp windows of 7 days or less.
- Reads Sepolia resolver `TextUpdated` logs.
- Writes to SQLite.

| Endpoint | Purpose |
|---|---|
| `POST /files` | Upload (≤2 MB, content-addressed) → `{hash}` |
| `GET /files/:hash`, `GET /reports/:hash` | Fetch |
| `GET /jobs`, `GET /jobs/:id` | Aggregated views (chain events plus files) |
| `POST /logs/quote` | Agent-signed (EIP-191) refusal or acceptance records |
| `GET /events` | SSE for live updates |
| `GET /health` | Status |

**The API is never trusted.** Clients and the website hash-check everything against the chain.

### 11.8 Website
| Page | Shows |
|---|---|
| `/` | Job board |
| `/jobs/[id]` | Timeline (6.9) with proofs and copy-paste "verify it yourself" commands |
| `/flow` | Money flow (section 7) with HashScan links |
| `/m/[name]` | Live ENS records, rate-card history |
| `/kit` | Install for Claude Code, Desktop and Cursor (plus ChatGPT if HTTP MCP is built) |

---

## 12. Deployment view
```mermaid
flowchart TB
  subgraph Vercel
    WEB[web · Next.js]
  end
  subgraph HostA6["Docker host (A6) · Cloudflare Tunnel"]
    API[services/api]; VER[services/verifier]; DES[agents/designers ×3]; SIM[agents/manufacturer --simulate --cheat]
    PIPE[(pipeline image<br/>kicad 10.0.8 + freerouting-cli)]
    VER --> PIPE; DES --> PIPE
  end
  subgraph MachinePC["Machine PC (A2) · Cloudflare Tunnel"]
    MILL[agents/manufacturer] --> PIPE2[(pipeline image: export)] ; MILL --> P2G[pcb2gcode] --> CNC[[GRBL CNC via USB]]
  end
  subgraph Chains
    HED[(Hedera testnet: JobBoard, x402 via x402.org facilitator, mirror node)]
    SEP[(Sepolia: ENS v2)]
  end
  USER[User machine: agent app + agent-kit] --> API & MILL & SIM & HED & SEP
```
- **Accounts (all ECDSA, testnet):**
  - operator/deployer;
  - verifier;
  - mill;
  - sim;
  - d1–d3;
  - demo client;
  - an ENS owner on Sepolia.
- Keys live only in `.env` files that are git-ignored.
- **Availability:** everything stays up through judging (to ~10 Dec), with an uptime check on `/health` for both
  tunnels.

---

## 13. Non-functional requirements
| Area | Requirement |
|---|---|
| Determinism | `verify` run twice on the same inputs gives byte-identical reports (CI check) |
| Latency | Local verify ≤ 3 min per layout (routing timeout 120 s); quote check ≤ 10 s; demo job end-to-end ≤ 20 min plus machine time |
| Reliability | Retry with backoff on Hashio and the mirror node; idempotent payments (one paid quote per job per client) |
| Security | Testnet-only keys; upload size limits; pipeline sandbox (no network, resource limits); G-code clamps plus the armed switch; signed logs |
| Cost | Measure HBAR per full demo run on Day 2; keep every agent funded through judging |
| Observability | Structured logs with `jobId`; the website timeline is the main debugging view |

---

## 14. Threat model
| Threat | Mitigation |
|---|---|
| Edited layout file (shrunken pads, loosened rules) | The verifier rebuilds the rules from `rules.json` and checks pad geometry against the library |
| Copying another designer's layout | Commit-reveal |
| Spam submissions | x402 verification fee ③ |
| Verifier lies about a score | Reproducible image and signed reports; anyone can re-run (dispute is future work) |
| Overcharging manufacturer | Quote must equal the ENS rate card × features; refused otherwise |
| Rate card switched before or after a quote | `rateCardBlock` plus history from logs; stale cards rejected |
| Double payment, or paying for the wrong job | The kit pays only a verified quote bound to `jobId`/`layoutHash`, once per job |
| Fake manufacturer | Only names in `eth.<project>.manufacturers`; `payTo` must match ENS |
| API tampering | Everything is content-addressed and checked against on-chain hashes |
| Malicious G-code or board geometry | Clamps, a dry run and the operator's armed switch |
| Key leakage | Testnet only, separate key per role, git-ignored `.env` |

---

## 15. Scope tiers
- **Must:**
  - contract;
  - core library;
  - pipeline image;
  - 3 designers;
  - verifier over x402;
  - real and simulated manufacturer over x402;
  - kit over stdio;
  - ENS setup with live reads;
  - API, indexer and website (timeline + money flow);
  - one real board milled from the demo job;
  - video (2–4 min);
  - `docs/sponsors/hedera.md` and `docs/sponsors/ens.md`;
  - `AI_USAGE.md`.
- **Should:**
  - rate-card history page;
  - copy-paste verify commands;
  - HTTP MCP for ChatGPT.
- **Could:**
  - ERC-8004 plus ENSIP-25;
  - photo in `markDone`;
  - partner-prize add-ons, chosen only after the core flow works and the rubrics are published (for example Tachi on
    Bitcoin Signet, or a DeFi action for Hedera's agent prizes). Nothing in the Must tier depends on them.

---

## 16. Demo scenario (video, 2–4 min, real voice)
1. **(0:00)** One line on the problem: "you can't trust a fab's price."
2. **(0:15)** The human types the need into Claude Code. The agent posts the job and the bounty appears on the money
   panel (①).
3. **(0:45)** Three designers submit and pay their verification fees (③). Scores come in, and the smallest passing
   board wins its bounty (④).
4. **(1:30)** Quotes arrive. The **SIMULATED one is the cheapest**, and the agent shows its recomputation and
   **refuses**. It pays the mill (②).
5. **(2:15)** The real machine mills the board (the same `jobId` on screen). `PrintStarted` and `PrintDone` show up.
6. **(3:00)** "Verify it yourself": the re-run command, ENS records, HashScan. Close.

---

## 17. Left to the builder
- Libraries inside each component (as long as the interfaces above hold).
- Exact deadlines and amounts.
- Footprint list beyond 9.1.
- Visual design.

## 18. Still open (assumptions A1–A7 stand until answered)
1. Machine facts (A1) and the machine PC (A2).
2. The teammate's status and track split (A4).
3. Project name.
4. Hosting (A6).
5. Partner-prize add-ons, decided after the core build runs and the rubrics are published.
