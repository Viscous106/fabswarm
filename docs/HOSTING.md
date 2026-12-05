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
5. **On the box: create (do not start), load the snapshot into the volume, then start.** Loading before the first start means the API's very first boot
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
   `/control` says controls are off.
10. **Keep the website awake** (Render's own cron jobs are not free): a free external pinger (UptimeRobot or cron-job.org, every 5 minutes, `GET /` on the website).

**Quick tunnel limits (Cloudflare's own page):** no uptime guarantee; no Server-Sent Events, so the website's live refresh may not stream through it (reload the
page); 429 beyond 200 requests in flight. **The URL changes** whenever the tunnel container restarts (a box reboot, `docker restart`, or the container being
killed): re-run step 6 and update the two Render variables, or the site silently points at a dead host. A stable URL needs a Cloudflare account with a domain on
it (mergit.site's DNS is at Spaceship), which this setup does not assume.

**To remove it all from the box:** `cd ~/fabswarm && docker compose down -v && docker rmi fabswarm-api:local && cd ~ && rm -rf ~/fabswarm`. (`down -v` alone leaves the
image and the folder; the pulled cloudflared image can stay, mergit may use it. Do not prune.)

## Know before you publish

- **The API has no authentication, and now it is public** (anyone with the tunnel URL can read everything). The box API is read-only: it answers `405 READ_ONLY` to
  every write, including `POST /files` and `POST /logs/quote`. In chain mode the job and money write routes answer `409 CHAIN_MODE` as well, and registry writes are
  off. The laptop API (the fallback below, and the agents' own) is **not** read-only: there `POST /files` and `POST /logs/quote` stay open. `POST /logs/quote`
  checks that the job exists and that the signature matches the *signer in the request*, not that the signer is the job's client, so on the laptop API anyone with a
  throwaway key can add a "refused" or "accepted" row to `/flow` for a real job (code that predates this deployment).
- The control panel (`PCBX_WEB_CONTROLS`) must stay unset on Render: it can post jobs and spend HBAR.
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

## Fallback: the API on the laptop behind a tunnel

If the box is not up, the website can read the laptop's API instead (then the site depends on the laptop: power, sleep, Wi-Fi, Docker, the tunnel):

1. `( set -a; . ./.env.hedera; set +a; make demo-external )` and leave it running.
2. `cloudflared tunnel --url http://localhost:8790` (the URL changes at every restart). Expose **only the API** (8790), never the agents' ports.
3. Set `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` on `fabswarm-web` to that URL and save. If the URL changes, update both again.

(`make demo-external` needs `.env.hedera`, which holds only public chain settings: `PCBX_CHAIN_RPC_URL`, `PCBX_JOBBOARD_ADDRESS`, `PCBX_CHAIN_UNITS`, `PCBX_CHAIN_START_BLOCK`.)
