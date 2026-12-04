# web: the pcbx website (issue #8, plan task W11)

A Next.js (App Router, TypeScript) site that lets a stranger watch a PCB job happen and check every claim.
Everything is read live from the market API (`services/api`); nothing is stored or hard-coded here except the
HLD's constants (record keys, the `verifier.<root>` name rule, the ①–④ flow marks).

| Page | What it shows |
|---|---|
| `/` | The job board: state, bounty, the three deadlines, designers at each stage, winner, quotes (refused / accepted / who was paid), last activity. A one-line "latest refusal" on top. |
| `/jobs/[id]` | The job's states as a strip, the **quote check** (one receipt per quote: the rate card times the board, recomputed here, next to what was quoted), and the **timeline**: one step per state change, each with its proof (a hash with a link to the file, a ledger tx, or a copyable `docker run … verify` script). |
| `/flow` | Money flow: every Payment as from → to, reason, HBAR, tagged ①–④ and ↺; every refused quote as a red **REFUSED, no payment** row with the quoted and expected amounts; balances. |
| `/m/[name]` | Any registry name: records, rules, rate card and its hash, **rate-card history** (block, value, what changed), the quotes it was checked on. |
| `/kit` | Install instructions for the agent kit (Claude Code, Claude Desktop, Cursor; ChatGPT marked "later"), and the rule "Never pay an unverified quote." |
| `/api/events` | Same-origin proxy of the API's SSE stream (`GET /events/stream`; the API sends no CORS headers). |

**SIMULATED is always a red badge** wherever a name's `agent-context` record starts with `SIMULATED` (names in
tables, the navigation, receipts, the page title).

## Run it

```
pnpm install
# the API (services/api), in another terminal:
PCBX_DEV_FAUCET=1 PCBX_OPERATOR_TOKEN=demo-token PCBX_VERIFIER_ADDRESS=0x00000000000000000000000000000000000000fe \
  pnpm -F @pcbx/api start
pnpm -F web dev            # http://localhost:3000
pnpm -F web build && pnpm -F web start
```

| Env | Default | Meaning |
|---|---|---|
| `PCBX_API_URL` | `http://localhost:8787` | Where this server reads the market from |
| `PCBX_PUBLIC_API_URL` | `PCBX_API_URL` | What a visitor's browser/shell can reach: file links and the copyable commands. Set it when the site reaches the API on a private address |
| `PCBX_ROOT_NAME` | `pcbx.eth` | The registry's parent name (the lists live on it, the verifier is `verifier.<root>`) |

Other port: `pnpm -F web exec next dev -p 3100`.

## Fill it with data

`scripts/demo-data.ts` runs one whole cycle against a running API (about 15 s, the deadlines are real time):

```
PCBX_OPERATOR_TOKEN=demo-token node web/scripts/demo-data.ts        # API on :8787
PCBX_API_URL=http://localhost:18790 PCBX_OPERATOR_TOKEN=demo-token node web/scripts/demo-data.ts
```

It gives the registry names their `addr` records, funds a client and three designers from the dev faucet, uploads
a draft, the merged rules, layouts, reports and a photo, then runs: **job 1** (three designers commit, reveal, pay
the verifier fee ③ and are scored; the smallest passing board wins ④; the client agent signs a verdict on each
quote: the SIMULATED manufacturer's 0.54348 is refused because its own card says 0.3882, the mill's 0.6764 matches
and is paid ②; the print starts and finishes), **job 2** (a failing layout, so the bounty is refunded ↺) and
**job 3** (left open). Flags `--skip-refund-job`, `--skip-open-job`; env is documented at the top of the file.
Rerunning is safe for the registry and the faucet (it only sets what differs and tops up the shortfall) but posts
three more jobs.

**Honesty:** the layout files, the reports and the photo are synthetic placeholders written by the script, not output
of the KiCad pipeline (which does not exist yet). The reports are valid against core's `Report` schema, and the
prices on the receipts are computed from them. Everything else goes through the real API.

## Test it

```
pnpm -F web test           # vitest: 186 tests in test/
pnpm -F web typecheck
pnpm -F web build
pnpm -F web coverage       # lib/ only: ~98% statements, ~91% branches
```

The logic lives in `lib/` as pure functions, tested against typed fixtures in `test/fixtures/`:
`timeline.ts` (`buildTimeline`), `money.ts` (HBAR formatting, ①–④ classification), `names.ts` (address → name book,
SIMULATED detection), `quotes.ts` (receipts, headline), `flow.ts`, `board.ts`, `phases.ts`, `registry.ts`,
`reports.ts`, `verifyCommand.ts`, `events.ts`, `format.ts`, `api.ts` (HTTP client over core's adapters),
`loaders.ts` (what each page fetches, tested against an in-memory API). Components are thin and only render.

### By hand (what to click, what to expect)

Start the API and the site, run the demo-data script, then:

1. **`/`** shows jobs 3 (Commit), 2 (Refunded), 1 (Done). Job 1 has a winner `d3.pcbx.eth`, "1 refused 1 accepted" and
   "paid mill.pcbx.eth 0.6764 HBAR". The pink band names `sim.pcbx.eth` with a red SIMULATED badge. The nav shows the
   same badge. Top right says **live** within a second.
2. **`/jobs/1`**: the sim's receipt has a red frame and a stamp "REFUSED, no payment", the quoted 0.54348 struck
   through, "0.15528 HBAR over its own card (×1.4)", and above it the arithmetic (0.3 + 0.0812 + 0.007 = 0.3882).
   The mill's receipt is green, stamped PAID ② with its ledger tx, "Equals rate card × board". Hover any amount for
   the exact tinybars. "hash recomputed here, it matches" appears only when the page hashed the report bytes itself.
   The timeline runs Posted, Bounty escrowed ①, Committed ×3, Revealed ×3 with Verification fee ③ and Scored after each,
   Bounty to the winner ④, Finalized, the two quote verdicts, Print payment ②, PrintStarted, PrintDone. Open
   "Verify it yourself" under a Scored step and press **Copy**: the script fetches the three inputs by hash, runs
   `docker run --rm --network none … pcbx-pipeline:dev verify …` with that job's real hashes, and says which
   hash the output must have. "open file" on a hash opens `GET /files/<hash>` on the API.
3. **`/flow`**: ledger rows per job (job 1: ①, ③×3, ④, the red refusal row, ②), job 2 ends with ↺, funding last,
   balances at the bottom. Click "See the arithmetic" on the red row: it jumps to the receipt.
4. **`/m/sim.pcbx.eth`** and **`/m/mill.pcbx.eth`**: rules, rate card in HBAR and tinybars, the card hash, history.
   Change the mill's card and reload: a new block appears with what changed, and job 1's receipt still uses the
   version that was in force when the quote was checked.
   ```
   curl -X PUT localhost:8787/registry/mill.pcbx.eth/text/eth.pcbx.pcb.ratecard -H 'authorization: Bearer demo-token' \
     -H 'content-type: application/json' -d '{"value":"{\"base\":50000000,\"perCm2\":2500000,\"perExtraLayer\":30000000,\"perHole\":100000,\"v\":1}"}'
   ```
5. **`/kit`**: the three install blocks with Copy buttons; ChatGPT says it needs the hosted HTTP endpoint (later).
6. **Live updates**: leave `/flow` open and run `curl -X POST localhost:8787/ledger/faucet -H 'content-type: application/json'
   -d '{"address":"0x00000000000000000000000000000000000000c1","amount":5}'`. A row appears within a second and the
   chip reads "live: Payment". Stop the API: pages say how to start it; the chip reads "reconnecting" and recovers.
7. Keyboard: Tab shows a ring on every control; the code blocks are focusable to scroll. With reduced motion on, the
   refusal stamp does not animate.

## Design

**Brief (assumed, nothing confirmed):** the subject is a market where a stranger can verify a PCB deal. The audience
is hackathon judges and developers installing the agent kit. The primary job is to make "every number can be
recomputed" feel true: proofs, hashes, copy-and-run commands, the refused cheater, the money paths.

**Plan, pass 1 (first instincts, then judged against the brief):**
a near-black page with one acid accent and monospace everywhere; a cream paper page with a serif and a terracotta
accent; a grid of identical rounded cards with soft shadows. All three are what a generated "crypto dashboard" looks like,
and none says anything about a circuit board or an invoice.

**Plan, pass 2 (what was built):**

- **Colour** (light by default, a dark variant follows `prefers-color-scheme`): silkscreen paper `#F3F4F1`, resist ink
  `#16211B`, solder-mask green `#0C5C3A` (only for what is verified, paid or a link), copper `#B3622B` (only for
  the timeline's trace, the pads, "cheapest on offer"), refusal red `#C2183B` (only for refusals and the SIMULATED badge),
  laminate `#E7E9E3` and line `#CDD1C9` for surfaces. Red and green never carry meaning alone: refusals also have a stamp,
  a struck-through amount, a heavier frame and the words "REFUSED, no payment"; paid has "PAID ②" and the matching sum.
- **Type:** Archivo Variable (self-hosted through `@fontsource-variable`, no network needed). Its width axis does the
  work: titles at 76% width and weight 800 read like silkscreen legends, the body is 100%. Martian Mono Variable at 78%
  width is used only for things that are literally code: hashes, ids, commands. Amounts are Archivo with tabular
  figures.
- **Layout:** one left-aligned column up to 72 rem, a 16 px gutter on phones. Tables are ruled with hairlines (structure
  that groups, not decoration) and become stacked blocks under 52 rem. The job page is a header (facts and the state
  strip), the quote check, then the timeline: result first, evidence trail after.
- **The one loud thing:** the refusal receipt. It is a till receipt with a torn edge, a red frame, a stamp that lands
  once when the page loads, the price built line by line from the manufacturer's own card, and the quoted amount
  struck through beneath it. Its honest neighbour has the same shape in green and calm. Everything else is quiet.
- **The timeline is a copper trace:** a vertical rail with a pad at every step (a ring for state changes, a diamond for
  money, a solid red pad for a refusal). It encodes the sequence, which is what the content is.

**Review against the brief, and what changed:**

- A pale green-grey page with a green accent reads like a wellness brand. Changed the paper to a near-neutral grey and kept
  green out of decoration; the board's identity comes from the copper trace and the receipts instead.
- A numbered 01/02/03 sequence for the install steps would be decoration, because the three clients are alternatives, not
  steps. They are headed by name, and the only numbers on the site are the HLD's ①–④.
- "Latest refusal" on the front page could have been a big number with a gradient. It is one sentence with the real
  amounts, linking to the receipts.
- Mono for every small label was the generic move; mono is kept for hashes and commands only.
- No fade-in on sections, no hover lifts. The only non-user motion is the stamp landing and a pulse on the live dot when an
  event arrives, both disabled by `prefers-reduced-motion`.

## Notes and limits

- **No client-side copy of the data.** Each SSE event only calls `router.refresh()`, so what is on screen is what the API says.
  The stream starts after the newest event the page rendered (`?since=`) and reconnects with `Last-Event-ID`. A
  state that changes with time alone (Commit → Reveal → Scoring at a deadline) emits no event, so the state strip
  updates on the next event or a reload.
- **The API is not trusted.** Files fetched by hash (the verifier's report) are re-hashed here and flagged if the bytes do not
  match. Everything pasted into a shell is quoted (`lib/verifyCommand.ts`).
- **Timeline order.** Events are shown in the order the API logged them, except that a job's bounty payment (which the API logs
  before `JobPosted`) is shown right after Posted.
- **Names.** Resolved through `eth.pcbx.manufacturers`, `eth.pcbx.designers` and `verifier.<root>`. The client agent has no
  registry name in phase 1, so it is shown as its raw address marked "unlisted".
- `compress: false` in `next.config.ts` keeps `next start` from buffering the event stream; on Vercel the platform handles it.
- `@pcbx/core` ships TypeScript source: `transpilePackages: ["@pcbx/core"]`. Only the browser-safe main entry is imported.
