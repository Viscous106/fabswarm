# web: the fabswarm website (issue #8, plan task W11)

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
| `/control` | **The control panel** (off unless `PCBX_WEB_CONTROLS=1`; localhost only, or behind an access code, `PCBX_CONTROL_CODE`, on a public site): service health, post a job from a preset, watch its phases with a countdown, finalize, compare quotes against each rate card, pay a verified one, follow the print, an autopilot for the whole cycle, and a log of what it did. See "Control panel" below. |
| `/stack` | Which adapters are active (local ledger, job board and registry in phase 1) and what phases 2 to 4 swap in. |
| `/api/events` | Same-origin proxy of the API's SSE stream (`GET /events/stream`; the API sends no CORS headers). |

**SIMULATED is always a red badge** wherever a name's `agent-context` record starts with `SIMULATED` (names in
tables, the navigation, receipts, the page title).

## Run it

```
pnpm install
# the API (services/api), in another terminal:
PCBX_DEV_FAUCET=1 PCBX_OPERATOR_TOKEN=demo-token PCBX_VERIFIER_ADDRESS=0x00000000000000000000000000000000000000fe \
  pnpm -F @fabswarm/api start
pnpm -F web dev            # http://localhost:3000 (read-only site)
pnpm -F web dev:local      # the same, bound to 127.0.0.1 only (use this with the control panel)
pnpm -F web build && pnpm -F web start
```

| Env | Default | Meaning |
|---|---|---|
| `PCBX_API_URL` | `http://localhost:8787` | Where this server reads the market from |
| `PCBX_PUBLIC_API_URL` | `PCBX_API_URL` | What a visitor's browser/shell can reach: file links and the copyable commands. Set it when the site reaches the API on a private address |
| `PCBX_ROOT_NAME` | `fabswarm.eth` | The registry's parent name (the lists live on it, the verifier is `verifier.<root>`) |
| `PCBX_EXPLORER_TX_URL` | unset | A block-explorer template with `{tx}`, e.g. `https://hashscan.io/testnet/transaction/{tx}`. Set: every chain transaction reference (EVM or Hedera hash, Hedera transaction id) on `/jobs/[id]` and `/flow` is a link; local ledger and event ids (`L-7`, `E-3`) never are. Unset (phase 1): nothing is linked. |
| `PCBX_WEB_CONTROLS` | unset | `1` turns the control panel on. Anything else, or unset: `/control` only says how to enable it |
| `PCBX_CHAIN_RPC_URL`, `PCBX_JOBBOARD_ADDRESS` (+ optional `PCBX_CHAIN_ID`, `PCBX_CHAIN_UNITS`) | unset | Chain mode for the control panel only: with both set, its client signs on that chain (adapter-evm's `chainPortsFromEnv`) instead of using the API's board and ledger. One of the two alone is refused. The pages themselves read the API's `/health` to learn the mode and the escrow contract (`make demo-chain` sets all of it) |
| `PCBX_ENV_FILE` | `.env.local` here, then `../.env.local` | The env file with `PCBX_KEY_CLIENT` (what `pnpm keys` writes). Read on the server only |
| `PCBX_KIT_HOME` | a new directory under the OS temp dir per run | The control panel's own kit home (budget file, lock). It never uses `~/.fabswarm-kit` |

Other port: `pnpm -F web exec next dev -p 3100`.

**The website must read the same address the API listens on.** `make demo` does this for you (one setting,
`PCBX_API_PORT`, for both). Started on its own, the website reads `PCBX_API_URL` (default `http://localhost:8787`), so
when the API runs anywhere else, say so:

```
PCBX_API_PORT=8790 make demo                                  # the whole stack, API on :8790 (refuses to start if the port answers already)
DEMO_NO_WEB=1 PCBX_API_PORT=8790 make demo                    # or without its website, then in another terminal:
PCBX_API_PORT=8790 make web                                   # same as PCBX_API_URL=http://localhost:8790 pnpm -F web dev
PCBX_API_URL=http://localhost:8790 PCBX_WEB_CONTROLS=1 pnpm -F web dev:local   # with the control panel
```

If another program already uses port 8787, the site does not crash: every page says "Something else is answering at
http://localhost:8787: it is not the fabswarm API", with the request it made, the status it got and these commands. The
layout checks `GET <PCBX_API_URL>/health` on every render and shows one line when it is not the market API (nothing
listening, another program, or a chain-mode API whose indexer is behind: 503 `{ ok: false, lagging, mode: "chain" }`).
`lib/apiProblem.ts` tells these apart.

## Control panel

`/control` lets the owner drive the whole market by clicking, so a human can test every claim without a terminal.

```
DEMO_NO_WEB=1 make demo                      # terminal 1: API, verifier, mill, sim, three designers (no website)
PCBX_WEB_CONTROLS=1 pnpm -F web dev:local    # terminal 2: the website with the panel on, bound to 127.0.0.1
                                             # (API not on :8787? prefix PCBX_API_URL=http://localhost:<PCBX_API_PORT>)
# open http://localhost:3000/control
```

(`make demo` without `DEMO_NO_WEB=1` also starts a website on :3000, but without the flag; stop it, or run the controlled one on another port with `pnpm -F web exec next dev -H 127.0.0.1 -p 3100`.)

What to click: **Services** shows API, verifier and both manufacturers up or down (the sim carries the red SIMULATED badge) and what each designer last did. **Post job** (a preset draft, a bounty in HBAR, a window length in whole minutes) shows the job with a countdown to the current deadline and the designers' commit, reveal and score as they arrive. **Finalize** switches on when the score window closes (if no layout passed it offers **Refund bounty** instead). **Get quotes** lists each manufacturer's quoted amount next to the amount recomputed from its own rate card, with the refused one in red and its receipt; **Pay this quote** exists only on verified rows. After paying, the page follows the print to Done. **Run autopilot** does all of that on the server with the same rule as `scripts/src/autopilot.ts` (pay the cheapest quote that verified); only one run at a time. **Last actions** lists every step with its payment reference and links to `/jobs/[id]` and `/flow`.

How it is kept safe:

- Everything runs on the server (Next server actions, `app/control/actions.ts`) through the agent kit's client functions (`createCtx`, `postJob`, `getQuotes`, `payAndPrint`, `jobStatus`). Its budget guard and "never pay an unverified quote" apply unchanged, and its refusals (`BudgetError`, "does not verify") are shown word for word.
- **Off unless `PCBX_WEB_CONTROLS=1`.** Then only for requests whose `Host`, `x-forwarded-for`, `x-forwarded-host`, `x-real-ip` and `Forwarded` are all loopback; anything else is refused.
- **Public site: `PCBX_CONTROL_CODE`** (at least 8 characters) replaces the localhost rule with an access code. The unlock form compares it in constant time, allows 8 wrong codes per 10 minutes, and sets an
  httpOnly, secure, SameSite=Strict cookie that holds an HMAC of the code (never the code); the same-origin and CSRF checks still apply to every mutation. In this mode the autopilot, quotes, paying and printing are
  refused (the manufacturers run elsewhere). `PCBX_API_TOKEN` is sent, to the API's own origin only, on non-read requests (the draft and rules uploads). `test/control-gate.test.ts`.
- Every mutation must pass: Next's own Origin-vs-Host check on server actions, then this site's own check (same Origin as Host, `Sec-Fetch-Site: same-origin`) and a per-process CSRF token printed into the page. Next does not expose the socket address, so the header checks are best effort: **run with `pnpm -F web dev:local` (`-H 127.0.0.1`)** so nothing off the machine can connect at all.
- The client key is read from the env file on the server, handed to the kit, and never put in a response, the HTML or the bundle. All text leaving the server is redacted against every secret in the env file, and only messages (never stacks) are returned. `test/control-service.test.ts` scans results, the log, the autopilot state and the rendered forms for them.
- The panel has its own kit home. Restarting the website starts a fresh budget file (like the autopilot script); if you keep the API database but restart the website, set `PCBX_KIT_HOME` to a fixed directory so earlier payments are remembered.
- The autopilot is a background promise in the Node process: it needs a long-running server (`next dev` or `next start`), not a serverless host.
- In chain mode (see `make demo-chain` in the root README) the same panel signs real transactions on the chain: the contract address reads as "escrow" on `/flow` and `/jobs/[id]`, "Where the money is now" says balances are on the chain (this site keeps no ledger to list them from), deferred payouts and withdrawals have their own marks (⏸, ⇩), and the services strip shows "catching up" (not "down") while the API's indexer is behind the chain.
- In phase 1 the simulated mill records the hash of its fab manifest as the print's "photo", so the page shows that hash, not an image.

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
pnpm -F web test           # vitest: 446 tests in test/
pnpm -F web typecheck
pnpm -F web build
pnpm -F web coverage       # lib/ only: ~98% statements, ~91% branches
```

The logic lives in `lib/` as pure functions, tested against typed fixtures in `test/fixtures/`:
`timeline.ts` (`buildTimeline`), `money.ts` (HBAR formatting, ①–④ classification), `names.ts` (address → name book,
SIMULATED detection), `quotes.ts` (receipts, headline), `flow.ts`, `board.ts`, `phases.ts`, `registry.ts`,
`reports.ts`, `verifyCommand.ts`, `events.ts`, `format.ts`, `api.ts` (HTTP client over core's adapters),
`loaders.ts` (what each page fetches, tested against an in-memory API), `explorer.ts` (transaction links), and under `lib/control/` the control panel: `guard.ts` (flag, localhost, same-origin, CSRF), `secrets.ts`, `forms.ts` and `presets.ts`, `clock.ts` (countdown and phase), `quoteTable.ts` (the comparison and the autopilot rule), `health.ts`, `autopilot.ts`, `service.ts` (the guarded actions), `loaders.ts`, and `kit.ts` / `runtime.ts` (the wiring, not unit-tested; exercised by a real run). Components are thin and only render.

### By hand (what to click, what to expect)

Start the API and the site, run the demo-data script, then:

1. **`/`** shows jobs 3 (Commit), 2 (Refunded), 1 (Done). Job 1 has a winner `d3.fabswarm.eth`, "1 refused 1 accepted" and
   "paid mill.fabswarm.eth 0.6764 HBAR". The pink band names `sim.fabswarm.eth` with a red SIMULATED badge. The nav shows the
   same badge. Top right says **live** within a second.
2. **`/jobs/1`**: the sim's receipt has a red frame and a stamp "REFUSED, no payment", the quoted 0.54348 struck
   through, "0.15528 HBAR over its own card (×1.4)", and above it the arithmetic (0.3 + 0.0812 + 0.007 = 0.3882).
   The mill's receipt is green, stamped PAID ② with its ledger tx, "Equals rate card × board". Hover any amount for
   the exact tinybars. "hash recomputed here, it matches" appears only when the page hashed the report bytes itself.
   The timeline runs Posted, Bounty escrowed ①, Committed ×3, Revealed ×3 with Verification fee ③ and Scored after each,
   Bounty to the winner ④, Finalized, the two quote verdicts, Print payment ②, PrintStarted, PrintDone. Open
   "Verify it yourself" under a Scored step and press **Copy**: the script fetches the three inputs by hash, runs
   `docker run --rm --network none … fabswarm-pipeline:dev verify …` with that job's real hashes, and says which
   hash the output must have. "open file" on a hash opens `GET /files/<hash>` on the API.
3. **`/flow`**: ledger rows per job (job 1: ①, ③×3, ④, the red refusal row, ②), job 2 ends with ↺, funding last,
   balances at the bottom. Click "See the arithmetic" on the red row: it jumps to the receipt.
4. **`/m/sim.fabswarm.eth`** and **`/m/mill.fabswarm.eth`**: rules, rate card in HBAR and tinybars, the card hash, history.
   Change the mill's card and reload: a new block appears with what changed, and job 1's receipt still uses the
   version that was in force when the quote was checked.
   ```
   curl -X PUT localhost:8787/registry/mill.fabswarm.eth/text/eth.fabswarm.pcb.ratecard -H 'authorization: Bearer demo-token' \
     -H 'content-type: application/json' -d '{"value":"{\"base\":50000000,\"perCm2\":2500000,\"perExtraLayer\":30000000,\"perHole\":100000,\"v\":1}"}'
   ```
5. **`/kit`**: the three install blocks with Copy buttons; ChatGPT says it needs the hosted HTTP endpoint (later).
6. **Live updates**: leave `/flow` open and run `curl -X POST localhost:8787/ledger/faucet -H 'content-type: application/json'
   -d '{"address":"0x00000000000000000000000000000000000000c1","amount":5}'`. A row appears within a second and the
   chip reads "live: Payment". Stop the API: pages say how to start it; the chip reads "reconnecting" and recovers.
7. Keyboard: Tab shows a ring on every control; the code blocks are focusable to scroll. With reduced motion on, the
   refusal stamp does not animate.

## Design

The look is taken from the team's chosen theme (Tryout-UI sample 03, "ui-ux-pro-max": a warm, illustrated booking site)
and carried over to a PCB market. Tokens live at the top of `app/globals.css`.

- **Colour:** cream `#FFF7ED` page, ink `#0F172A`, orange `#EA580C` / `#C2410C` as the brand (art, numerals, eyebrows,
  tints `#FFEDD5` and `#FED7AA`), blue `#2563EB` only for actions (pill buttons, links), red `#B91C1C` only for refusals
  and the SIMULATED badge, green `#15803D` only for verified and paid. Colour never carries meaning alone: a refusal also
  has the words "REFUSED, no payment", a struck-through amount and a stamp.
- **Type:** Amatic SC (headings) and Cabin (body), self-hosted through `@fontsource`, so no network is needed. Hashes,
  ids and commands use the system monospace. Amounts use tabular figures.
- **Home page:** the theme's landing rhythm. An illustrated hero (a board on the mill bed, three parallax layers,
  `components/Art.tsx`), three chapters (Design it, Check it, Make it) in deepening tints, the job board as cards,
  the manufacturers and the team as the theme's people cards with a fact line, a dark "check it yourself" band, and
  the orange closing call to action.
- **Inner pages:** the theme's booking layout. Numbered step cards (`.panel`) on the left, a navy-framed summary card on
  the right (`.summary`, sticky on wide screens). Quote receipts reuse the summary's dashed total line; a paid quote is
  framed green, a refused one red. Option cards (radio) for the control panel's drafts; the blue demo note for what is
  local or simulated (and, in chain mode, the mode line on `/stack`, `/flow` and `/control` and the "balances are on the
  chain" note); the striped dashed card for what is not available (a down service, ChatGPT), with a dashed orange
  "catching up" card while a chain-mode indexer is behind. When the API cannot be read, the page's panel is the red
  `.empty--down` card with the request, the answer and the commands, and the layout's self-check is a red line above
  the page (hidden on inner pages that already show the full panel).
- **Icons:** one set, 24 px grid, 2 px round stroke, drawn once as SVG symbols in the layout (`components/Icons.tsx`).
- **Motion:** a staggered entrance on page heads, cards that lift on hover, sections that fade up as they scroll into
  view, and the hero's parallax. Reveals are CSS scroll-driven animations (no script touches React's markup, so no
  hydration mismatch); browsers without them show everything at once. `components/Motion.tsx` only drives the parallax.
  All of it is off under `prefers-reduced-motion`.

## Host it for judging

**The plan is [`docs/HOSTING.md`](../docs/HOSTING.md) (issue #21).** The website runs on Render's free plan (`render.yaml`, control
panel OFF). The market API runs in its own Docker project on the always-on Hetzner box behind a Cloudflare quick tunnel (`deploy/hetzner`, started from a
copy of the laptop's database); HOSTING.md's status line says whether it is rolled out yet, and until then the site reads the laptop API through a tunnel (the fallback there).
The agents and the verifier always stay on the demo laptop (Render cannot run their `docker run` pipeline). The
blueprint also gives the website the public Hedera RPC (`PCBX_CHAIN_RPC_URL`, `PCBX_CHAIN_UNITS=hedera`), so `/flow` shows
balances read from the chain. ENS mode and x402 text are not in the blueprint: add `PCBX_REGISTRY=ens`, `PCBX_ENS_ROOT`,
`PCBX_ENS_FROM_BLOCK` and `PCBX_PAYMENTS=x402` in the Render dashboard only when the laptop demo runs the same modes. Render's free plan sleeps after 15 idle minutes: HOSTING.md step 8 keeps it awake with an external pinger.

Fallback without Render: run the site on the laptop next to the API, with the control panel off, and publish it through the
same tunnel:

```
pnpm -F web build
PCBX_API_URL=http://localhost:8790 PCBX_PUBLIC_API_URL=https://api.<your-domain> PCBX_EXPLORER_TX_URL=https://hashscan.io/testnet/transaction/{tx} PCBX_CHAIN_RPC_URL=https://testnet.hashio.io/api PCBX_CHAIN_UNITS=hedera   pnpm -F web exec next start -H 127.0.0.1 -p 3000
```

Either way:

- **The control panel stays OFF on anything public, unless it is behind `PCBX_CONTROL_CODE`** (see "How it is kept safe" and `docs/HOSTING.md`). Never set `PCBX_WEB_CONTROLS=1` on a public host without the code.
  To drive the demo from your own machine, run a loopback-only instance with it on: `PCBX_WEB_CONTROLS=1 pnpm -F web exec next dev -H 127.0.0.1 -p 3100`.
- `PCBX_PUBLIC_API_URL` is what visitors' browsers and shells use for file links and the copyable `verify` command: the public
  API URL, not localhost.
- The API has no authentication (see `docs/HOSTING.md`, "Know before you publish"). In chain mode its job and money routes
  refuse writes (`409 CHAIN_MODE`); registry writes need `PCBX_OPERATOR_TOKEN`.

## Notes and limits

- **No client-side copy of the data.** Each SSE event only calls `router.refresh()`, so what is on screen is what the API says.
  The stream starts after the newest event the page rendered (`?since=`) and reconnects with `Last-Event-ID`. A
  state that changes with time alone (Commit → Reveal → Scoring at a deadline) emits no event, so the state strip
  updates on the next event or a reload.
- **The API is not trusted.** Files fetched by hash (the verifier's report) are re-hashed here and flagged if the bytes do not
  match. Everything pasted into a shell is quoted (`lib/verifyCommand.ts`).
- **Timeline order.** Events are shown in the order the API logged them, except that a job's bounty payment (which the API logs
  before `JobPosted`) is shown right after Posted.
- **Names.** Resolved through `eth.fabswarm.manufacturers`, `eth.fabswarm.designers` and `verifier.<root>`. The client agent has no
  registry name in phase 1, so it is shown as its raw address marked "unlisted".
- `compress: false` in `next.config.ts` keeps `next start` from buffering the event stream; on Vercel the platform handles it.
- `@fabswarm/core` ships TypeScript source: `transpilePackages: ["@fabswarm/core"]`. Only the browser-safe main entry is imported.
