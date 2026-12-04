# Hosting the demo for judging (Render for the website, the laptop for everything else)

**Status (4 Dec): the blueprint is rehearsed locally (the build under the memory cap, the site started with the API down); the first Render
deploy is still to do. After it: put the live URL and the date here.** Render's free plan can run the website only: no background workers (the designers, mill, sim and
verifier are not web servers), 512 MB RAM (the verifier's KiCad image needs much more), no persistent disk (the API's files and
database would vanish on every sleep or deploy), and a sleep after 15 minutes idle (first visit after that takes about a minute).

```
visitor -> Render (website, free)  -> tunnel -> laptop: API :8790 (files + indexer database), verifier, mill, sim, designers
                                              \-> Hedera testnet (the chain is the source of truth for jobs and money)
```

## Steps

1. On the laptop: `( set -a; . ./.env.hedera; set +a; make demo-external )`. Keep it running through judging (issue #21).
2. Expose **only the API** (port 8790) with a tunnel. Never the website with the control panel, and never the agents' ports:
   - quick, no account, the URL changes at every restart: `cloudflared tunnel --url http://localhost:8790`
   - stable: a Cloudflare named tunnel on a domain whose DNS is in Cloudflare.
3. Render dashboard: New -> Blueprint -> pick this repo (it reads `render.yaml`). Set `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` to the tunnel
   URL (https, no trailing slash). Deploy. The blueprint sets no ENS or x402 variables: the site must match the modes the laptop demo runs,
   and the demo only runs them when they are exported in the shell that starts `make demo-external`. If you export them there
   (`PCBX_REGISTRY=ens`, `PCBX_ENS_ROOT`, `PCBX_ENS_FROM_BLOCK`, `PCBX_PAYMENTS=x402`), add the same values in the Render dashboard
   (Environment), or the site shows API-registry data and "not x402" text.
4. Open the Render URL. `/`, `/flow`, `/jobs/<a job id from the home page>` and `/m/mill.fabswarm.eth` should show the live chain-mode data
   (there is no `/jobs` index page). If the site shows "The API is not reachable at ..." the tunnel is down or the URL is wrong. Render's
   health check is the static `/icon.svg`, so a down API or a slow ENS read cannot make Render stop routing to the site. File links on a job
   page must point at the tunnel host, never `localhost`.
5. If the tunnel URL changes, update the two variables in Render and redeploy (or restart) the service.
6. Keep it awake: Render's own cron jobs are not free, so point a free external pinger (UptimeRobot or cron-job.org, every 5 minutes,
   `GET /`) at the Render URL. Without it the first visitor after 15 idle minutes waits about a minute.

## Know before you publish

- **The API has no authentication.** Through the tunnel anyone can `POST /files` (it is content-addressed; it only fills the disk) and read
  everything. In chain mode the job and money write routes answer `409 CHAIN_MODE`, and registry writes need `PCBX_OPERATOR_TOKEN`.
  Acceptable for a testnet demo; do not put anything private on that API.
- The control panel (`PCBX_WEB_CONTROLS`) must stay unset on Render: it can post jobs and spend HBAR.
- Render free: a cold start after idle, and `next build` on 512 MB may run out of memory. The blueprint caps Node's heap at 400 MB for the
  build (`NODE_OPTIONS`); that bounds the heap, not the whole process, and a build under the cap on a laptop is not a measurement of Render's
  512 MB. If the build fails for memory, raise or lower the cap in `render.yaml` once, then build elsewhere or move to the paid Starter plan.
- The laptop is a single point of failure for judging: power, sleep, Wi-Fi, the tunnel, Docker. Disable sleep, keep it on power.
