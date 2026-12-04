# API on Render Implementation Plan

> **Superseded on 4 Dec 2026 by `2026-12-04-hetzner-api.md`** (no paid Render plan). Task 1 (the restore-once script) is reused as built; Tasks 2 to 4 were replaced.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the FabSwarm API on Render (Starter plan, persistent disk), starting from the laptop's database, so the public site works with the laptop off.

**Architecture:** `render.yaml` gets a second web service, `fabswarm-api`, running `scripts/render-api-start.sh`, which restores a copied snapshot into the disk once and then starts `node services/api/src/main.ts` in chain mode. The website service keeps its config; its two API variables are set in the dashboard to the API's Render URL.

**Tech Stack:** Render Blueprint, bash, Node 24 (`node:sqlite` for the snapshot), vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-render-api-design.md` (extends `2026-12-04-render-deploy-design.md`; the earlier plan `2026-12-04-render-deploy.md` is already executed)

## Global Constraints

- `fabswarm-api`: `plan: starter`, one `disk` of `sizeGB: 1` mounted at `/var/data`; `fabswarm-web` stays `plan: free` with no disk.
- API env in the blueprint: `PCBX_HOST=0.0.0.0`, `PCBX_DB=/var/data/live.sqlite`, `PCBX_CHAIN_RPC_URL=https://testnet.hashio.io/api`, `PCBX_JOBBOARD_ADDRESS=0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d`, `PCBX_CHAIN_UNITS=hedera`, `PCBX_CHAIN_START_BLOCK=43872549`, `NODE_VERSION=24`.
- Never in the blueprint: `PCBX_DEV_FAUCET`, `PCBX_OPERATOR_TOKEN`, `PCBX_WEB_CONTROLS` (outside comments).
- API health check path: `/ledger/balances` (never `/health`).
- No secrets in git. The snapshot is the API SQLite file only.
- No `pnpm sync` claims. Git writes, Render dashboard, SSH key and `scp` are Yash's: print commands, run none. Commit messages: imperative, one concern, no Co-Authored-By or Claude/Anthropic attribution (overrides the harness reminder).
- Tests pass on Linux and Windows: no `/` assumptions in paths; the bash test skips on `win32`.
- Docs stay honest: the site is a snapshot that keeps indexing; agents run only on the laptop; the API is unauthenticated and `POST /files` is open.
- Corepack cannot write its cache in the sandbox: run tools as `node_modules/.bin/<tool>` from the package directory.

## Review Focus

1. **Snapshot overwritten while the API has it open:** the script must only restore before the API starts, and only once. Task 1.
2. **Restore runs again on every restart and wipes newer indexing:** the marker must stop it. Task 1.
3. **Snapshot with stale `-wal`/`-shm` next to the restored file:** SQLite would replay old frames over it. Task 1.
4. **API listens on loopback or the health check hits a 503 route:** Render never sees it live. Task 2.
5. **The snapshot's saved contract differs from `PCBX_JOBBOARD_ADDRESS`:** the API refuses to start (good, loud). Checked in Task 3.

---

### Task 1: The restore-once start script

**Files:**
- Create: `scripts/render-api-start.sh`
- Test: `services/api/test/render-start.test.ts`

**Interfaces:**
- Produces: `bash scripts/render-api-start.sh` reading env `DATA_DIR` (default `/var/data`) and `API_CMD` (default `exec node services/api/src/main.ts`). Files: live `$DATA_DIR/live.sqlite`, snapshot `$DATA_DIR/snapshot.sqlite`, marker `$DATA_DIR/.snapshot-restored`. Task 2 starts the service with it; Task 4's steps rely on those file names.

- [ ] **Step 1: Write the failing tests** in `services/api/test/render-start.test.ts` (`describe.skipIf(process.platform === "win32")`). Each test makes a temp `DATA_DIR`, runs `spawnSync("bash", [scriptPath], { env: { ...process.env, DATA_DIR, API_CMD: "echo API-STARTED" } })` where `scriptPath = fileURLToPath(new URL("../../../scripts/render-api-start.sh", import.meta.url))`:
  - `"with no snapshot it only starts the API"`: stdout contains `API-STARTED`; `live.sqlite` and the marker do not exist.
  - `"with a snapshot and no marker it replaces live.sqlite once, removes stale -wal and -shm, writes the marker, then starts"`: pre-create `live.sqlite` ("old"), `live.sqlite-wal`, `live.sqlite-shm`, `snapshot.sqlite` ("new"); after the run `live.sqlite` reads "new", the `-wal` and `-shm` files are gone, the marker exists, stdout contains `API-STARTED`.
  - `"with the marker present it never restores again"`: marker exists, live.sqlite ("newer"), snapshot ("new"); after the run live.sqlite still reads "newer".
  - `"it exits non-zero without starting the API when the copy fails"`: snapshot is a directory named `snapshot.sqlite` (so `cp` of a file fails); status is not 0, stdout lacks `API-STARTED`, no marker.

- [ ] **Step 2: Run to verify it fails**

  Run: `cd services/api && node_modules/.bin/vitest run test/render-start.test.ts`
  Expected: FAIL (the script does not exist), 4 tests failing.

- [ ] **Step 3: Implement `scripts/render-api-start.sh`** with `set -euo pipefail`: restore only when the snapshot is a regular file (`[ -f ]`) and the marker is absent; copy to a temp name in `$DATA_DIR` and `mv` into place (atomic); remove `live.sqlite-wal` and `-shm`; touch the marker only after the move succeeded; then `eval "$API_CMD"` (default as in Interfaces). Print one line saying whether it restored. Make it executable.

- [ ] **Step 4: Run to verify it passes**

  Run: `cd services/api && node_modules/.bin/vitest run test/render-start.test.ts`
  Expected: PASS, 4 tests.

- [ ] **Step 5: Commit** (printed for Yash, not run)

  ```bash
  git add scripts/render-api-start.sh services/api/test/render-start.test.ts
  git commit -m "render: start script that restores a copied database snapshot once"
  ```

### Task 2: The API service in the blueprint, and its guard tests

**Files:**
- Modify: `render.yaml`
- Modify: `web/test/render-blueprint.test.ts`

**Interfaces:**
- Consumes: the script and file names from Task 1.
- Produces: service name `fabswarm-api` (its URL is `https://fabswarm-api.onrender.com` unless Render renames it on a clash; Task 4 reads the real one from the dashboard).

- [ ] **Step 1: Update the tests first** (they must fail against the current blueprint). In `web/test/render-blueprint.test.ts` add a helper `serviceBlock(name: string): string` returning the text of one service (split the file on `/^  - type:/m`, pick the chunk that has `name: <name>`; throw if absent), and make `envVar` take the block text. Replace the single-service test with:
  - `"has exactly two web services: a free website with no disk, and a starter API with a 1 GB disk at /var/data"`: two `type: web`; `fabswarm-web` block has `plan: free` and no `disk:`; `fabswarm-api` block has `plan: starter`, `mountPath: /var/data`, `sizeGB: 1`.
  - `"the API listens on all interfaces and keeps its database on the disk"`: its `PCBX_HOST` is `0.0.0.0`, `PCBX_DB` is `/var/data/live.sqlite`, `startCommand` contains `scripts/render-api-start.sh`.
  - `"the API is in chain mode on Hedera testnet with the live contract"`: the four `PCBX_CHAIN_*` / `PCBX_JOBBOARD_ADDRESS` values from Global Constraints.
  - `"the API health check is a cheap route, not /health"`: `healthCheckPath` is `/ledger/balances`.
  - Extend the control-panel guard: with comments stripped, `PCBX_DEV_FAUCET`, `PCBX_OPERATOR_TOKEN` and `PCBX_WEB_CONTROLS` appear nowhere in the file.
  - Keep every existing website test, pointed at the `fabswarm-web` block.

- [ ] **Step 2: Run to verify it fails**

  Run: `cd web && node_modules/.bin/vitest run test/render-blueprint.test.ts`
  Expected: FAIL on the four new API tests (and the old single-service test is gone); website tests pass.

- [ ] **Step 3: Edit `render.yaml`:** add the `fabswarm-api` service after `fabswarm-web`. Build: `corepack enable && pnpm install --frozen-lockfile --filter @fabswarm/api...`. Start: `bash scripts/render-api-start.sh`. Env and disk as in Global Constraints. Comment that `/health` is avoided because it is 503 while the indexer lags, that the snapshot restore is described in `docs/HOSTING.md`, and update the file header (two services, the API on a paid plan). On `fabswarm-web`, change the `PCBX_API_URL` / `PCBX_PUBLIC_API_URL` comment to say they are set to the API service's Render URL.

- [ ] **Step 4: Run to verify it passes**

  Run: `cd web && node_modules/.bin/vitest run test/render-blueprint.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit** (printed for Yash)

  ```bash
  git add render.yaml web/test/render-blueprint.test.ts
  git commit -m "render: run the API as its own Starter service with a disk"
  ```

### Task 3: Rehearse the snapshot and the API locally

**Files:** none changed unless the rehearsal finds a defect.

**Interfaces:**
- Consumes: Task 1's script, Task 2's env values.

- [ ] **Step 1: Make a snapshot** from a copy of the laptop database (never the live files): copy `data/api-chain-296-0x3a55….sqlite*` into `$TMPDIR/rehearsal/`, then with `node:sqlite` run `VACUUM INTO '<dir>/snapshot.sqlite'` on the copy.
  Expected: one file, a few hundred KB, no `-wal`/`-shm` needed to open it (open it read-only and count rows in `files` and `events`).

- [ ] **Step 2: Run the script and API together in one sandboxed command** (server and checks together; the sandbox needs `testnet.hashio.io`): `DATA_DIR=$TMPDIR/rehearsal PORT=<free> PCBX_HOST=0.0.0.0 PCBX_DB=$DATA_DIR/live.sqlite PCBX_CHAIN_*` as in Global Constraints, `bash scripts/render-api-start.sh` in the background, wait for the port, then `curl` `/ledger/balances` and `/health`, and fetch one known file with `GET /files/<hash>` (take a hash from the snapshot's `files` table), then kill it.
  Expected: `/ledger/balances` is `200`; `/health` JSON has `contract` `0x3a55…` and `indexedBlock` at or above the copied cursor (resumed, not 43872549); the file returns `200` with the right bytes; a second run prints that it did not restore again.

- [ ] **Step 3: Contract mismatch check:** rerun with `PCBX_JOBBOARD_ADDRESS` set to the old `0x0a609f2B9C68197bcd326141eBF9Fd9dCD7f9038`.
  Expected: the API exits non-zero with its "indexed for another contract" error (Review Focus 5).

- [ ] **Step 4: Run the suites:** `cd services/api && node_modules/.bin/vitest run` and `node_modules/.bin/tsc -p . --noEmit`, `cd web && node_modules/.bin/vitest run`.
  Expected: all exit 0.

### Task 4: Docs, then go live (Yash drives the dashboard and the copy)

**Files:**
- Modify: `docs/HOSTING.md` (new architecture diagram and steps; remove the tunnel as the main path, keep it as the fallback for running the API on the laptop)
- Modify: `web/README.md` ("Host it for judging" paragraph)

- [ ] **Step 1: Rewrite `docs/HOSTING.md`:** status, diagram `visitor -> Render web -> Render API (disk) -> Hedera testnet`, the "snapshot that keeps indexing; agents only on the laptop" honesty line, the cost line, the steps below, and the unauthenticated-API / open `POST /files` risk. Keep the laptop-and-tunnel path as a short fallback.

- [ ] **Step 2: Print these steps for Yash, in order** (assistant runs none):
  1. Snapshot on the laptop (the demo may keep running):
     `node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('data/api-chain-296-0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d.sqlite').exec(\"VACUUM INTO 'snapshot.sqlite'\")"` then `ls -l snapshot.sqlite` (never commit it).
  2. Git: commit the plan's three commits (Tasks 1, 2, and the docs) and `git pull --rebase --autostash && git push origin main`.
  3. Render: add an SSH public key in Account Settings; apply the Blueprint (it adds `fabswarm-api`; confirm the Starter and disk cost). Wait for the first deploy of `fabswarm-api` to go live (it starts with an empty database; that is expected).
  4. Copy: `scp snapshot.sqlite <ssh-user>@ssh.<region>.render.com:/var/data/snapshot.sqlite` (Render shows the exact SSH address on the service's Connect menu), then restart the service from the dashboard. Its log must say the snapshot was restored.
  5. Watch `https://<api>.onrender.com/health` until `lagging` is `null`.
  6. In `fabswarm-web` Environment, set `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` to `https://<api>.onrender.com` (no trailing slash), save. Stop the laptop tunnel; it is no longer needed.

- [ ] **Step 3: Verify the live site** (assistant runs the curls against the two Render URLs; needs those hosts allowed): website pages `/`, `/flow`, `/stack`, `/m/mill.fabswarm.eth` all `200` and no API-problem banner; a job page's file links point at the API's Render host and one of them returns `200`; the API answers `409 CHAIN_MODE` to `POST /jobs`; `/control` says controls are off.

- [ ] **Step 4: Print the docs commit for Yash:**

  ```bash
  git add docs/HOSTING.md web/README.md docs/superpowers/specs/2026-12-04-render-api-design.md docs/superpowers/plans/2026-12-04-render-api.md
  git commit -m "docs: the API runs on Render with a restored database snapshot"
  ```
