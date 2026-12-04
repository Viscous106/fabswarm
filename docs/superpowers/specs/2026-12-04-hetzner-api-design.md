# The API on the Hetzner box, behind a Cloudflare tunnel (design)

Approved by Yash on 4 Dec 2026 ("lets go"). Size: small change (a Docker project, config and docs, no product code). It supersedes
`2026-12-04-render-api-design.md` (the API as a paid Render service); the website stays on Render's free plan as in
`2026-12-04-render-deploy-design.md`.

## Intent and why

The public site must not depend on Yash's laptop, and Yash does not want to add a card and a paid Render plan. mergit's Hetzner
CPX32 (91.98.73.73, Nuremberg, Ubuntu 24.04, Docker, already paid through judging, ~10 Dec) is always on, so the FabSwarm API runs
there. The agents (designers, mill, verifier) still run only on the laptop.

## Goals

- The API (chain mode, chain 296, JobBoard `0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d`, units `hedera`, start block 43872549) runs on
  the Hetzner box in its own Docker project, started from a copy of the laptop's database, and keeps indexing the chain.
- A public https URL reaches it through a Cloudflare quick tunnel run by a second container, with no open port, firewall rule or
  Caddy change on the box.
- The Render website (free) points `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` at that URL.

## Non-goals and anti-goals

- **mergit is not disturbed.** No file under mergit's folders, no change to its Caddyfile, firewall (`mergit-fw`), containers or
  networks. Nothing is published on the host.
- No agents, verifier or machine on the box. The site is a snapshot that keeps indexing; new market activity appears only when
  the agents run on the laptop. Docs say so (honest product rule).
- No keys on the box: the API needs none, and the rsync excludes `.env*`. `PCBX_DEV_FAUCET`, `PCBX_OPERATOR_TOKEN` and
  `PCBX_WEB_CONTROLS` are never set anywhere in the deployment files.
- No paid Render service: `render.yaml` goes back to the single free website.

## Constraints

- The box has 7.7 GB RAM (about 5.8 GB available), no swap, 25 GB free disk (83% used), and mergit's API alone uses about 2.5 GiB.
  Our containers are capped: API 768 MB and 1 CPU, tunnel 64 MB and 0.25 CPU, a process limit, capped json logs, and
  `oom_score_adj: 500` so the kernel kills ours before mergit's.
- A quick tunnel's URL changes when the tunnel container restarts (reboot, `docker restart`); Yash then re-reads it from the logs and
  updates the two Render variables. A stable URL would need a Cloudflare account with a domain on it (mergit.site DNS is at
  Spaceship), which is not assumed.
- The sandbox cannot run Docker: the Dockerfile and the compose file are guarded by text tests but not built or run by the assistant.
  The first build on the box is their real test; it is isolated and removable with `docker compose down -v` in our folder.
- Git writes, every server command and the Render dashboard are Yash's. The assistant prepares files and prints commands.
- Tests pass on Linux and Windows.

## Approaches

1. **Own Docker project on the shared box, outbound tunnel (chosen).** Nothing touches mergit's ingress; costs only the shared RAM
   and disk, which the caps bound.
2. **Add a site block to mergit's Caddy with an sslip.io name.** Stable URL, but edits another project's config. Rejected: "we don't
   want to disturb mergit".
3. **API on Render Starter with a disk.** Needs a card and money. Rejected by Yash.
4. **Laptop plus tunnel.** The laptop must stay on. Rejected.

## Decided

- Layout on the box: `~/fabswarm/` holds an rsync of the repo (no `node_modules`, `.git`, `rough`, `data`, `.superpowers`, `.next`, `.env*`).
  Compose runs from `~/fabswarm/deploy/hetzner/` with project name `fabswarm`.
- `api` is built from `deploy/hetzner/Dockerfile` (node:24-slim, corepack pnpm, `pnpm install --frozen-lockfile --filter @fabswarm/api...`),
  data in a named volume `api-data` mounted at `/data`, started by `scripts/render-api-start.sh` (restore-once of a validated
  snapshot, then the API). `api` listens on 8790 inside the project network only.
- `tunnel` runs `cloudflare/cloudflared` with `tunnel --no-autoupdate --url http://api:8790`.
- Snapshot: `VACUUM INTO` on the laptop, copied to the volume under a temporary name, renamed, then `docker compose restart api`
  (the volume is filled through a throwaway container that mounts `api-data`).

## Left to the builder

- Exact compose keys and the healthcheck command; the cloudflared image tag (pin one the assistant can name; `latest` is the fallback).
- Wording of the `docs/HOSTING.md` rewrite and the printed server steps.
