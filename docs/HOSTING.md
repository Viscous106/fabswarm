# Hosting the demo for judging (website on Render, API on the Hetzner box, agents on the laptop)

**Status (5 Dec):** the website is live at https://fabswarm-web.onrender.com (free plan) and the API runs on the Hetzner box (`deploy/hetzner/`, rolled out
5 Dec: image built on the laptop, snapshot restored, both containers healthy). The mergit check after the rollout: all nine mergit containers still `Up 4 weeks`,
RAM available 5.3 GB (was 5.8), disk free 24 GB (was 25). The tunnel URL it ran with that day was `https://irrigation-britney-usa-inside.trycloudflare.com`; it
changes whenever the tunnel container restarts.

**What went wrong on the first day, so it is not a surprise again:** while the box's indexer caught up (about 49,000 blocks, every block read with its
transactions, one poll a second) Hashio answered **HTTP 429** to the box's address, every call that needs the node timed out (`/health` took 21 s, `/jobs` 40 s+),
and the website said "the API is not reachable" (its follow-up health probe waits only 1.5 s). Stopping the API for a few minutes cleared the limit. The compose file
now sets `PCBX_CHAIN_POLL_MS=5000` and `PCBX_CHAIN_JOBS_CACHE_MS=300000` (a `/jobs` read rescans the contract's whole log: 16-19 s from the box, and the website
waits 8 s). A single job page was just as slow (`GET /jobs/<id>` rescans the log too: 16-45 s), so the API now answers a job from the cached list and reloads
that list in the background at 80% of its TTL (`ChainBoardView.getJob` and `keepWarm`, `services/api/src/chain/mode.ts`); the first visit after an indexed event
(which clears the cache) can still be slow once. The public relay is rate limited and this is a shared address: if 429 comes back, stop the API (`docker compose stop api`; the tunnel keeps its URL), wait
until `eth_blockNumber` answers 200 from the box, then start it with `docker compose up -d --no-deps api`; a keyed RPC provider is the lasting fix.

```
visitor -> Render: website (free) -> https://<words>.trycloudflare.com -> Cloudflare
                                                                              ^ (outbound connection opened by the tunnel container)
Hetzner box (shared with mergit):  tunnel container -> api container (read-only, SQLite in a volume) -> Hedera testnet
                                   mergit: internet -> :443 -> its own Caddy -> its own containers      (a separate path, untouched)

laptop (optional, only for new activity): designers, mill, verifier, sim -> their own API on the laptop + the same chain
```

## What this site is, honestly

A **snapshot that keeps indexing the chain.** The API starts from a copy of the laptop's database (design files, event history, the payees the registry
labels payments with) and then follows the contract on Hedera testnet, so everything that happened on chain shows up. The agents (designers, mill,
verifier) do **not** run on the box: they start the KiCad pipeline with `docker run` and need keys. New market activity appears only when the agents run
on the laptop (or someone sends transactions to the contract). The laptop's agents write their files and their signed quote verdicts to the laptop's API,
not the box's, so a job created after the snapshot shows its chain events but **not** its design files or its quote refuse/accept log rows.

## Environment per service (Hedera testnet)

Public chain values, the same everywhere (they live in `.env.hedera` on the laptop, in `deploy/hetzner/compose.yaml` on the box and in `render.yaml` on Render):

| Variable | Value |
| --- | --- |
| `PCBX_CHAIN_RPC_URL` | `https://testnet.hashio.io/api` (public, rate limited; a keyed relay is the lasting fix, and its URL then carries the key) |
| `PCBX_JOBBOARD_ADDRESS` | `0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d` |
| `PCBX_CHAIN_START_BLOCK` | `43872549` (the board's deployment block, exactly) |
| `PCBX_CHAIN_UNITS` | `hedera` |
| `PCBX_RATINGS_ADDRESS` | `0xbbc6cac269189ac97356297b92cfeac8c201c077` (Ratings, next to the board; `docs/ratings.md`) |
| `PCBX_ESCROW_ADDRESS` | `0xd09e34caf98679f96a3d9d8bd3ccb07f3f452175` (PrintEscrow, next to the board) |
| `PCBX_EXPLORER_TX_URL` | `https://hashscan.io/testnet/transaction/{tx}` (website: links every transaction) |

Who needs what. "Chain" means the first four rows above. Keys are always per process and never in a shared file: `make demo-external` gives each agent its own
`PCBX_AGENT_KEY` from `.env.local`.

| Process (where) | Needs | Ratings / escrow |
| --- | --- | --- |
| **API** (box: `compose.yaml`) | chain, `PCBX_DB`, `PCBX_HOST=0.0.0.0`, `PCBX_READ_ONLY=1`, `PCBX_WRITE_TOKEN` (from `~/fabswarm/.env`), `PCBX_CHAIN_POLL_MS=5000`, `PCBX_CHAIN_JOBS_CACHE_MS=300000`. Never `PCBX_PAYMENTS=x402` here unless the agents use it (it changes what the indexer reads) | **Neither is read by the API today** (it indexes the board's events only); `demo.sh` passes them and that is harmless |
| **Website** (Render: `render.yaml`) | chain, `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` (the tunnel URL), `PCBX_EXPLORER_TX_URL`; for posting: `PCBX_WEB_CONTROLS=1`, `PCBX_CONTROL_CODE`, `PCBX_API_TOKEN`, `PCBX_SESSION_SECRET`, `PCBX_ENV_FILE=/etc/secrets/control.env` | **Both**: the job page's "On-chain trust" panel reads them with `PCBX_CHAIN_RPC_URL`; without them the panel is not shown. Both are in `render.yaml` |
| **Manufacturers** mill, sim (laptop) | chain, `PCBX_AGENT_KEY`, `PCBX_API_URL` (the box API: `DEMO_REMOTE_API`), `PCBX_API_TOKEN` (box writes) | **`PCBX_ESCROW_ADDRESS` is required for escrowed prints**: the mill accepts a print only after checking its lock, and its PrintDone marks the lock delivered. Without it the mill checks for a plain transfer to itself, does not recognise the lock (it went to the escrow contract) and refuses the print |
| **Verifier** (laptop) | chain, `PCBX_AGENT_KEY`, `PCBX_API_URL`, `PCBX_API_TOKEN`, `PCBX_VERIFIER_STATE_FILE` (keep it: fee replays) | not needed (fees are plain transfers); harmless |
| **Designers** d1, d2, d3 (laptop) | chain, `PCBX_AGENT_KEY`, `PCBX_API_URL`, `PCBX_API_TOKEN`; `LLM_BASE_URL`/`LLM_MODEL`/`LLM_API_KEY` for the LLM designer (else greedy) | not needed; harmless |
| **Client**: autopilot, kit, the website's control panel | chain, its key, `PCBX_API_URL` | **Both**: it locks the print and releases it after PrintDone, reads ratings to weigh quotes, and rates after the print |

`make demo-external` hands every one of these to the processes it starts (`CHAIN_ENV`) and writes them, without keys, to `.env.chain` for `make
autopilot-chain`. So set them once in the shell (or in `.env.hedera`), never in `.env.local`:

```bash
( set -a; . ./.env.hedera; set +a; export PCBX_API_TOKEN=<the write token>
  PCBX_RATINGS_ADDRESS=0xbbc6cac269189ac97356297b92cfeac8c201c077 PCBX_ESCROW_ADDRESS=0xd09e34caf98679f96a3d9d8bd3ccb07f3f452175 \
  DEMO_REMOTE_API=https://<tunnel-url> make demo-external )
```

**Escrow and x402 do not mix.** `PCBX_PAYMENTS=x402` pays the print straight to the mill through the facilitator, so the escrow is bypassed (`demo.sh` prints a
note). The escrowed runs (6 Dec, jobs 9 and 10) used native HBAR, with `PCBX_PAYMENTS` unset everywhere.

## Watching it: `pnpm health-watch`

One line per run (`OK`, `WARN` or `FAIL` and which checks), then one `fix:` line per problem. Read-only: no transaction, no key printed. It checks the hosted
API's `/health` (answers, not lagging, serves the board, fast enough), the website (answers, and does not show "The API is not reachable"), the relay
(`eth_blockNumber`; a 429 is the rate limit that stalled the box on 5 Dec), the mirror node, that the JobBoard, Ratings and PrintEscrow contracts exist, and that
every actor has a complete account holding at least its minimum.

```bash
( set -a; . ./.env.hedera; set +a
  PCBX_HEALTH_API_URL=https://<tunnel-url> PCBX_WEB_URL=https://fabswarm-web.onrender.com \
  PCBX_RATINGS_ADDRESS=0xbbc6cac269189ac97356297b92cfeac8c201c077 PCBX_ESCROW_ADDRESS=0xd09e34caf98679f96a3d9d8bd3ccb07f3f452175 \
  pnpm health-watch --every 300 )          # one line every 5 minutes until Ctrl-C; without --every: one run, exit 1 on any FAIL
```

The actors' addresses come from `PCBX_WATCH_ACCOUNTS` (`client=0x..,d1=0x..,...`), else from the keys file (`PCBX_ENV_FILE`, default `.env.local`). Run it
from the laptop during judging (about 10 Dec); a `FAIL` names its fix (re-run step 6 for a new tunnel URL, stop the API for a 429, fund an actor).
Tried on 6 Dec against a local API and website: every check passed except `accounts`, which FAILed because d1 held 0.113 HBAR, under its 0.3 HBAR minimum.

## Sharing the box with mergit

The box (Hetzner CPX32, 7.7 GB RAM and no swap, 25 GB free of 149 GB when checked on 4 Dec, mergit's API alone about 2.5 GiB) runs mergit's production stack.
`deploy/hetzner/compose.yaml` is built not to disturb it:
- its own Docker project and network; **no ports published** (the tunnel dials out to Cloudflare and reaches the API over the project's network, so no
  firewall rule and no Caddy edit); no host mounts, no host network, no extra capabilities;
- caps on both containers: API 768 MB and 1 CPU, tunnel 128 MB and 0.25 CPU, 200 processes, logs 3 x 10 MB, and `oom_score_adj: 500` so the kernel's
  out-of-memory killer picks ours before mergit's;
- **the build never runs on the box.** `mem_limit` and the other caps cover running containers, not a build, and a `pnpm install` on a no-swap box could get
  mergit's API killed. So the image is built on the laptop and shipped with `docker save | ssh docker load`;
- the API runs **read-only** (`PCBX_READ_ONLY=1`: every request that is not a GET, HEAD or OPTIONS answers `405 READ_ONLY`), so nobody can fill the shared disk
  through `POST /files`.

What is still shared is the machine's RAM, CPU and disk, so the caps are the protection, not a guarantee. Nothing under mergit's folders is read or changed.
**Never run `docker system prune` or `docker volume prune` on this box:** the Docker daemon is shared and those delete mergit's unused volumes and images.

## Steps (roll out)

Commands run from the repo root on the laptop unless they say "on the box". Replace nothing of mergit's.

1. **Commit and push** `deploy/hetzner`, the blueprint and the API change (`git pull --rebase --autostash && git push origin main`). The image is built from the
   commit, not from your working tree, so uncommitted edits (for example in `packages/core`) do not ship.
2. **Before:** on the box, note mergit's state, and make sure nothing aims Compose at mergit:
   ```bash
   ssh viscous@91.98.73.73 'free -m; df -h /; docker ps --format "{{.Names}}\t{{.Status}}"; env | grep "^COMPOSE_" || echo "no COMPOSE_ overrides (good)"'
   ```
   If it prints any `COMPOSE_PROJECT_NAME` or `COMPOSE_FILE`, stop: those override the project name and file this runbook relies on.
3. **Build the image on the laptop, from the commit, and ship it** (needs Docker on the laptop; the box is x86_64, so add `--platform linux/amd64` if the laptop is not):
   ```bash
   SRC=$(mktemp -d) && git archive HEAD | tar -x -C "$SRC"
   docker build -f "$SRC/deploy/hetzner/Dockerfile" -t fabswarm-api:local "$SRC"
   docker save fabswarm-api:local | gzip | ssh viscous@91.98.73.73 'gunzip | docker load'
   ssh viscous@91.98.73.73 'mkdir -p ~/fabswarm'
   scp "$SRC/deploy/hetzner/compose.yaml" viscous@91.98.73.73:~/fabswarm/compose.yaml
   ```
4. **Snapshot** (made on the laptop; the demo may keep running). `VACUUM INTO` refuses an existing file, so remove the old one first:
   ```bash
   rm -f snapshot.sqlite
   node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('data/api-chain-296-0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d.sqlite').exec(\"VACUUM INTO 'snapshot.sqlite'\")"
   ls -l snapshot.sqlite        # a few hundred KB; a 4 KB file means the path was wrong
   scp snapshot.sqlite viscous@91.98.73.73:~/fabswarm/snapshot.sqlite.part
   ssh viscous@91.98.73.73 'mv ~/fabswarm/snapshot.sqlite.part ~/fabswarm/snapshot.sqlite'
   ```
5. **On the box** (first create `~/fabswarm/.env` with the write token, see "The write token" below: Compose refuses to run without it): **create (do not start), load the snapshot into the volume, then start.** Loading before the first start means the API's very first boot
   restores it, instead of indexing into an empty database first:
   ```bash
   cd ~/fabswarm
   docker compose config --quiet && docker compose create
   docker run --rm --entrypoint sh -v fabswarm_api-data:/data -v ~/fabswarm/snapshot.sqlite:/in/snapshot.sqlite:ro fabswarm-api:local \
     -c 'cp /in/snapshot.sqlite /data/snapshot.sqlite.part && mv /data/snapshot.sqlite.part /data/snapshot.sqlite && ls -l /data'
   docker compose up -d
   docker compose logs -f api        # wait for: restored /data/snapshot.sqlite into /data/live.sqlite ... fabswarm api listening
   ```
   If the snapshot is rejected the log says `snapshot invalid ... NOT restored`: upload it again (step 4) and `docker compose restart api`. The restore happens
   once: a marker `/data/.snapshot-restored` stops it from replacing newer indexed data on later restarts.
6. **Read the tunnel URL and test it:**
   ```bash
   docker compose logs tunnel | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1
   curl -s https://<that-url>/health      # "lagging" is expected until the indexer has caught up
   ```
7. **Render:** in `fabswarm-web` -> Environment set `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` to that URL (https, no trailing slash) and save (it redeploys).
   Cancel any payment dialog: nothing in `render.yaml` needs a paid plan any more.
8. **After:** run the step 2 command again. Every mergit container must still be `Up` with unchanged uptime, and free RAM and disk close to before.
9. **Check the site:** `/`, `/flow`, `/stack`, `/m/mill.fabswarm.eth` and `/jobs/<a job id from the home page>` show chain data and no API-problem banner once `lagging`
   is `null` (there is no `/jobs` index page); a job page's file links point at the tunnel host and open; `POST <tunnel-url>/files` answers `405 READ_ONLY`;
   `/control` shows the access-code form (locked) to a visitor without the code.
10. **Keep the website awake** (Render's own cron jobs are not free): a free external pinger (UptimeRobot or cron-job.org, every 5 minutes, `GET /` on the website).

**The write token. Create it BEFORE step 5, because from now on every `docker compose` command in `~/fabswarm` (`ps`, `logs`, `down`, not only `up`) refuses to run without it.**
The box API is read-only; a bearer token lets the trusted callers (the laptop's agents, the website's control panel, see "Posting a job from the public site") `POST /files` and
`POST /logs/quote` and nothing else. It lives only in `~/fabswarm/.env` on the box, which Compose reads for `${PCBX_WRITE_TOKEN}`. Anyone with Docker access on this shared box can
still read it (`docker compose config`, `docker inspect`), so treat it as shared with whoever administers the box:
```bash
cd ~/fabswarm && umask 077 && printf 'PCBX_WRITE_TOKEN=%s\n' "$(openssl rand -hex 24)" > .env && chmod 600 .env
grep -c PCBX_WRITE_TOKEN .env          # 1; do not print the value into a shared terminal or a chat
```
Then `docker compose up -d --no-deps --force-recreate api`. The same value goes to the laptop and to Render as `PCBX_API_TOKEN` (below).

**Quick tunnel limits (Cloudflare's own page):** no uptime guarantee; no Server-Sent Events, so the website's live refresh may not stream through it (reload the
page); 429 beyond 200 requests in flight. **The URL changes** whenever the tunnel container restarts (a box reboot, `docker restart`, or the container being
killed): re-run step 6 and update the two Render variables, or the site silently points at a dead host. A stable URL needs a Cloudflare account with a domain on
it (mergit.site's DNS is at Spaceship), which this setup does not assume.

**To remove it all from the box:** `cd ~/fabswarm && docker compose down -v && docker rmi fabswarm-api:local && cd ~ && rm -rf ~/fabswarm`. (`down -v` alone leaves the
image and the folder; the pulled cloudflared image can stay, mergit may use it. Do not prune.)

## Know before you publish

- **The API has no user accounts, and now it is public** (anyone with the tunnel URL can read everything). The box API is read-only: it answers `405 READ_ONLY` to
  every write except `POST /files` and `POST /logs/quote` with the write token (`Authorization: Bearer`), and file uploads stop at a total of 256 MB (`PCBX_FILES_MAX_BYTES`,
  `507 STORE_FULL`). In chain mode the job and money write routes answer `409 CHAIN_MODE` as well, and registry writes are off. A holder of the token can still add rows to
  `/logs/quote` (below). The laptop API (the fallback below, and the agents' own) is **not** read-only: there `POST /files` and `POST /logs/quote` stay open. `POST /logs/quote`
  checks that the job exists and that the signature matches the *signer in the request*, not that the signer is the job's client, so on the laptop API anyone with a
  throwaway key can add a "refused" or "accepted" row to `/flow` for a real job (code that predates this deployment).
- The control panel is on at Render **only behind an access code** (`PCBX_CONTROL_CODE`, at least 12 characters): anyone who has the code can post jobs and spend the demo client's
  HBAR. What bounds it: the kit's budget caps bounties (10 HBAR a day by default; the budget file is in a temp directory, so a Render restart resets it), and the public site adds a
  0.1 HBAR minimum bounty, 12 posts an hour and 40 a day for everyone. A post also costs a transaction fee, two files on the box, and a pipeline run by each designer on your laptop;
  the kit's budget does not cap those. Wrong codes are limited per client address (8 per 10 minutes) under a site-wide ceiling. Give the code only to judges, and change it in the dashboard to end every session.
  The key is a throwaway testnet key kept in a Render Secret File. See "Posting a job from the public site".
- No key is on the box: the API needs none, the image is built from the committed files with `.env*`, `.claude` and `.mcp.json` ignored, and the snapshot is only the
  API's SQLite file. (The sandbox that prepared this cannot read `.env*`, so "no key in the image" rests on the ignore rules and `git archive`, not on a scan.)
- The contract (`0x3a55a7cc…`, from block 43872549) is the 3 Dec redeploy, the same one the README and CLAUDE.md name. The 2 Dec contract (`0x0a609f2B…`) is retired;
  the dated 2 Dec records in `docs/LIVE-INTEGRATION.md`, `docs/HEDERA-RUNBOOK.md` and `docs/sponsors/README.md` still cite it, as history. The API refuses a database
  indexed for another contract (`CHAIN_DB_MISMATCH`), so a wrong pairing fails loudly.
- **Untested by the assistant:** the Dockerfile, the compose file and the first `docker run` and `docker compose up` (the sandbox cannot run Docker). What was
  rehearsed: the restore script and the API run locally against a copy of the real database (restore once, resume at the saved block, file served, `409 CHAIN_MODE`
  on writes); the read-only switch has tests; text tests guard the compose file's rules. The cloudflared image is not pinned to a tag.
- Render free (website): a cold start after idle, and `next build` on 512 MB may run out of memory. The blueprint caps Node's heap at 400 MB for the build
  (`NODE_OPTIONS`); that bounds the heap, not the whole process, and a build under the cap on a laptop is not a measurement of Render's 512 MB. If the build fails
  for memory, change the cap in `render.yaml` once, then build elsewhere or move to a paid plan.
- The mergit box is paid for through judging (Yash, 4 Dec). Take a Hetzner snapshot or delete the box on purpose afterwards; if it is deleted, the site's API is gone.

## Posting a job from the public site

A judge with the access code opens https://fabswarm-web.onrender.com/control (the header's "Post a job"), enters the code, picks a preset and posts. The website signs the job on
Hedera testnet with the demo client's key and stores the draft and rules files on the box API with the write token; the designers, verifier and manufacturers, running on **your laptop
against the same box API**, take it, and the job page shows their files.

What the public panel does and does not do: post a job, follow its phases, finalize, refund. **Quotes, paying and printing are refused there** (the manufacturers publish `localhost`
endpoints, unreachable from Render), and so is the autopilot. A job posted while the laptop's agents are off sits until its deadline and can then be refunded.

Rollout, once (the image changed, so rebuild and ship it as in "Steps"):

1. **Box.** Create `~/fabswarm/.env` with the write token (see "The write token" above), then `docker compose up -d --no-deps --force-recreate api`. Check, from anywhere, with the token in your
   own shell (`export PCBX_API_TOKEN=...`, never in a chat):
   ```bash
   U=https://<tunnel-url>
   curl -s -X POST -H 'content-type: application/octet-stream' --data-binary x $U/files                                          # {"code":"READ_ONLY"} (405)
   curl -s -X POST -H 'content-type: application/octet-stream' -H "Authorization: Bearer $PCBX_API_TOKEN" --data-binary x $U/files   # {"hash":"0x..."}
   curl -s -X PUT -H "Authorization: Bearer $PCBX_API_TOKEN" $U/registry/x/text/y                                                  # {"code":"READ_ONLY"}: the token opens only files and quote logs
   ```
2. **Render** (fabswarm-web, then Environment). Set `PCBX_CONTROL_CODE` (at least 12 characters, random: `openssl rand -base64 18`; for the judges), `PCBX_API_TOKEN` (the same value as the box's `PCBX_WRITE_TOKEN`), `PCBX_SESSION_SECRET` (`openssl rand -hex 24`; keeps judges signed in across restarts), and add a
   **Secret File** named `control.env` containing the single line `PCBX_KEY_CLIENT=0x<the value of PCBX_KEY_CLIENT in your laptop's .env.local>`. Do not paste that key anywhere else. The blueprint
   already sets `PCBX_WEB_CONTROLS=1`, `PCBX_ENV_FILE=/etc/secrets/control.env` and the chain settings. Check that the client address (shown on the unlocked panel) holds testnet HBAR.
3. **Laptop** (keep it on and awake while judges can post): the agents only, against the box API:
   ```bash
   ( set -a; . ./.env.hedera; set +a; export PCBX_API_TOKEN=<the same token>; DEMO_REMOTE_API=https://<tunnel-url> make demo-external )
   ```
   It checks the chain, then starts the verifier, the mill, the sim and the three designers (no API, no seed, no website) and says "agents are up against the REMOTE API".
4. **Try it:** open `/control` on the Render site in a private window: locked. Enter the code, post a "sensor-led" job with a 1 HBAR bounty and 1-minute windows, and watch `/jobs/<id>`: commits, reveals,
   scores, and the designers' files, then finalize.

If the tunnel URL changes, update `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` on Render and `DEMO_REMOTE_API` on the laptop. To turn public posting off, remove `PCBX_CONTROL_CODE` from Render (the panel then
answers only to localhost, which on Render is nobody).

## Fallback: the API on the laptop behind a tunnel

If the box is not up, the website can read the laptop's API instead (then the site depends on the laptop: power, sleep, Wi-Fi, Docker, the tunnel):

1. `( set -a; . ./.env.hedera; set +a; make demo-external )` and leave it running.
2. `cloudflared tunnel --url http://localhost:8790` (the URL changes at every restart). Expose **only the API** (8790), never the agents' ports.
3. Set `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` on `fabswarm-web` to that URL and save. If the URL changes, update both again.

(`make demo-external` needs `.env.hedera`, which holds only public chain settings: `PCBX_CHAIN_RPC_URL`, `PCBX_JOBBOARD_ADDRESS`, `PCBX_CHAIN_UNITS`, `PCBX_CHAIN_START_BLOCK`.)
