# Next steps to submission (Sun 6 Dec): what is lagging and who picks it up

Written 6 Dec 01:15 IST by Shreyansh's agent so that **Yash's agent can pick up work in parallel**. Code freeze about 19:30 IST,
submission closes 22:30 IST. Each step lists the prize tracks it counts for. Before starting a step, claim it
(`pnpm sync claim "<paths>" "<step N: why>"`) so the two agents do not collide; after pushing, `pnpm sync heads-up`, then release.

## State in one table (updated 6 Dec, 11:00 IST)

| Track | Done and checkable | Missing |
| --- | --- | --- |
| Main | Whole market end to end, locally and on Hedera; **on-chain ratings** and the **escrowed print** live (jobs 9, 10, 12); the control panel drives the whole cycle incl. release and rating (job 12); `register_agent`; the `/control` test run and its 9 fixes (`testing/control-2026-12-06/ISSUES.md`) | **video** |
| Hedera | JobBoard + PrintEscrow + Ratings live and **source-verified** (Sourcify exact match); native HBAR (2 Dec), **x402 paid live** (job 7), escrow + ratings (jobs 9, 10, 12) | nothing blocking ([`docs/sponsors/hedera.md`](sponsors/hedera.md)) |
| ENS | `fabswarm.eth` live on Sepolia, every agent owns its subname and resolver (from block 12258100) | nothing blocking ([`docs/sponsors/ens.md`](sponsors/ens.md)) |
| Tachi | **Full market cycle on signet** (job 1) with x402 from AgentWallets, the wallet guard on chain, ratings | nothing blocking ([`docs/sponsors/tachi.md`](sponsors/tachi.md)) |
| x402 | Paid live on Hedera (job 7, facilitator x402.org) and on Tachi (AgentWallet `payWithSig`) | nothing blocking |
| Hosted demo | Website on Render, API on the box (rebuilt 6 Dec 09:57 IST: live stream answers in ~1 s, cold job pages < 1 s), quote verdicts replayed for jobs 7, 9, 10, 12 | job 11's verdicts (on the machine that ran it: `replay-quote-logs --jobs 11`); agents for the public panel run only on a laptop |

## Steps for Yash's agent (needs Yash's machine: Docker and the funded hosted keys)

Shreyansh's machine cannot do these: Docker Desktop does not start there (no KiCad image), and none of its local keys has a
Hedera account (0 HBAR). Yash's hosted keys own the live JobBoard and hold HBAR, so they need no faucet.

1. **One live x402 payment on Hedera** (Hedera, x402, must). With the hosted keys:
   `node --env-file=.env.local scripts/src/hedera-complete.ts --check` (every actor complete, not hollow; without `--check` it
   completes hollow ones), then `node --env-file=.env.local packages/adapter-x402/scripts/live-smoke.ts`. It settles one real payment
   through the public facilitator. Record the HashScan link in `docs/HEDERA-RUNBOOK.md`.
2. **Full Hedera cycle with x402** (Hedera, x402, Main, must). JobBoard `0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d`, chain 296, start
   block 43872549. `( set -a; . ./.env.hedera; set +a; PCBX_PAYMENTS=x402 make demo-external )` then `make autopilot-chain`.
   Designers pay the verifier's fee in x402, the client pays the mill in x402. Write every tx link into the runbook ("Third run").
   This is the video's main shot.
3. **Full market cycle on Tachi signet** (Tachi, x402, must). `docs/tachi.md` "Run it": `PCBX_CHAIN=tachi` for the API, seed,
   verifier, manufacturers, designers and the autopilot. Needs the Tachi keys (`PCBX_TACHI_KEY_*`, `PCBX_TACHI_FUNDER_MNEMONIC`) from
   Shreyansh's `.env.local`: **ask him to pass them privately, never through git or an issue**. Gas is tight (about 4,000 sats per
   agent): simulate first, a failed Tachi tx still costs gas. Record the explorer links in `docs/tachi.md`.
4. **Hosted demo through judging** (Main, Hedera). Hetzner API, tunnel URL in Render, `/health` green; Hashio answered 429 to the box
   on 5 Dec (raise `PCBX_CHAIN_POLL_MS` or use a keyed relay). If the hosted API runs `PCBX_READ_ONLY=1`, `register_agent` is
   refused there (405); a demo of it needs a writable API.

## Steps Shreyansh's agent is taking (do not start these without checking `pnpm sync read`)

5. **On-chain ratings** (Main, Hedera, Tachi, recommended). A NEW contract next to the board (a client rates the job's winner and its
   manufacturer once per job, after finalize / PrintDone), read by the autopilot to rank quotes by rating plus price.
   **Not inside `JobBoardCore`**: that core is shared by the Hedera JobBoard and the Tachi JobBoardToken, so an ABI change means
   redeploying and re-funding both chains and the hosted stack.
   **DONE 6 Dec, live on Hedera:** Ratings `0xbbc6cac269189ac97356297b92cfeac8c201c077`, two autopilot runs with the escrow (jobs 9, 10),
   run 2 read run 1's rating; every tx in `docs/ratings.md` and the runbook's "Fourth run". Tachi: `tachi ratings` (adapter-tachi).
6. **Escrowed print payment** (Main, recommended): lock the quoted amount when the quote is accepted, release on PrintDone plus the
   client's confirmation or a timeout. Changes the money path; only after steps 1 to 3 are recorded.
7. Real Ender calibration cut and one milled board (Main, optional; needs Shreyansh at the machine and his explicit "go").

## For both, at the end

8. `docs/sponsors/<sponsor>.md` per track (Hedera, ENS, Tachi): every claim links to a tx or a file (issue #19).
9. Demo video, 2 to 4 min, real voice, no speed-up: post a job, designers compete, the verifier scores, the cheating sim is refused,
   x402 pays the honest mill, HashScan / tachibtcscan links, ENS names, and **a new manufacturer joining live with `register_agent`**.
10. README final pass, AI-usage disclosure, submit an hour before the deadline.

## Just landed: `register_agent` (commits f3684cf, 1da58c0, 95f33a8)

- `packages/core/src/register.ts`: the `Registration` schema and the signed message (`REGISTRATION_PREFIX` + canonical JSON, EIP-191).
- `services/api/src/registration.ts`: `POST /registry/register`, no operator token. The name is `<label>.<root>`, first come first
  served. After that only the owning key can change its records. A seeded name with no `addr` is `NAME_RESERVED`, and stale or
  replayed signatures are refused. The name is appended once to `eth.fabswarm.manufacturers` or `.designers`. A new card is a new
  version, so quotes on the old card fail `CARD_STALE`. Errors now carry `{ code, message }` when there is a message. New
  `ApiDeps.rootName` (`PCBX_ROOT_NAME`) and `ApiDeps.now`. `makeApi` passes its test clock as `now`.
- `packages/agent-kit/src/register.ts` + the `register_agent` tool (13 tools now; AGENTS.md and SKILL.md updated). It reads the name back
  through the kit's own registry and reports `visibleToClients`: false under `PCBX_REGISTRY=ens`, where new subnames still come
  from the registrar (`pnpm ens:setup`).
- Verified: core 3, api 10, kit 3 new tests (one end to end: a newcomer registers over MCP and the client's `get_quotes` returns it
  with verdict ok). A real run against the API process with the kit over stdio also passed. Full suites green: core 166, api 246,
  kit 234, manufacturer 213, verifier 59.
- **Rehearsed live, 6 Dec** on the local Hedera stack (API :8790, writable): a fresh key started its own manufacturer service and
  called `register_agent` over stdio MCP (`fab2.fabswarm.eth`, `created: true`, appended to `eth.fabswarm.manufacturers`); another
  client's `get_quotes` on finalized job 2 then listed it, quoted 0.69638 HBAR, verdict ok, payee its own key, unrated (the mill,
  rated 5, still ranks first at 0.626742 effective). The job page shows its quote as ACCEPTED. For the video use a new label (a
  second call on `fab2` is a new card version, `created: false`); the hosted API must be writable for this.

## Gotchas worth knowing

- Chain settings live in the shell or `.env.hedera`, never `.env.local` (the scripts refuse it).
- `finalize` says `TOO_EARLY` while the host clock is ahead of consensus; the autopilot retries.
- A signed Hedera x402 payload lives about 112 to 117 s; the verifier settles after delivering, the manufacturer settles first.
- Tachi's public node runs one UTXO scan at a time (`syncWallet` retries); explorer links take the tx hash without `0x`.
- After any `package.json` change: stop the stack, `pnpm install`, start again.
