# Hosting the demo for judging (Render for the website, the laptop for everything else)

**Status: written, never deployed.** Render's free plan can run the website only: no background workers (the designers, mill, sim and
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
   URL (https, no trailing slash). Deploy.
4. Open the Render URL. `/jobs`, `/flow` and `/m/mill.fabswarm.eth` should show the live chain-mode data. If the site shows the "API problem"
   banner, the tunnel is down or the URL is wrong.
5. If the tunnel URL changes, update the two variables in Render and redeploy (or restart) the service.

## Know before you publish

- **The API has no authentication.** Through the tunnel anyone can `POST /files` (it is content-addressed; it only fills the disk) and read
  everything. In chain mode the job and money write routes answer `409 CHAIN_MODE`, and registry writes need `PCBX_OPERATOR_TOKEN`.
  Acceptable for a testnet demo; do not put anything private on that API.
- The control panel (`PCBX_WEB_CONTROLS`) must stay unset on Render: it can post jobs and spend HBAR.
- Render free: a cold start after idle, and `next build` on 512 MB may run out of memory. If the build fails for memory, build elsewhere
  or move the service to the paid Starter plan.
- The laptop is a single point of failure for judging: power, sleep, Wi-Fi, the tunnel, Docker. Disable sleep, keep it on power.
