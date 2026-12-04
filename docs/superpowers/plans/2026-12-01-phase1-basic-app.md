# Phase 1, Basic App: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the whole PCB-market cycle works end to end **with no blockchain**:
- a client agent posts a draft with a bounty;
- three designer agents compete;
- the verifier scores them;
- the smallest passing board wins the bounty;
- the client agent recomputes both manufacturers' quotes, refuses the cheater and pays the honest one;
- the simulated manufacturer exports the Gerbers and marks the job done.

All of it is visible on a website and usable through the agent kit.

**Architecture:**
- **Ports, then adapters.** Application code depends only on three ports in `packages/core`: `JobBoardPort`,
  `PaymentsPort` (with `PaymentVerifierPort`) and `RegistryPort`. Phase 1 implements them with a local job board, a
  local ledger and a local registry, all inside one API service backed by SQLite.
- **Final data shapes from day one.** keccak256 hashes, ABI-encoded commitments, tinybar integers, ENS-style record
  keys, 402-shaped quotes with x402 v2 header names, and versioned rate-card history. Phases 2 (Hedera) and 3 (ENS)
  are then adapter swaps.
- **The PCB work runs in one pinned Docker image** (KiCad 10 + Freerouting). Designers and the verifier both use it.

**Tech stack:**
- Node 24, pnpm workspaces, TypeScript (ESM), vitest, zod, viem (hashing and ABI encoding only, no RPC).
- Hono + `@hono/node-server`, `node:sqlite`.
- `@modelcontextprotocol/sdk` 1.32.x.
- Next.js for the website.
- Python 3 + pytest inside `kicad/kicad:10.0.8`, plus `freerouting-cli` 2.6.0.

**Spec:** `docs/HLD.md` (especially §1.1 phases, §6 cycle, §9 data formats, §11 components). Technical facts are in
`docs/research.md`.

## Global Constraints

### When to start
- **Start writing code at kickoff, Thu 3 Dec 2026, 10:30pm IST,** unless the team decides otherwise on the Classic-track
  question (`context.md` §0).

### Git and process
- **Git:** Claude never runs git write commands. Every "Commit" step means *print the command for the user*.
  - No `Co-Authored-By` or other Claude attribution.
  - Commit to `main`.
- **Commit often.** ETHGlobal treats large single commits as suspect.
- **AI use** goes in `docs/AI_USAGE.md` (Task W12).

### Names and units
- **Working name `pcbx`** until the real name was chosen (renamed to `fabswarm` on 2 Dec 2026). It's used for package
  scope `@fabswarm/*`, the record namespace `eth.fabswarm.*` and the image `fabswarm-pipeline`.
- **Every hashed object is canonical JSON:** UTF-8, keys sorted, no whitespace, integers only (a non-integer number is
  an error), `hash = keccak256(bytes)`.
- **Units:**
  - money: tinybars (integers; 1 HBAR = 100,000,000);
  - lengths: hundredths of a mm;
  - area: whole mm².
- **Times:** deadlines are unix seconds. Everything that checks a deadline takes an injected `now(): number`.

### Ports, adapters and the 402 flow
- **Chain libraries** (`@x402/*`, `@hiero-ledger/sdk`, ENS clients) must not be imported anywhere in phase 1. viem is
  allowed for `keccak256`, `encodeAbiParameters` and `privateKeyToAccount` only.
- **402 headers use the x402 v2 names:**
  - `PAYMENT-REQUIRED`: base64 JSON of `{ x402Version: 2, accepts: [QuoteRequirements], resource: { url } }`;
  - `PAYMENT-SIGNATURE`: base64 JSON of `{ paymentRef }`;
  - `PAYMENT-RESPONSE`: base64 JSON of `{ success, transactionId }`.
- **Phase-1 `QuoteRequirements`:** `scheme: "exact"`, `network: "local"`, `asset: "HBAR"`.

### Record keys (local registry, same strings ENS will use)
| Key | Holds |
|---|---|
| `eth.fabswarm.manufacturers` | JSON array of names |
| `eth.fabswarm.designers` | JSON array of names |
| `eth.fabswarm.pcb.rules` | rules JSON |
| `eth.fabswarm.pcb.ratecard` | rate-card JSON |
| `eth.fabswarm.hedera-account` | payTo string (phase 1: the agent's address) |
| `agent-endpoint[web]` | the agent's URL |
| `eth.fabswarm.verifier.price` | tinybars as a string |
| `eth.fabswarm.verifier.image` | image reference |
| `agent-context` | free text |
| `class` | e.g. `Agent` |

Names: `fabswarm.eth`, `mill.fabswarm.eth`, `sim.fabswarm.eth`, `verifier.fabswarm.eth`, `d1.fabswarm.eth`, `d2.fabswarm.eth`, `d3.fabswarm.eth`.

### Seed values (HLD §9.2, §9.4 and A1; demo numbers)
- **Both manufacturers' rules:**
  `{"v":1,"layers":1,"minTrack":40,"minClearance":40,"minDrill":80,"edgeClearance":100,"maxWidth":10000,"maxHeight":7500}`
- **Mill rate card:** `{"v":1,"base":50000000,"perCm2":2000000,"perHole":100000,"perExtraLayer":30000000}`
- **Sim rate card:** `{"v":1,"base":30000000,"perCm2":1000000,"perHole":50000,"perExtraLayer":30000000}`, with cheat
  factor **1.4**.
- **Verifier price:** `10000000` (0.1 HBAR). This is my call; the HLD leaves it open.
- **Budget defaults** (HLD §6.1):
  `{ maxPerBoard: 200000000, maxPerDay: 1000000000, maxBounty: 500000000, askHumanAbove: 200000000 }`.
- **Faucet seed:** client 2,000,000,000 (20 HBAR); each designer 200,000,000 (2 HBAR).

### Ports and tests
- **Ports:** HTTP 8787 API, 8788 verifier, 8791 mill, 8792 sim, 3000 web. Configured by env and changeable.
- **Tests:** `pnpm -r test` runs vitest everywhere. The pipeline tests run inside the image:
  `docker run --rm -v $PWD/pipeline:/pipeline -v $PWD/packages/core/test-vectors.json:/vectors.json fabswarm-pipeline:dev python3 -m pytest -q /pipeline/tests`

## Review Focus

Failure modes the HLD implies but no single happy-path test covers. Each has a test pinned in the task that owns it.

| # | Input or condition | Expected behaviour | Test in |
|---|---|---|---|
| 1 | **Two passing layouts with the same area** | The earlier reveal wins | W5 |
| 2 | **Quote asked before the job is finalized** | The manufacturer answers `409 JOB_NOT_FINALIZED`, not a 402 | W8 |
| 3 | **Rate card changes between the 402 and the paid retry** | The paid retry is rejected with a fresh 402, and the kit re-verifies before paying again | W8, W9 |
| 4 | **The same job is paid twice** (a retry after a timeout) | The kit's BudgetGuard blocks the second payment. The manufacturer answers the same `paymentRef` idempotently and rejects a *different* second payment with `409 ALREADY_PAID` | W8, W9 |
| 5 | **Tampered layout upload** (shrunken pad, a looser `.kicad_dru` or `.kicad_pro`) | The verifier ignores the supplied project files, fails `checks.geometry`, and `pass=false` | H4 |

---

## Work split and order

Two tracks run in parallel. **H** = hardware/Python owner. **W** = web/TypeScript owner. Hours are rough estimates.

| Task | Track | Needs | Est. |
|---|---|---|---|
| W1 Monorepo + canonical JSON + test vectors | W | — | 1.5h |
| H1 Pipeline image + footprint library + smoke | H | W1 (vectors) | 2h |
| W2 Core: schemas, mergeRules, price, commitment | W | W1 | 2h |
| W3 Core: verifyQuote, ports, 402 header codec | W | W2 | 2h |
| H2 `place` (naive, greedy) + `build` | H | H1 | 3h |
| W4 API: db, files, ledger, registry + seed | W | W3 | 3h |
| H3 `route` | H | H2 | 2h |
| W5 API: LocalJobBoard + job routes + events/SSE | W | W4 | 3h |
| H4 `verify` | H | H3 | 3h |
| W6 Local adapters + pipeline-client | W | W5, H1 | 2h |
| H5 `export` | H | H3 | 1h |
| W7 Verifier service | W | W6, H4 | 2h |
| W8 Manufacturer agent (simulate + cheat) | W | W7, H5 | 3h |
| W9 Agent kit: budget + client tools | W | W6 | 3h |
| W10 Agent kit: designer tools | W | W9 | 1.5h |
| H6 Designer runners (naive, greedy, llm) | H | W10, H4 | 3h |
| W11 Website | W | W5 | 4h |
| W12 Demo seed + end-to-end test + AI_USAGE | W+H | all | 2h |

**Milestone M1** (W1–W5, H1–H3): a job can be posted, committed, revealed and scored by hand with curl, and the
pipeline builds and routes a 3-part board.

**Milestone M2** (all tasks): the e2e test passes, and the website shows a full cycle with the refusal.

---

### Task W1: Monorepo, canonical JSON, test vectors

**Files:**
- Create: `package.json` (private, `"packageManager": "pnpm@11"`, scripts `test`, `build`), `pnpm-workspace.yaml`
  (`packages/*`, `services/*`, `agents/*`, `web`), `tsconfig.base.json` (ES2023, NodeNext, strict), `.gitignore`
  (node_modules, `.env*`, `*.sqlite`, `data/`)
- Create: `packages/core/package.json` (`@fabswarm/core`, type module, vitest, viem, zod), `packages/core/src/canonical.ts`,
  `packages/core/src/index.ts`
- Create: `packages/core/test-vectors.json`
- Test: `packages/core/test/canonical.test.ts`

**Interfaces:**
- Produces:
  - `canonicalize(value: unknown): string`
  - `canonicalBytes(value: unknown): Uint8Array`
  - `hashJson(value: unknown): Hex`
  - `hashBytes(bytes: Uint8Array): Hex`
  - `type Hex = \`0x${string}\``
  - `test-vectors.json` = `[{ name, value, canonical, keccak }]`, which the Python side (H1) also reads.

- [ ] **Step 1: Write the failing tests** in `canonical.test.ts`:
  - `canonicalize({b:1,a:{d:[3,2],c:"x"}})` returns `'{"a":{"c":"x","d":[3,2]},"b":1}'`. Keys are sorted, array order
    is kept.
  - `canonicalize({x:1.5})` throws `/non-integer/`.
  - `canonicalize({x: 2**53})` throws `/unsafe integer/`.
  - Non-ASCII strings come out as raw UTF-8 (`canonicalize({s:"Ω"})` returns `'{"s":"Ω"}'`).
  - `hashJson({})` equals `keccak256(toBytes("{}"))` from viem.
  - Every entry of `test-vectors.json`: `canonicalize(v.value) === v.canonical` and `hashJson(v.value) === v.keccak`.
- [ ] **Step 2:** `pnpm install && pnpm -F @fabswarm/core test`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `canonical.ts`.** It's a recursive serializer: objects with sorted keys, arrays, strings via
  `JSON.stringify`, integers checked with `Number.isSafeInteger`, booleans, and `null`. `undefined` values are an
  error. Write about 8 vectors into `test-vectors.json`, covering nested objects, unicode, an empty array, and the HLD
  §9.1 draft and §9.4 rate card. Compute `canonical` and `keccak` with the new function **once**, then check them by
  hand for 2 of the entries.
- [ ] **Step 4:** `pnpm -F @fabswarm/core test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git add package.json pnpm-workspace.yaml tsconfig.base.json .gitignore packages/core && git commit -m "core: canonical JSON, keccak hashing and shared test vectors"`

### Task W2: Core schemas, rules merge, price, commitment

**Files:**
- Create: `packages/core/src/schemas.ts`, `packages/core/src/rules.ts`, `packages/core/src/price.ts`,
  `packages/core/src/commit.ts`
- Test: `packages/core/test/rules.test.ts`, `price.test.ts`, `commit.test.ts`, `schemas.test.ts`

**Interfaces:**
- Consumes: `hashJson`, `Hex` (W1).
- Produces (zod schemas and their inferred types):
  - `Draft`: HLD §9.1. `fp` must be one of `LIBRARY_FOOTPRINTS`; pins look like `"R1.2"`; every pin's ref exists in
    `parts`; a pin appears in at most one net.
  - `Rules`: §9.2.
  - `Report`: §9.3, including `checks.geometry`.
  - `RateCard`: §9.4.
  - `Features = Report["features"]`.
- Produces (constants and functions):
  - `LIBRARY_FOOTPRINTS: readonly string[]`, which must equal the H1 manifest keys: `R_1206`, `C_1206`, `LED_1206`,
    `PinHeader_1x02_P2.54` … `PinHeader_1x08_P2.54`, `TO92`, `Terminal_1x02_P5.00`, `DIP8`.
  - `mergeRules(mfr: Rules[], limits: Draft["limits"]): Rules`
  - `price(card: RateCard, f: Features): { total: number; breakdown: { base: number; area: number; holes: number; extraLayers: number } }`
  - `commitment(jobId: number, designer: Address, layoutHash: Hex, salt: Hex): Hex`, which is
    `keccak256(encodeAbiParameters([uint256,address,bytes32,bytes32], …))` and matches the Solidity version in phase 2.

- [ ] **Step 1: Write the failing tests:**
  - **`price.test.ts`:**
    - The mill card with `{areaMm2:812, holes:14, layers:1, width:3400, height:2390}` gives `total === 67640000`.
    - The sim card gives `38820000`.
    - The area term uses ceil: `areaMm2:1, perCm2:1` gives `area === 1`.
    - `layers:2` adds `perExtraLayer`.
  - **`rules.test.ts`:**
    - Merging `{minTrack:40,…}` with `{minTrack:50,…}` gives `minTrack 50`.
    - `maxWidth` = min(mfr maxima, `limits.maxWidth`).
    - `layers` = the minimum.
    - An empty `mfr` array throws `/no manufacturers/`.
  - **`commit.test.ts`:** a fixed vector,
    `commitment(7, "0x000000000000000000000000000000000000dEaD", "0x"+"11".repeat(32), "0x"+"22".repeat(32))`,
    equals the hex value computed independently with viem `encodeAbiParameters` + `keccak256` written inline in the
    test.
  - **`schemas.test.ts`:** `Draft.parse` rejects an unknown footprint, a pin with a missing ref, and a pin used in
    two nets, and accepts the HLD §9.1 example.
- [ ] **Step 2:** `pnpm -F @fabswarm/core test`. Expected: FAIL.
- [ ] **Step 3: Implement** the four modules. The area term is `Math.floor((f.areaMm2 * card.perCm2 + 99) / 100)`.
- [ ] **Step 4:** `pnpm -F @fabswarm/core test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git add packages/core && git commit -m "core: schemas, rules merge, price formula, commitment hash"`

### Task W3: Core verifyQuote, ports, 402 codec

**Files:**
- Create: `packages/core/src/verifyQuote.ts`, `packages/core/src/ports.ts`, `packages/core/src/pay402.ts`
- Test: `packages/core/test/verifyQuote.test.ts`, `pay402.test.ts`

**Interfaces:**
- Consumes: `price`, `Rules`, `Report`, `RateCard`, `hashJson`, `hashBytes`.
- Produces (types):
  - `QuoteRequirements = { scheme: "exact"; network: string; asset: string; amount: string; payTo: string; maxTimeoutSeconds: number; extra: QuoteExtra }`
  - `QuoteExtra = { jobId: number; layoutHash: Hex; reportHash: Hex; rateCardHash: Hex; rateCardBlock: number; breakdown: { base; area; holes; extraLayers } }`
- Produces (functions):
  - `verifyQuote(i: { req: QuoteRequirements; winner: { layoutHash: Hex; reportHash: Hex }; reportBytes: Uint8Array; cardAtBlock: RateCard | null; currentBlock: number; expectedPayTo: string; jobRules: Rules; mfrRules: Rules }): { ok: boolean; expected: number; reasons: string[] }`
    runs HLD §6.6 checks 1–5. Each failure adds a fixed reason code: `LAYOUT_HASH`, `REPORT_HASH`, `CARD_HASH`,
    `CARD_STALE`, `AMOUNT`, `PAY_TO`, `RULES`.
  - `encodeHeader(obj): string` and `decodeHeader<T>(s): T` (base64 JSON).
  - `HEADERS = { required: "PAYMENT-REQUIRED", signature: "PAYMENT-SIGNATURE", response: "PAYMENT-RESPONSE" }`.
- Produces (ports, all async):
  - `JobBoardPort`:
    - `postJob({client, draftHash, rulesHash, bounty, commitDl, revealDl, scoreDl}) → {jobId, txRef}`
    - `commit({jobId, designer, commitment}) → {txRef}`
    - `reveal({jobId, designer, layoutHash, salt}) → {txRef}`
    - `postScore({jobId, designer, pass, areaMm2, reportHash, verifier}) → {txRef}`
    - `finalize({jobId, caller}) → {winner: Address | null, txRef}`
    - `refund({jobId, caller}) → {txRef}`
    - `markPrinting({jobId, manufacturer, paymentRef}) → {txRef}`
    - `markDone({jobId, manufacturer, photoHash}) → {txRef}`
    - `getJob(jobId) → JobView`
    - `events(sinceSeq) → BoardEvent[]`
  - `JobView`:
    `{ jobId, client, bounty, draftHash, rulesHash, commitDl, revealDl, scoreDl, state: "Commit"|"Reveal"|"Scoring"|"Finalized"|"Refunded"|"Printing"|"Done", commits: Address[], reveals: {designer, layoutHash, order}[], scores: {designer, pass, areaMm2, reportHash}[], winner: Address|null, prints: {type, manufacturer, ref}[] }`
  - `BoardEvent = { seq: number; type: string; jobId: number; data: Record<string, unknown>; ts: number }`, where
    `type` is `JobPosted|Committed|Revealed|Scored|Finalized|Refunded|PrintStarted|PrintDone|Payment|QuoteLog`.
  - `PaymentsPort.pay(req, payer: Address) → { paymentRef: string }`
  - `PaymentVerifierPort.verify(paymentRef, req) → { ok: boolean; reason?: string }`
  - `RegistryPort`:
    - `getText(name, key) → string | null`
    - `getAddress(name) → Address | null`
    - `textHistory(name, key) → { block: number; value: string }[]`
    - `currentBlock(name, key) → number`

- [ ] **Step 1: Write the failing tests** in `verifyQuote.test.ts`. Build fixtures from W2's numbers.
  - The honest mill quote (amount `"67640000"`, card hash and block matching, payTo matching) gives
    `{ok:true, expected:67640000, reasons:[]}`.
  - The sim quote (amount `"54348000"`, its own cheaper card) gives `ok:false`, with `reasons` containing `"AMOUNT"`
    and `expected === 38820000`.
  - A card at `rateCardBlock` older than `currentBlock` gives `CARD_STALE`.
  - A wrong `payTo` gives `PAY_TO`.
  - A report whose bytes don't hash to `extra.reportHash` gives `REPORT_HASH`.
  - A job `minTrack` smaller than the manufacturer's `minTrack` gives `RULES`.
  - **`pay402.test.ts`:** `decodeHeader(encodeHeader(x))` deep-equals `x`. The header names equal the x402 v2
    strings.
- [ ] **Step 2:** `pnpm -F @fabswarm/core test`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules. `ports.ts` contains types only.
- [ ] **Step 4:** `pnpm -F @fabswarm/core test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git add packages/core && git commit -m "core: quote verification, ports, 402 header codec"`

### Task W4: API: database, files, ledger, registry

**Files:**
- Create: `services/api/package.json` (`@fabswarm/api`: hono, @hono/node-server, @fabswarm/core), `services/api/src/db.ts`,
  `src/files.ts`, `src/ledger.ts`, `src/registry.ts`, `src/app.ts` (`createApp(deps)`), `src/main.ts`,
  `services/api/registry.seed.json`
- Test: `services/api/test/files.test.ts`, `ledger.test.ts`, `registry.test.ts` (each uses an in-memory
  `new DatabaseSync(":memory:")` and `app.request(...)`)

**Interfaces:**
- Consumes: `hashBytes`, the `RegistryPort` shape, the schemas.
- Produces:
  - `openDb(path: string): DatabaseSync`, which creates these tables: `files(hash PK, bytes BLOB, mime)`,
    `ledger_accounts(address PK, balance INTEGER)`, `ledger_tx(id PK, from_addr, to_addr, amount INTEGER, reason, memo TEXT, ts)`,
    `registry(name, key, block INTEGER, value, PK(name,key,block))`, `events(seq INTEGER PK AUTOINCREMENT, type, job_id, data TEXT, ts)`
    and the job tables used by W5.
  - `class LocalLedger { balance(a): number; transfer(from, to, amount, reason, memo?): string /*txId "L-<n>"*/; faucet(a, amount): string; getTx(id) }`
    - `transfer` throws `LedgerError("INSUFFICIENT_FUNDS")`.
    - Each transfer also appends a `Payment` event.
    - The escrow account id is `"escrow:job:<id>"`.
  - `class LocalRegistry implements RegistryPort`, plus `setText(name, key, value)`, which bumps `block` by 1 for that
    (name, key).
  - HTTP routes:
    - `POST /files` (raw body, ≤ 2,000,000 bytes, otherwise 413) → `{hash}`; `GET /files/:hash`
    - `POST /ledger/transfer {from,to,amount,reason,memo}` → `{txId}`
    - `GET /ledger/tx/:id`
    - `GET /ledger/balances`
    - `POST /ledger/faucet {address, amount}`. Only active when `PCBX_DEV_FAUCET=1`, otherwise 404.
    - `GET /registry/:name/text/:key` → `{value, block}`
    - `GET /registry/:name/history/:key` → `[{block, value}]`
    - `GET /registry/:name/address`
    - `PUT /registry/:name/text/:key` (header `Authorization: Bearer $PCBX_OPERATOR_TOKEN`)
    - `GET /health`
  - `registry.seed.json`: every name and key from Global Constraints with the seed values, loaded at startup if the
    registry table is empty.

- [ ] **Step 1: Write the failing tests:**
  - **Files:** POST the same bytes twice and get the same hash. GET returns the identical bytes. A 2,000,001-byte body
    gets 413.
  - **Ledger:** faucet then transfer moves the balances. An overdraft gives HTTP 409 `{code:"INSUFFICIENT_FUNDS"}`.
    Faucet without `PCBX_DEV_FAUCET` gives 404.
  - **Registry:** `setText` twice gives a history of 2 entries with blocks 1, 2 and `currentBlock === 2`. A PUT
    without the token gets 401. After seeding, `getText("fabswarm.eth","eth.fabswarm.manufacturers")` parses to
    `["mill.fabswarm.eth","sim.fabswarm.eth"]`.
- [ ] **Step 2:** `pnpm -F @fabswarm/api test`. Expected: FAIL.
- [ ] **Step 3: Implement** the modules. Use `node:sqlite` `DatabaseSync` with prepared statements. Each ledger
  transfer runs in a `BEGIN IMMEDIATE` … `COMMIT` transaction.
- [ ] **Step 4:** `pnpm -F @fabswarm/api test`. Expected: PASS. Then `PCBX_DB=data/api.sqlite pnpm -F @fabswarm/api start`;
  `curl localhost:8787/health` should give `{"ok":true}`.
- [ ] **Step 5: Commit:** `git add services/api && git commit -m "api: content-addressed files, local ledger, local registry with history"`

### Task W5: API: local job board, routes, events

**Files:**
- Create: `services/api/src/jobBoard.ts` (`class LocalJobBoard implements JobBoardPort`), `src/jobRoutes.ts`,
  `src/events.ts`
- Test: `services/api/test/jobBoard.test.ts`, `jobRoutes.test.ts`

**Interfaces:**
- Consumes: `LocalLedger`, `commitment`, `JobBoardPort`, `JobView`, `BoardEvent`.
- Produces:
  - `new LocalJobBoard(db, ledger, { verifier: Address, now: () => number })`
  - Errors are `BoardError(code)` with these codes: `COMMIT_CLOSED`, `ALREADY_COMMITTED`, `REVEAL_WINDOW`,
    `COMMIT_MISMATCH`, `NOT_VERIFIER`, `NOT_REVEALED`, `ALREADY_SCORED`, `SCORE_CLOSED`, `TOO_EARLY`, `NO_PASS`,
    `HAS_PASS`, `SETTLED`, `BAD_DEADLINES`.
  - The routes map errors to `409 {code}`:
    - `POST /jobs` → postJob (moves `bounty` from client to `escrow:job:<id>`)
    - `POST /jobs/:id/commit`, `/reveal`, `/score`, `/finalize`, `/refund`, `/printing`, `/done`
    - `GET /jobs` (newest first, with state)
    - `GET /jobs/:id` → JobView
    - `GET /events?since=<seq>` (JSON)
    - `GET /events/stream` (SSE; pushes each new event)
    - `POST /logs/quote {jobId, manufacturer, ok, amount, expected, reasons, signer, signature}`: `signature` is the
      viem `signMessage` of `hashJson(body without signature)`. The API checks it with `verifyMessage` (401
      `BAD_SIGNATURE` otherwise) and appends a `QuoteLog` event. This is the signed refusal/acceptance log from HLD
      §6.6.
  - The state is derived from `now` and the flags, as in HLD §6.9.

- [ ] **Step 1: Write the failing tests** in `jobBoard.test.ts`, with a fake clock:
  - `postJob` with `commitDl >= revealDl` gives `BAD_DEADLINES`.
  - Bounty moves to escrow.
  - Commit after `commitDl` gives `COMMIT_CLOSED`. A second commit gives `ALREADY_COMMITTED`.
  - Reveal before `commitDl` or at or after `revealDl` gives `REVEAL_WINDOW`. A wrong salt gives `COMMIT_MISMATCH`.
  - `postScore` from a non-verifier gives `NOT_VERIFIER`. Scoring an unrevealed designer gives `NOT_REVEALED`. Scoring
    twice gives `ALREADY_SCORED`. Scoring at or after `scoreDl` gives `SCORE_CLOSED`.
  - A score can arrive during Reveal (HLD §6.9 note).
  - **Review Focus 1:** two passes with equal `areaMm2` → `finalize` picks the designer with the lower reveal
    `order`.
  - `finalize` before `scoreDl` gives `TOO_EARLY`. With no pass, `finalize` gives `NO_PASS`, and `refund` then returns
    the bounty to the client.
  - `refund` when there is a pass gives `HAS_PASS`. A second finalize gives `SETTLED`.
  - After finalize, the winner's balance has increased by the bounty.
  - `markPrinting` then `markDone` → state `Printing` then `Done`.
  - Events come out in order: `JobPosted, Committed, Revealed, Scored, Finalized, PrintStarted, PrintDone` (plus
    `Payment` events).
  - **`jobRoutes.test.ts`:** a `BoardError` gives 409 with its code; `GET /jobs/:id` matches the JobView shape (zod
    parse).
  - **`POST /logs/quote`:** a correctly signed body appends a `QuoteLog` event; a body changed after signing gets 401
    `BAD_SIGNATURE`.
- [ ] **Step 2:** `pnpm -F @fabswarm/api test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Track the best score as scores arrive (smallest area, then lowest reveal `order`).
  Reveal `order` is a per-job counter.
- [ ] **Step 4:** `pnpm -F @fabswarm/api test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git add services/api && git commit -m "api: local job board with commit-reveal, scoring, award, refund and events"`

### Task H1: Pipeline image, footprint library, smoke tests

**Files:**
- Create: `pipeline/Dockerfile`
  - `FROM kicad/kicad:10.0.8`;
  - as root: `apt-get install -y python3-pytest`;
  - download `freerouting-cli-2.6.0-linux-x64.tar.gz` from the freerouting v2.6.0 GitHub release and install the
    `freerouting-cli` binary to `/usr/local/bin`. List the tarball first to confirm the path inside it, and record the
    URL that worked in a Dockerfile comment;
  - copy `pcbpipe/` and `library/`;
  - `ENTRYPOINT ["python3","-m","pcbpipe"]`.
- Create: `pipeline/pcbpipe/__init__.py`, `__main__.py` (argparse subcommands `place|build|route|verify|export|version`),
  `pipeline/pcbpipe/canonical.py`
- Create: `pipeline/library/manifest.json`, mapping each `LIBRARY_FOOTPRINTS` name to a stock KiCad footprint:
  `R_1206` → `Resistor_SMD.pretty/R_1206_3216Metric`, `TO92` → `Package_TO_SOT_THT.pretty/TO-92_Inline`,
  `DIP8` → `Package_DIP.pretty/DIP-8_W7.62mm`, the headers → `Connector_PinHeader_2.54mm.pretty/PinHeader_1x0N_P2.54mm_Vertical`,
  and `Terminal_1x02_P5.00` → `TerminalBlock.pretty/TerminalBlock_bornier-2_P5.08mm` (use the closest stock part and
  note it). Also `pipeline/library/fabswarm.pretty/`, filled at image build time by `pipeline/library/copy_stock.py`.
- Test: `pipeline/tests/test_canonical.py`, `pipeline/tests/test_smoke.py`

**Interfaces:**
- Consumes: `packages/core/test-vectors.json`, mounted at `/vectors.json`.
- Produces:
  - `pcbpipe.canonical.dumps(obj) -> bytes`, byte-identical to TS `canonicalBytes`.
  - Image `fabswarm-pipeline:dev`.
  - `python3 -m pcbpipe version` prints `{"freerouting":"2.6.0","kicad":"10.0.8"}`.
  - `pipeline/library/manifest.json` = `{ "<name>": { "lib": "...pretty", "fp": "..." } }`.
  - `library_hash()` = the canonical JSON hash input over `{manifest, files: {name: sha256}}`. The TS side computes
    the keccak.

- [ ] **Step 1: Write the failing tests:**
  - **`test_canonical.py`:** for every vector in `/vectors.json`, `dumps(v["value"]).decode() == v["canonical"]`; a
    float raises `ValueError`.
  - **`test_smoke.py`:**
    - `import pcbnew` works;
    - `pcbnew.Version()` starts with `"10.0"`;
    - `subprocess.run(["freerouting-cli","--help"])` exits 0;
    - every manifest entry resolves to an existing `.kicad_mod` in `fabswarm.pretty`.
- [ ] **Step 2:** `docker build -t fabswarm-pipeline:dev pipeline`, then run the test command from Global Constraints.
  Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** `canonical.py` (`json.dumps(obj, sort_keys=True, separators=(",",":"), ensure_ascii=False)`
  after a recursive check that every number is a safe int and that there are no floats or bools-as-ints), plus
  `copy_stock.py` and `version`.
- [ ] **Step 4:** Rebuild and run the tests. Expected: PASS.
- [ ] **Step 5: Commit:** `git add pipeline && git commit -m "pipeline: KiCad 10 + freerouting image, footprint library, canonical JSON parity"`

### Task H2: `place` (naive, greedy) and `build`

**Files:**
- Create: `pipeline/pcbpipe/place.py`, `pipeline/pcbpipe/build.py`
- Test: `pipeline/tests/test_place.py`, `test_build.py`, fixture `pipeline/tests/fixtures/draft3.json` (HLD §9.1
  example) and `rules_a1.json`

**Interfaces:**
- Consumes: `Draft` and `Rules` JSON (W2 shapes), the library manifest.
- Produces:
  - `place --strategy naive|greedy --draft d.json --rules r.json -o placement.json`
  - Placement = `{"v":1,"board":{"width":W,"height":H},"parts":[{"ref","x","y","rot","side":"F"|"B"}]}`. Lengths are
    hundredths of a mm. `x, y` is the footprint origin relative to the board's top-left corner.
  - `build --draft d.json --rules r.json --placement p.json -o out/` → `out/board.kicad_pcb`, `out/board.kicad_pro`,
    `out/board.kicad_dru`, `out/board.dsn`.
    - All of them share the basename `board`.
    - Every footprint goes on `B.Cu` when `rules.layers == 1` (A1).
    - Nets come from the draft. Pads not in any net get no net.
    - The Edge.Cuts outline is a rectangle `0,0`–`W,H`.
    - Design settings and the `.kicad_dru` come from the rules (`track_width`, `clearance`, `hole_size`,
      `edge_clearance`).
  - Python API:
    - `pcbpipe.build.build_board(draft: dict, rules: dict, placement: dict, outdir: str) -> str` returns the path to
      `.kicad_pcb`.
    - `pcbpipe.build.write_rules(rules, board, outdir)` is reused by H4.

- [ ] **Step 1: Write the failing tests:**
  - **`test_place.py`:**
    - Both strategies return every ref exactly once.
    - Footprint bounding boxes (from the library courtyard) don't overlap.
    - Each footprint is at least `edgeClearance` inside the board.
    - For `draft3`, the greedy board area is smaller than the naive one.
    - Both stay within `maxWidth` / `maxHeight`.
  - **`test_build.py`:** after `build`, loading the board with `pcbnew.LoadBoard` gives:
    - footprint refs equal to the draft refs;
    - `pad.GetNetname()` matching the draft nets for every pin;
    - all footprints on the back side;
    - `GetBoardPolygonOutlines` returns True;
    - `.kicad_dru` exists and contains `(min 0.4mm)` for track width.
- [ ] **Step 2:** Run the pipeline tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **naive:** a grid, with pitch = largest courtyard + 5 mm, row-major in ref order.
  - **greedy:** sort by courtyard area (largest first) and shelf-pack the rows with gaps of `minClearance` + 2 mm. Then
    grow every gap by 1 mm until the H3 route succeeds. That loop lives in H6, so `place` takes a `--gap` value.
  - **build:** use the SWIG `pcbnew` helpers listed in `research.md` (`NewBoard`, `FootprintLoad`, `NETINFO_ITEM`,
    `PCB_SHAPE` on `Edge_Cuts`, `SaveBoard`, `ExportSpecctraDSN`).
- [ ] **Step 4:** Run the pipeline tests. Expected: PASS.
- [ ] **Step 5: Commit:** `git add pipeline && git commit -m "pipeline: naive and greedy placement, board build with rules"`

### Task H3: `route`

**Files:**
- Create: `pipeline/pcbpipe/route.py`
- Test: `pipeline/tests/test_route.py`

**Interfaces:**
- Consumes: the `build` output directory.
- Produces:
  - `route out/ [--passes 100] [--timeout 120]`
    - runs `freerouting-cli -de board.dsn+board.kicad_pro+board.kicad_pcb -do board.ses --gui.enabled=false --router.autorouter.max_passes=N --router.max_threads=2 --usage_and_diagnostic_data.disable_analytics=true`;
    - adds `--router.layers.routable=false,true` when there is one layer (bottom only);
    - imports the SES (`ImportSpecctraSES`) and saves to the same basename.
  - The exit code is 0 when routed. It is 3 on a timeout, and 4 when unrouted connections remain. In every case it
    prints `{"routed":bool,"unconnected":n}`.

- [ ] **Step 1: Write the failing tests:**
  - **`draft3`, greedy placement:** route exits 0 with `unconnected == 0`.
  - **The board after import:** has tracks only on `B.Cu`.
  - **A placement with a 0.1 mm gap between two connected pads:** finishes with exit 0 or 4 (never hangs), within the
    timeout.
- [ ] **Step 2:** Run the pipeline tests. Expected: FAIL.
- [ ] **Step 3: Implement** with `subprocess.run(..., timeout=)`. Count unconnected items from a
  `kicad-cli pcb drc --format json` run (`len(unconnected_items)`).
- [ ] **Step 4:** Run the pipeline tests. Expected: PASS.
- [ ] **Step 5: Commit:** `git add pipeline && git commit -m "pipeline: headless freerouting, single-sided routing"`

### Task H4: `verify`

**Files:**
- Create: `pipeline/pcbpipe/verify.py`
- Test: `pipeline/tests/test_verify.py`, plus fixtures created by the test itself (a good board from H2+H3, and
  tampered copies)

**Interfaces:**
- Consumes: `build.write_rules`, `canonical.dumps`, the library manifest.
- Produces:
  - `verify --layout x.kicad_pcb --draft d.json --rules r.json --image <ref> --job <id> --designer <addr> --layout-hash <0x..> --draft-hash <0x..> --rules-hash <0x..>`
    - prints the canonical Report bytes (HLD §9.3, including `checks.geometry`) to stdout, and nothing else;
    - exits 0 whether the result is pass or fail;
    - exits 2 only on unreadable input.
  - **Neutralise first:** copy only the `.kicad_pcb` to a fresh temp dir named `board.kicad_pcb`, then regenerate
    `board.kicad_pro` and `board.kicad_dru` from the rules via `write_rules`. Anything else the designer supplied is
    ignored.
  - **Checks:**
    - **parts:** the set of `(ref, footprint name)` equals the draft.
    - **geometry:** for each footprint, the pads `(number, shape, size, drill, position relative to the footprint
      origin, after unrotating)` equal the library footprint's, within 1 µm.
    - **nets:** every draft pin's pad has that net. No pad has a net that's not in the draft. No pad of one draft net
      carries another net.
    - **drcErrors:** error-severity violations in `kicad-cli pcb drc --format json --units mm -o drc.json`.
    - **unconnected:** `len(unconnected_items)`.
    - **outline:** valid, and width ≤ `maxWidth` and height ≤ `maxHeight`.
    - **layers:** copper layers that carry tracks ≤ `rules.layers`.
  - **Features:** `areaMm2 = floor(width*height/10000)` from the outline bounding box in hundredths of a mm, `holes`
    (plated and non-plated pad drills plus vias), and `layers`.
  - **`pass`** = all booleans true and both counts 0.

- [ ] **Step 1: Write the failing tests:**
  - **The good board:** `pass == true` and `features.layers == 1`. Running verify twice gives byte-identical stdout.
  - **Review Focus 5:**
    - a board with one pad shrunk 20% gives `checks.geometry == false` and `pass == false`;
    - the same good board with a `.kicad_dru` loosened to 0.1 mm placed next to it gives the same report as without
      it (the supplied file is ignored).
  - **A board missing one footprint:** `checks.parts == false`.
  - **A board with an extra track between two nets:** `drcErrors > 0` or `checks.nets == false`.
  - **A board wider than `maxWidth`:** `checks.outline == false`.
- [ ] **Step 2:** Run the pipeline tests. Expected: FAIL.
- [ ] **Step 3: Implement.** Parse the DRC JSON (`violations[].severity == "error"`). Never read the exit code alone.
- [ ] **Step 4:** Run the pipeline tests. Expected: PASS.
- [ ] **Step 5: Commit:** `git add pipeline && git commit -m "pipeline: deterministic verifier with neutralised rules and pad-geometry check"`

### Task H5: `export`

**Files:**
- Create: `pipeline/pcbpipe/export.py`
- Test: `pipeline/tests/test_export.py`

**Interfaces:**
- Produces:
  - `export --layout x.kicad_pcb -o fab/`
    - runs `kicad-cli pcb export gerbers -l B.Cu,Edge.Cuts` (add `F.Cu` when there are 2 layers) and
      `kicad-cli pcb export drill --format excellon --excellon-units mm`, both on the absolute origin;
    - writes `fab/manifest.json` = `{ files: [{name, sha256}] }`.

- [ ] **Step 1: Write the failing test:** on the good board, `fab/` contains a `*-B_Cu.gbr`, a `*-Edge_Cuts.gbr` and a
  `.drl`. Each manifest entry's sha256 matches its file.
- [ ] **Step 2:** Run the pipeline tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the pipeline tests. Expected: PASS.
- [ ] **Step 5: Commit:** `git add pipeline && git commit -m "pipeline: gerber and drill export"`

### Task W6: Local adapters and pipeline client

**Files:**
- Create: `packages/core/src/adapters/local/httpJobBoard.ts`, `httpRegistry.ts`, `ledgerPayments.ts`,
  `ledgerVerifier.ts`, `packages/core/src/adapters/local/index.ts`
- Create: `packages/pipeline-client/package.json` (`@fabswarm/pipeline-client`), `src/index.ts`
- Test: `packages/core/test/adapters.test.ts` (against `createApp` from `@fabswarm/api` in-process, listening on port 0),
  `packages/pipeline-client/test/pipeline.test.ts` (skipped unless `PCBX_DOCKER=1`)

**Interfaces:**
- Consumes: the W3 ports and the W4/W5 routes.
- Produces:
  - `new HttpJobBoard(apiUrl) implements JobBoardPort` (it maps a 409 `{code}` to `BoardError(code)`).
  - `new HttpRegistry(apiUrl) implements RegistryPort`.
  - `new LedgerPayments(apiUrl) implements PaymentsPort`. `pay` POSTs `/ledger/transfer` with
    `memo = { jobId: req.extra.jobId, quoteHash: hashJson(req) }` and returns `{paymentRef: txId}`.
  - `new LedgerVerifier(apiUrl) implements PaymentVerifierPort`. `verify` loads the tx and requires
    `to == req.payTo`, `amount == Number(req.amount)` and `memo.quoteHash == hashJson(req)`.
  - `runPipeline(args: string[], opts: { mounts: { host: string; container: string; readOnly?: boolean }[]; network?: "none" | "bridge"; timeoutMs?: number }): Promise<{ code: number; stdout: Uint8Array; stderr: string }>`
    - runs `docker run --rm` with `--network none` by default, `--cpus 2 --memory 2g` and image `PCBX_PIPELINE_IMAGE`
      (default `fabswarm-pipeline:dev`);
    - mounts `--userns=keep-id` style ownership so outputs are writable. Use the docker `--user $(id -u):$(id -g)`
      flag.

- [ ] **Step 1: Write the failing tests:**
  - **`adapters.test.ts`:** a full manual cycle through the adapters (post, commit, reveal, score, finalize) gives the
    winner set.
  - **`LedgerVerifier`:** rejects a payment whose `memo.quoteHash` differs, or whose amount is short.
  - **`HttpRegistry.textHistory`:** returns the blocks in ascending order.
  - **`pipeline.test.ts`** (only with docker): `runPipeline(["version"])` gives `code 0`, and its stdout parses with
    `kicad` starting `"10.0"`.
- [ ] **Step 2:** `pnpm -F @fabswarm/core test && PCBX_DOCKER=1 pnpm -F @fabswarm/pipeline-client test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** The same commands. Expected: PASS.
- [ ] **Step 5: Commit:** `git add packages && git commit -m "core: local HTTP adapters for job board, registry and ledger payments; pipeline client"`

### Task W7: Verifier service

**Files:**
- Create: `services/verifier/package.json`, `src/app.ts` (`createVerifierApp(deps)`), `src/main.ts`,
  `packages/core/src/pay402Server.ts` (Hono middleware, reused by W8)
- Test: `services/verifier/test/verifier.test.ts` (with a fake `runPipeline`)

**Interfaces:**
- Consumes: `HttpJobBoard`, `HttpRegistry`, `LedgerVerifier`, `runPipeline`, `HEADERS`, the codec, `hashBytes`.
- Produces:
  - `requirePayment(opts: { getRequirements(c): Promise<QuoteRequirements | { status: number; code: string }>; verifier: PaymentVerifierPort; onPaid?(c, req, paymentRef): void })`
    - **No `PAYMENT-SIGNATURE` header:** responds `402` with `PAYMENT-REQUIRED`.
    - **Valid signature:** calls the handler and sets `PAYMENT-RESPONSE`.
    - **Invalid signature:** a fresh `402`.
    - **An error object from `getRequirements`:** that status with `{code}`.
  - `POST /verify {jobId, designer}`:
    - price = `eth.fabswarm.verifier.price` from the registry; `payTo` = `eth.fabswarm.hedera-account` of
      `verifier.fabswarm.eth`; `extra = {jobId, designer}`;
    - after payment it loads the job and the designer's reveal (409 `NOT_REVEALED` if there is none), then fetches
      the layout, draft and rules files by hash;
    - runs `verify` with `--image $PCBX_PIPELINE_IMAGE` (digest in phase 2+);
    - stores the report bytes via `POST /files`, sets `reportHash = hashBytes(bytes)` and calls `postScore` with the
      verifier's address;
    - returns `{ reportHash, report }`.

- [ ] **Step 1: Write the failing tests:**
  - **No payment header:** `402`, and the header decodes to `amount "10000000"`.
  - **With a valid ledger payment:** 200. The fake pipeline was called with the right hashes, and `postScore` was
    called with the report's `pass` and `areaMm2`.
  - **A replayed `paymentRef` for a second designer:** `402`, because the memo `quoteHash` differs.
  - **Unrevealed designer:** 409 `NOT_REVEALED`.
- [ ] **Step 2:** `pnpm -F @fabswarm/verifier test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Record the verifier's address from its `PCBX_AGENT_KEY` (viem `privateKeyToAccount`), and
  configure `LocalJobBoard`'s verifier with the same address in seed and e2e.
- [ ] **Step 4:** `pnpm -F @fabswarm/verifier test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git add services/verifier packages/core && git commit -m "verifier: paid /verify over the 402 flow, runs the pipeline, posts scores"`

### Task W8: Manufacturer agent (simulate, cheat)

**Files:**
- Create: `agents/manufacturer/package.json`, `src/app.ts` (`createManufacturerApp(cfg, deps)`), `src/quote.ts`,
  `src/main.ts`
- Test: `agents/manufacturer/test/quote.test.ts`, `print.test.ts`

**Interfaces:**
- Consumes: `requirePayment`, `price`, `HttpJobBoard`, `HttpRegistry`, `LedgerVerifier`, `runPipeline`.
- Produces:
  - `cfg = { name: "mill.fabswarm.eth" | "sim.fabswarm.eth", cheat: number /*1 honest*/, simulate: boolean, printSeconds: number }`
  - `buildQuote(job, report, card, cardBlock, cardHash, payTo, cheat): QuoteRequirements`
    - `amount = String(Math.round(price(card, report.features).total * cheat))`;
    - `extra` comes only from its inputs: no time, no randomness;
    - `breakdown` is the honest card breakdown.
  - `POST /print {jobId}`:
    - the job not `Finalized` (or later) gives 409 `JOB_NOT_FINALIZED`;
    - a paid request gives `markPrinting(jobId, paymentRef)`, then `export` (when `simulate`, still runs export but
      skips the machine), then the fab files are stored, then after `printSeconds` it calls `markDone(jobId,
      hashJson(fabManifest))`;
    - **Idempotency:** the same `paymentRef` again gives the same 200. A different payment for an already-paid job
      gives 409 `ALREADY_PAID`.

- [ ] **Step 1: Write the failing tests:**
  - **`quote.test.ts`:** the mill quote has `amount "67640000"`. The sim with `cheat 1.4` has `amount "54348000"` and
    `breakdown` totals of `38820000`. Two calls with the same inputs give deep-equal results.
  - **`print.test.ts`** (fake board, registry and pipeline):
    - **Review Focus 2:** an unfinalized job gives 409 `JOB_NOT_FINALIZED`.
    - **A paid print:** gives `markPrinting` then `markDone`.
    - **Review Focus 3:** `setText` the rate card between the 402 and the paid retry. The retry gets a fresh 402 with
      the new `rateCardBlock`, and no print starts.
    - **Review Focus 4:** a replayed `paymentRef` gives 200 with no second `markPrinting`. A second, different payment
      gives 409 `ALREADY_PAID`.
- [ ] **Step 2:** `pnpm -F @fabswarm/manufacturer test`. Expected: FAIL.
- [ ] **Step 3: Implement.** The quote reads the **current** card and block from the registry on every request.
- [ ] **Step 4:** `pnpm -F @fabswarm/manufacturer test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git add agents/manufacturer && git commit -m "manufacturer: 402 quotes from the rate card, cheat mode, idempotent paid print"`

### Task W9: Agent kit: budget and client tools

**Files:**
- Create: `packages/agent-kit/package.json` (`@fabswarm/agent-kit`, `bin: { "fabswarm-kit": "dist/main.js" }`, deps
  `@modelcontextprotocol/sdk@^1.32`, zod), `src/budget.ts`, `src/state.ts`, `src/client.ts`, `src/server.ts`,
  `src/main.ts`, `packages/agent-kit/AGENTS.md`, `packages/agent-kit/skills/fabswarm/SKILL.md`
- Test: `packages/agent-kit/test/budget.test.ts`, `client.test.ts` (against the in-process api, manufacturers with fake
  pipeline)

**Interfaces:**
- Consumes: all the local adapters, `verifyQuote`, `mergeRules`, `hashJson`, `Draft`.
- Produces:
  - `class BudgetGuard { constructor(policy, state) ; check(amount: number, jobId: number): { ok: boolean; reason?: "PER_BOARD" | "PER_DAY" | "ALREADY_PAID" | "BOUNTY" } ; record(amount, jobId) }`
    - `state` is persisted at `$PCBX_KIT_HOME/state.json` (default `~/.fabswarm-kit`) as `{ paidJobs, spentByDay, salts }`.
  - Client functions, each taking `ctx = { apiUrl, account, ports, budget }`:
    - `postJob(ctx, draft, bountyTinybar, durations: {commitMin, revealMin, scoreMin})`
    - `getQuotes(ctx, jobId) → [{ manufacturer, req, verdict: ReturnType<typeof verifyQuote> }]`
    - `payAndPrint(ctx, jobId, manufacturer)`
    - `jobStatus(ctx, jobId)`
    - `printStatus(ctx, jobId)`
    - `doctor(ctx)`
    - `budgetStatus(ctx)`
  - MCP server (`createServer(ctx)`): registers the HLD §11.6 client tools with zod input schemas. The `instructions`
    field contains the workflow and the sentence **"Never pay an unverified quote."**
  - `main.ts` uses a stdio transport. Env: `PCBX_API_URL`, `PCBX_AGENT_KEY`, `PCBX_KIT_HOME`, `PCBX_BUDGET` (JSON).

- [ ] **Step 1: Write the failing tests:**
  - **`budget.test.ts`:** per-board, per-day and bounty limits; `ALREADY_PAID` after `record` (**Review Focus 4**);
    the day rolls over at UTC midnight.
  - **`client.test.ts`:**
    - **`postJob`:** reads `eth.fabswarm.manufacturers`, merges their rules with the draft limits, uploads the draft and
      rules, and the job exists with `rulesHash == hashJson(merged)`.
    - **`getQuotes` on a finalized job:** mill verdict `ok`, sim verdict `ok:false` with `AMOUNT`, and sim's amount
      lower than mill's.
    - **`payAndPrint(..., "sim.fabswarm.eth")`:** throws `/unverified quote/` and makes no ledger transfer.
    - **`getQuotes`:** posts one signed `QuoteLog` per manufacturer (the sim's with `ok:false`, reasons `["AMOUNT"]`).
    - **`payAndPrint(..., "mill.fabswarm.eth")`:** pays exactly `67640000`, and the job reaches `Printing`.
    - **Review Focus 3:** with the card changed between `getQuotes` and `payAndPrint`, `payAndPrint` re-fetches and
      re-verifies, and fails `CARD_STALE` or pays the new correct amount. It never pays the old one.
    - **The budget:** a `maxPerBoard` of `10000000` makes `payAndPrint` throw `/ask the human/`.
- [ ] **Step 2:** `pnpm -F @fabswarm/agent-kit test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `payAndPrint` always gets a fresh 402, runs `verifyQuote`, then `BudgetGuard.check`, then pays, then retries with
    `PAYMENT-SIGNATURE`, then `record`.
  - Copy the HLD §11.6 tool table into `AGENTS.md` and `SKILL.md` (frontmatter `name: fabswarm`, `description`).
- [ ] **Step 4:** `pnpm -F @fabswarm/agent-kit test`. Expected: PASS. Then `pnpm -F @fabswarm/agent-kit build &&
  claude mcp add --transport stdio fabswarm -- node packages/agent-kit/dist/main.js`, and in Claude Code `/mcp` lists
  `fabswarm` with 7 tools.
- [ ] **Step 5: Commit:** `git add packages/agent-kit && git commit -m "agent-kit: budget guard, client tools, MCP server over stdio"`

### Task W10: Agent kit: designer tools

**Files:**
- Create: `packages/agent-kit/src/designer.ts`
- Modify: `packages/agent-kit/src/server.ts` (register the designer tools)
- Test: `packages/agent-kit/test/designer.test.ts`

**Interfaces:**
- Consumes: `commitment`, `HttpJobBoard`, `/files`, the verifier 402 flow, `state.salts`.
- Produces:
  - `listOpenJobs(ctx) → JobView[]` (state `Commit`)
  - `getJob(ctx, jobId) → { job, draft, rules }` (draft and rules fetched and hash-checked against
    `draftHash`/`rulesHash`; a mismatch throws `/hash mismatch/`)
  - `commitLayout(ctx, jobId, layoutPath)`: random 32-byte salt stored in `state.salts[jobId]`; commits the
    `commitment(jobId, account.address, hashBytes(file), salt)`
  - `revealLayout(ctx, jobId)`: uploads the file, then reveals
  - `requestVerification(ctx, jobId) → { reportHash, report }` (pays the verifier through the same 402 path, with
    the verifier price under the budget)
  - MCP tools: `list_open_jobs`, `get_job`, `commit_layout`, `reveal_layout`, `request_verification`.

- [ ] **Step 1: Write the failing tests:**
  - **Commit and reveal:** a commit then reveal round-trips through the in-process api.
  - **Reveal without a commit:** throws `/no commitment/`.
  - **`getJob`:** with a tampered draft file served, throws `/hash mismatch/`.
  - **`requestVerification`:** with a fake verifier, pays `10000000` and returns the report.
- [ ] **Step 2:** `pnpm -F @fabswarm/agent-kit test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `pnpm -F @fabswarm/agent-kit test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git add packages/agent-kit && git commit -m "agent-kit: designer tools with commit-reveal and paid verification"`

### Task H6: Designer runners (naive, greedy, llm)

**Files:**
- Create: `agents/designers/package.json`, `src/run.ts`, `src/strategies.ts`, `src/llm.ts`
- Test: `agents/designers/test/strategies.test.ts`, `llm.test.ts`

**Interfaces:**
- Consumes: the W10 designer functions, `runPipeline` (`place`, `build`, `route`, `verify`).
- Produces:
  - `pnpm -F @fabswarm/designers start -- --strategy naive|greedy|llm`. Env: `PCBX_AGENT_KEY`, `PCBX_API_URL`,
    `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` (llm only).
  - It polls `listOpenJobs` every 5 s. For each new job: design, local verify, `commitLayout` before `commitDl`, then
    after `commitDl` `revealLayout` and `requestVerification`.
  - `designOnce(strategy, draft, rules, workdir): Promise<{ layoutPath: string; report: Report } | null>`
    - **naive:** `place naive`, then `build`, then `route`.
    - **greedy:** `place greedy --gap g`, with g growing from `minClearance+200` by 100 until routed (at most 6 tries).
    - **llm:** asks the model for placement JSON (OpenAI-compatible `/chat/completions`, `response_format` JSON), with
      footprint sizes and the net list in the prompt. It validates the answer with a zod `Placement` schema, then
      builds and routes. On failure it sends the error back, up to 3 tries in total.
  - It returns the best passing local result, or `null`.

- [ ] **Step 1: Write the failing tests:**
  - **`strategies.test.ts`** (fake `runPipeline`): greedy retries with growing gaps until the fake reports routed. It
    gives up after 6 tries and returns `null`.
  - **`llm.test.ts`** (fake fetch): an invalid JSON answer is retried. After 3 failures it returns `null`. A valid
    answer goes to `build`.
- [ ] **Step 2:** `pnpm -F @fabswarm/designers test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** `pnpm -F @fabswarm/designers test`. Expected: PASS. Then a manual run against a seeded job
  (W12 seed): all three commit before `commitDl`.
- [ ] **Step 5: Commit:** `git add agents/designers && git commit -m "designers: naive, greedy and LLM-guided runners"`

### Task W11: Website

**Files:**
- Create: `web/` (Next.js app router, TypeScript), `web/app/page.tsx` (job board), `web/app/jobs/[id]/page.tsx`
  (timeline), `web/app/flow/page.tsx` (money flow), `web/app/m/[name]/page.tsx` (manufacturer),
  `web/app/kit/page.tsx`, `web/lib/api.ts`, `web/lib/timeline.ts`
- Test: `web/test/timeline.test.ts` (vitest)

**Interfaces:**
- Consumes: `GET /jobs`, `/jobs/:id`, `/events`, `/events/stream`, `/ledger/balances`, `/registry/...`, `/files/:hash`.
- Produces:
  - `buildTimeline(job: JobView, events: BoardEvent[], quoteLogs?): TimelineStep[]`, one step per §6.9 state change
    plus Payment events.
  - Each step is `{ label, at, proof: { kind: "hash" | "ledgerTx" | "command"; value: string } }`.
  - The `/jobs/[id]` page shows the steps with their proof and a copy button for the
    `docker run fabswarm-pipeline:dev verify …` command, with the real hashes filled in.
  - `/flow` lists Payment events as from → to, the reason, and the amount in HBAR (tinybars / 1e8, 4 decimals).
    `QuoteLog` events with `ok:false` show as a red "REFUSED, no payment" row with the quoted and expected amounts.
  - `/m/[name]` shows the current rules, the rate card and the rate-card history (block, value).
  - SIMULATED is shown as a red badge wherever `agent-context` starts with "SIMULATED".

- [ ] **Step 1: Write the failing test:** `buildTimeline` on a fixture JobView that went through the whole cycle
  returns labels in the order Posted, Committed ×3, Revealed ×3, Scored ×3, Finalized, PrintStarted, PrintDone, and
  includes the bounty Payment with `kind: "ledgerTx"`.
- [ ] **Step 2:** `pnpm -F web test`. Expected: FAIL.
- [ ] **Step 3: Implement** `timeline.ts` and the pages. Use server components that fetch `PCBX_API_URL`, and a small
  client component for the SSE refresh.
- [ ] **Step 4:** `pnpm -F web test`. Expected: PASS. Then `pnpm -F web dev`, open each page against the seeded API,
  and check by eye that the refusal and both payments appear on `/flow`.
- [ ] **Step 5: Commit:** `git add web && git commit -m "web: job board, timeline with proofs, money flow, manufacturer pages"`

### Task W12: Demo seed, end-to-end test, AI disclosure

**Files:**
- Create: `scripts/dev-keys.ts` (writes `.env.local` with fresh keys for client, d1–d3, verifier, mill, sim, operator;
  git-ignored), `scripts/seed.ts`, `scripts/demo.sh` (starts api, verifier, mill, sim, 3 designers and web),
  `tests/e2e/cycle.test.ts`, `docs/AI_USAGE.md`, `README.md` (with the pre-kickoff disclosure from `context.md`)

**Interfaces:**
- Consumes: everything.
- Produces:
  - **`pnpm seed`:** sets the registry addresses and `hedera-account` from `.env.local` addresses, faucets the seed
    amounts, and prints the names and addresses.
  - **`pnpm demo`:** runs the full local stack. **`pnpm e2e`** runs the cycle test against the real pipeline image.

- [ ] **Step 1: Write the failing e2e test** (`PCBX_DOCKER=1`; starts api, verifier, mill and sim in-process on port
  0; runs the 3 designers' `designOnce` + commit/reveal/verify directly; deadlines of 60/60/60 s with a fake clock on
  the board and real time for the pipeline):
  - `finalize` gives a winner whose `areaMm2` is the minimum among passing scores.
  - `getQuotes`: sim is refused with `AMOUNT`, mill `ok`.
  - `payAndPrint(mill)`: the job reaches `Done`.
  - **Ledger at the end:**
    - the client has paid exactly bounty + 67640000;
    - the winner has received the bounty;
    - the verifier has received 10000000 × (number of verifications);
    - the sim has received 0.
- [ ] **Step 2:** `PCBX_DOCKER=1 pnpm e2e`. Expected: FAIL.
- [ ] **Step 3: Implement** the scripts, and write `AI_USAGE.md` (tools used, which files had AI help, and that the
  plan and specs are in `docs/`).
- [ ] **Step 4:** `PCBX_DOCKER=1 pnpm e2e`. Expected: PASS. Then `pnpm demo`, and by hand: in Claude Code with the kit,
  ask "make me a breakout board for a 4-pin sensor with a status LED". The agent posts, waits, gets quotes, refuses
  the sim, pays the mill, and `/flow` shows every payment.
- [ ] **Step 5: Commit:** `git add scripts tests docs/AI_USAGE.md README.md package.json && git commit -m "demo: seed, local stack script, end-to-end cycle test, AI usage disclosure"`

---

## After phase 1 (not in this plan)

- **Phase 2, Hedera:**
  - a `JobBoard.sol` with the same functions and error names as `BoardError`;
  - `HederaJobBoard implements JobBoardPort`;
  - `X402Payments` / `X402Verifier` with `@x402/hedera`;
  - mirror-node events.
  - The ports, the error codes, the commitment encoding and the 402 header names are already final.
- **Phase 3, ENS:** `EnsRegistry implements RegistryPort`; `block` becomes the Sepolia block of `TextUpdated`.
- **Phase 4, the real machine:** pcb2gcode, clamps, armed switch, GRBL driver in the manufacturer agent.
