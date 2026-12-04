# Hosting the demo for judging (the website and the API on Render, the agents on the laptop)

**Status (4 Dec):** the website is live at https://fabswarm-web.onrender.com (free plan). The API service (`fabswarm-api`, Starter plan with a
disk) is in `render.yaml` and rehearsed locally (snapshot restore, resume at the saved block, file serving, `409 CHAIN_MODE` on writes), but
**not deployed yet**: until it is, the website still reads the laptop API through a Cloudflare tunnel (the fallback at the end of this page).
After the first API deploy: put the API's URL and the date here.

```
visitor -> Render: website (free) -> Render: API (Starter + 1 GB disk, SQLite) -> Hedera testnet (the source of truth for jobs and money)

laptop (optional, only for new activity): designers, mill, verifier, sim -> their own API on the laptop + the same chain
```

## What this site is, honestly

A **snapshot that keeps indexing the chain.** The API starts from a copy of the laptop's database (design files, event history, the payees
the registry labels payments with) and then follows the contract on Hedera testnet, so everything that happened on chain shows up. The
agents (designers, mill, verifier) do **not** run on Render: they start the KiCad pipeline with `docker run`, which Render cannot do. New
market activity appears only when the agents run on the laptop (or someone sends transactions to the contract). The laptop's agents write
their files and their signed quote verdicts to the laptop's API, not Render's, so a job created after the snapshot shows its chain events
but **not** its design files or its quote refuse/accept log rows.

## Steps (go live)

1. **Snapshot on the laptop** (the demo may keep running; `VACUUM INTO` writes one consistent file):
   ```bash
   node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('data/api-chain-296-0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d.sqlite').exec(\"VACUUM INTO 'snapshot.sqlite'\")"
   ls -l snapshot.sqlite        # a few hundred KB; never commit it
   ```
2. **Push** the blueprint (`git pull --rebase --autostash && git push origin main`).
3. **Render:** add an SSH public key (Account Settings). Apply the Blueprint: it adds `fabswarm-api` (Starter plan and a 1 GB disk cost money; confirm in
   the dashboard). Wait for its first deploy to go live. It starts with an **empty** database; that is expected.
4. **Copy the snapshot onto the disk under a temporary name, rename it, then restart.** The service's Connect menu shows the exact SSH
   address (Render's docs recommend `scp -s`):
   ```bash
   scp snapshot.sqlite <service-ssh-address>:/var/data/snapshot.sqlite.part
   ssh <service-ssh-address> mv /var/data/snapshot.sqlite.part /var/data/snapshot.sqlite
   ```
   Then restart the `fabswarm-api` service. Its log must say `restored /var/data/snapshot.sqlite into /var/data/live.sqlite`.
   `scripts/render-api-start.sh` does the swap before the API opens the file, once: a marker `/var/data/.snapshot-restored` stops it
   restoring again, so later restarts keep the newer indexed data. It only restores a snapshot that opens, passes SQLite's `quick_check`
   and has a chain cursor row; otherwise the log says `snapshot invalid ... NOT restored`, the marker is not written and the API starts on
   the current database, so upload again and restart. (The temporary name matters: every push to `main` can restart the service, and a restart during a
   plain `scp` would otherwise see a half-written file.) To load a newer snapshot later: upload it the same way first, then delete the
   marker over SSH, then restart.
5. **Wait until it has caught up:** `https://<api>.onrender.com/health` answers `"lagging":null` (it starts from the block saved in the
   snapshot, so the first catch-up is only the blocks since the snapshot. It was not timed on Render; the public Hedera relay's rate limit
   decides how long it takes, and `PCBX_CHAIN_POLL_MS=3000` is the runbook's fix if it is throttled).
6. **Point the website at the API:** in `fabswarm-web` -> Environment set `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` to `https://<api>.onrender.com`
   (https, no trailing slash) and save (it redeploys). `PCBX_PUBLIC_API_URL` is what visitors' browsers use for file links.
7. **Check:** `/`, `/flow`, `/stack`, `/m/mill.fabswarm.eth` and `/jobs/<a job id from the home page>` show chain data and no API-problem banner
   (there is no `/jobs` index page); a job page's file links point at the API's Render host and open; `/control` says controls are off.
8. **Keep the website awake** (Render's own cron jobs are not free): a free external pinger (UptimeRobot or cron-job.org, every 5 minutes,
   `GET /` on the website). The Starter API does not sleep.

The blueprint sets no ENS or x402 variables: the site must show the modes the demo actually runs. If you run the laptop demo with them
(`PCBX_REGISTRY=ens`, `PCBX_ENS_ROOT`, `PCBX_ENS_FROM_BLOCK`, `PCBX_PAYMENTS=x402`), add the same values to `fabswarm-web` in the dashboard, or
the site shows API-registry data and "not x402" text.

## Know before you publish

- **The API has no authentication, and now it is public for good.** Anyone can read everything and can `POST /files` (content-addressed, 2 MB
  each, so someone can fill the 1 GB disk and stall the indexer; delete the files table rows over SSH or enlarge the disk if that happens). In
  chain mode the job and money write routes answer `409 CHAIN_MODE` and registry writes are off (no `PCBX_OPERATOR_TOKEN`, no faucet).
- **`POST /logs/quote` is open too.** It checks that the job exists and that the signature matches the *signer in the request*, not that the
  signer is the job's client. Anyone with a throwaway key can add a "refused" or "accepted" quote row to `/flow` for a real job, so treat those
  rows as unauthenticated claims. (The code predates this deployment; fixing it means checking the signer against the job's client.)
  Acceptable for a testnet demo; do not put anything private on that API.
- The control panel (`PCBX_WEB_CONTROLS`) must stay unset on Render: it can post jobs and spend HBAR.
- The snapshot holds only the API's SQLite file. The verifier's state files and every key stay on the laptop.
- The contract in `render.yaml` (`0x3a55a7cc…`, from block 43872549) is the 3 Dec redeploy. The README and CLAUDE.md still show the 2 Dec one
  (`0x0a609f2B…`). The API refuses a database indexed for another contract (`CHAIN_DB_MISMATCH`), so a wrong pairing fails loudly.
- Render free (website): a cold start after idle, and `next build` on 512 MB may run out of memory. The blueprint caps Node's heap at 400 MB for
  the build (`NODE_OPTIONS`); that bounds the heap, not the whole process, and a build under the cap on a laptop is not a measurement of
  Render's 512 MB. If the build fails for memory, change the cap in `render.yaml` once, then build elsewhere or move to a paid plan.
- A push to `main` redeploys the website every time, and the API only when its own code changes (`buildFilter` in `render.yaml`: `services/api`,
  `packages/core`, `packages/adapter-evm`, the start script, the lockfile). A service with a disk stops the old instance before the new one starts, so an
  API deploy is a short outage, and a boot exits if the public relay does not answer `eth_chainId`; the disk and its database survive deploys.

## Fallback: the API on the laptop behind a tunnel

If the API service is not up, the website can read the laptop's API instead (then the site depends on the laptop: power, sleep, Wi-Fi,
Docker, the tunnel):

1. `( set -a; . ./.env.hedera; set +a; make demo-external )` and leave it running.
2. `cloudflared tunnel --url http://localhost:8790` (the URL changes at every restart; a Cloudflare named tunnel on a domain in Cloudflare is stable).
   Expose **only the API** (8790), never the agents' ports.
3. Set `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` on `fabswarm-web` to that URL and save. If the URL changes, update both again.
