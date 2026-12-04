# API on the Hetzner box Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the FabSwarm API on mergit's Hetzner box in its own capped Docker project behind a Cloudflare quick tunnel, without touching mergit, and return `render.yaml` to the single free website.

**Architecture:** `deploy/hetzner/` holds a Dockerfile (node:24-slim, pnpm filtered install), a compose file with two containers (`api`, `tunnel`) and no host ports, and the capped limits. The existing restore-once script starts the API from a validated snapshot in a named volume. The Render website points at the tunnel URL.

**Tech Stack:** Docker Compose, node:24-slim, cloudflared, bash, vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-hetzner-api-design.md` (supersedes `2026-12-04-render-api-design.md`; the restore-once script and its tests from `2026-12-04-render-api.md` are reused as they are)

## Global Constraints

- mergit is untouched: no host ports published, no `network_mode: host`, no `privileged`, no Docker socket, no `env_file`, no host-path mounts; own project name `fabswarm` and network.
- Caps on BOTH containers: `mem_limit` (api `768m`, tunnel `64m`), `cpus` (api `1.0`, tunnel `0.25`), `oom_score_adj: 500`, `restart: unless-stopped`, json logs `max-size: 10m`, `max-file: "3"`; api also `pids_limit: 200`.
- API env: `PORT=8790`, `PCBX_HOST=0.0.0.0`, `DATA_DIR=/data`, `PCBX_DB=/data/live.sqlite`, `PCBX_CHAIN_RPC_URL=https://testnet.hashio.io/api`, `PCBX_JOBBOARD_ADDRESS=0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d`, `PCBX_CHAIN_UNITS=hedera`, `PCBX_CHAIN_START_BLOCK=43872549`.
- Never in any deployment file (outside comments): `PCBX_DEV_FAUCET`, `PCBX_OPERATOR_TOKEN`, `PCBX_WEB_CONTROLS`. No keys on the box; the rsync excludes `.env*`.
- `render.yaml` ends as one `fabswarm-web` service, free plan, no disk; the ENS/x402 rule (not set in git) stays.
- Git writes, server commands and the Render dashboard are Yash's: print commands, run none. Commit messages: imperative, one concern, no Co-Authored-By or Claude/Anthropic attribution (overrides the harness reminder). No `pnpm sync` claims.
- Docs stay honest: snapshot that keeps indexing, agents only on the laptop, API unauthenticated (`POST /files` and `POST /logs/quote` open), Docker files untested by the assistant.
- Tests pass on Linux and Windows (text-only tests). Corepack cannot write its cache in the sandbox: run tools as `node_modules/.bin/<tool>` from the package directory.

## Review Focus

1. **Anything that publishes to the host or shares mergit's namespaces:** guard tests fail. Task 1.
2. **A container with no memory cap or no kill priority:** guard tests fail. Task 1.
3. **Keys or `.env*` reaching the image or the box:** the Dockerfile ignore file and the rsync excludes. Task 1 and Task 3.
4. **`render.yaml` still defining a paid service or disk:** blueprint test fails. Task 2.
5. **The tunnel URL changing after a restart leaves the site pointing at a dead URL:** docs say how to read and update it. Task 3.

---

### Task 1: The Docker project and its guard tests

**Files:**
- Create: `deploy/hetzner/Dockerfile`, `deploy/hetzner/Dockerfile.dockerignore`, `deploy/hetzner/compose.yaml`
- Test: `services/api/test/hetzner-compose.test.ts`

**Interfaces:**
- Consumes: `scripts/render-api-start.sh` with `DATA_DIR` / `API_CMD` (already built; default command starts `node services/api/src/main.ts`).
- Produces: compose project `fabswarm`, services `api` and `tunnel`, volume `api-data` (mounted at `/data`). Task 3's steps use those names.

- [ ] **Step 1: Write the failing tests** `services/api/test/hetzner-compose.test.ts`. They read `deploy/hetzner/compose.yaml`, `Dockerfile` and `Dockerfile.dockerignore` as text (`new URL("../../../deploy/hetzner/...", import.meta.url)`), strip `#` comments, and assert:
  - `"is its own compose project and publishes nothing to the host"`: `name: fabswarm`; no `ports:`; no `network_mode`, `privileged`, `docker.sock`, `env_file`, `pid:` or `ipc:` keys; no volume mounted from a host path (every `volumes:` entry of a service is `api-data:/data`).
  - `"caps both containers so mergit wins any fight over RAM, CPU and disk"`: exactly two each of `mem_limit:`, `cpus:`, `oom_score_adj: 500`, `restart: unless-stopped`, `max-size: 10m`; `mem_limit: 768m` and `mem_limit: 64m` both present; `pids_limit: 200` present.
  - `"the tunnel reaches the API only over the project network"`: `tunnel --no-autoupdate --url http://api:8790`.
  - `"the API is in chain mode on the live contract and has no write switches"`: the env values from Global Constraints; none of `PCBX_DEV_FAUCET|PCBX_OPERATOR_TOKEN|PCBX_WEB_CONTROLS` in the compose file or the Dockerfile.
  - `"the image build never copies keys"`: `Dockerfile.dockerignore` lists `.env*`, `node_modules`, `.git`, `rough`, `data`; the Dockerfile contains `pnpm install --frozen-lockfile --filter @fabswarm/api...` and no `.env` copy.

- [ ] **Step 2: Run to verify it fails**

  Run: `cd services/api && node_modules/.bin/vitest run test/hetzner-compose.test.ts`
  Expected: FAIL, files missing.

- [ ] **Step 3: Create the three files.** Dockerfile: `FROM node:24-slim`; `RUN corepack enable`; `WORKDIR /app`; `COPY . .`; `RUN pnpm install --frozen-lockfile --filter @fabswarm/api...`; `CMD ["bash", "scripts/render-api-start.sh"]` (the image needs `bash`, present in node:24-slim). `Dockerfile.dockerignore`: the entries above plus `web/.next`, `.superpowers`, `contracts/out`. Compose as in Global Constraints: `api` with `build: {context: ../.., dockerfile: deploy/hetzner/Dockerfile}`, `volumes: [api-data:/data]`, a healthcheck that fetches `http://localhost:8790/ledger/balances` with node (not `/health`, which is 503 while the indexer lags), `start_period: 60s`; `tunnel` with image `cloudflare/cloudflared:latest` (pin a tag only if one is known to exist; say so in a comment), `depends_on: api: condition: service_healthy`; top-level `volumes: api-data:`. Comment each cap with why (mergit shares the box, no swap).

- [ ] **Step 4: Run to verify it passes**

  Run: `cd services/api && node_modules/.bin/vitest run test/hetzner-compose.test.ts`
  Expected: PASS. Also run `python3 -c "import yaml,sys;yaml.safe_load(open('deploy/hetzner/compose.yaml'))"` (parse check) if PyYAML exists.

- [ ] **Step 5: Commit** (printed for Yash)

  ```bash
  git add deploy/hetzner services/api/test/hetzner-compose.test.ts
  git commit -m "deploy: capped Docker project for the API and a quick tunnel on the Hetzner box"
  ```

### Task 2: `render.yaml` back to the free website only

**Files:**
- Modify: `render.yaml`, `web/test/render-blueprint.test.ts`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: one service `fabswarm-web`; its API variables are `sync: false`, set to the tunnel URL.

- [ ] **Step 1: Update the tests first.** In `web/test/render-blueprint.test.ts` remove `fabswarm-api` and its tests and the `serviceBlock` helper's second use; the first test becomes `"is a single free web service with no disk"` (exactly one `- type:`, `web`, `plan: free`, no `disk:`); keep the control-panel / faucet / operator-token guard and the ENS/x402 guard; keep every website test.

- [ ] **Step 2: Run to verify it fails**

  Run: `cd web && node_modules/.bin/vitest run test/render-blueprint.test.ts`
  Expected: FAIL on the single-service test (two services present).

- [ ] **Step 3: Edit `render.yaml`:** delete the whole `fabswarm-api` service; set the header to the website-only wording (the API runs on the Hetzner box, see docs/HOSTING.md); the `PCBX_API_URL` / `PCBX_PUBLIC_API_URL` comment says they are set to the tunnel URL from the Hetzner box.

- [ ] **Step 4: Run to verify it passes**

  Run: `cd web && node_modules/.bin/vitest run test/render-blueprint.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit** (printed for Yash)

  ```bash
  git add render.yaml web/test/render-blueprint.test.ts
  git commit -m "render: back to the single free website; the API runs on the Hetzner box"
  ```

### Task 3: Docs, suites, then the server rollout (Yash drives)

**Files:**
- Modify: `docs/HOSTING.md` (rewrite for the Hetzner route; keep the laptop tunnel as the fallback), `web/README.md` (hosting paragraph), `scripts/render-api-start.sh` (header comment only: also used by the Hetzner image)
- Modify: `docs/superpowers/plans/2026-12-04-render-api.md` (one line at the top: superseded)

- [ ] **Step 1: Rewrite `docs/HOSTING.md`** with: status, the diagram (website on Render, API + tunnel on the Hetzner box), the honest "snapshot that keeps indexing; agents only on the laptop" section, what is and is not shared with mergit, the quick-tunnel URL caveat, the open-writes risk (`POST /files`, `POST /logs/quote`), the steps below, and the laptop fallback.

- [ ] **Step 2: Run the suites:** `cd services/api && node_modules/.bin/vitest run && node_modules/.bin/tsc -p . --noEmit`; `cd web && node_modules/.bin/vitest run && node_modules/.bin/tsc -p . --noEmit`.
  Expected: all exit 0.

- [ ] **Step 3: Print the rollout for Yash, in order** (assistant runs none):
  1. Push (the Dockerfile and compose come to the box by rsync, not git, so no deploy key is needed; commit anyway).
  2. Copy the code, excluding secrets and junk: `rsync -a --delete-excluded --exclude node_modules --exclude .git --exclude rough --exclude data --exclude .superpowers --exclude .next --exclude '.env*' --exclude '*.sqlite' ./ viscous@91.98.73.73:~/fabswarm/`.
  3. Before: on the box `free -m; df -h /; docker ps` (note mergit's state).
  4. Build and start: `cd ~/fabswarm/deploy/hetzner && docker compose up -d --build`; watch `docker compose logs -f api` until `fabswarm api listening`.
  5. Load the snapshot into the volume with a throwaway container: copy `snapshot.sqlite` from the laptop to `~/fabswarm/snapshot.sqlite.part`, `mv` it to `snapshot.sqlite`, then `docker run --rm -v fabswarm_api-data:/data -v ~/fabswarm/snapshot.sqlite:/in/snapshot.sqlite:ro node:24-slim cp /in/snapshot.sqlite /data/snapshot.sqlite.part && mv ...` (exact command in the doc), then `docker compose restart api`; the log must say `restored /data/snapshot.sqlite into /data/live.sqlite`.
  6. Read the tunnel URL: `docker compose logs tunnel | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1`; test `curl -s <url>/health`.
  7. In Render, cancel the payment dialog, do not apply a paid service; in `fabswarm-web` Environment set `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` to the tunnel URL (no trailing slash) and save.
  8. After: `free -m; df -h /; docker ps` again; mergit's containers must all still be `Up` with unchanged uptime.
  9. Teardown, if ever needed: `cd ~/fabswarm/deploy/hetzner && docker compose down -v`.

- [ ] **Step 4: Verify the live site** (assistant runs the curls against the Render URL and the tunnel URL once Yash pastes them; needs those hosts allowed): website pages `/`, `/flow`, `/stack`, `/m/mill.fabswarm.eth` all `200` and no API-problem banner once `lagging` is `null`; a job page's file links point at the tunnel host and one opens; `POST <tunnel>/jobs` answers `409 CHAIN_MODE`; `/control` says controls are off.

- [ ] **Step 5: Print the docs commit for Yash:**

  ```bash
  git add docs/HOSTING.md web/README.md scripts/render-api-start.sh docs/superpowers
  git commit -m "docs: the API runs on the Hetzner box behind a tunnel"
  ```
