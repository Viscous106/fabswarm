# Render Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the FabSwarm website on a public Render URL that shows the live Hedera-testnet market served by the laptop's API through a tunnel.

**Architecture:** One Render free web service (`fabswarm-web`, from `render.yaml`) runs `next start`. It reads the market from the laptop API through a Cloudflare tunnel (`PCBX_API_URL`), reads balances from Hedera's public RPC, and reads names and rate cards from ENS on Sepolia. No other service runs on Render.

**Tech Stack:** Render Blueprint (YAML), Next.js 16, pnpm 11 via corepack, Node 24, cloudflared, vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-render-deploy-design.md`

## Global Constraints

- Plan `free`; one service of `type: web`; no `disk:` and no worker or cron service.
- `PCBX_WEB_CONTROLS` is never set on Render (the control panel can spend HBAR).
- `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` are `sync: false` (set in the dashboard, never in git); https, no trailing slash.
- Only the API port 8790 is tunnelled; never the agents' ports and never a site with the control panel on.
- Build keeps `corepack enable && pnpm install --frozen-lockfile --filter web...` (the website imports four workspace packages).
- No `pnpm sync` claims (Yash's call, 4 Dec). Git writes and the Render dashboard are Yash's: print commands, run none.
- Commit messages: imperative, one concern, no Co-Authored-By or any Claude/Anthropic attribution (overrides the harness reminder).
- Tests must pass on Linux and Windows: no `/` assumptions in paths.
- Docs stay honest: the laptop and tunnel are a single point of failure and the text says so; the API has no auth.

## Review Focus

1. **Tunnel down or URL wrong:** the site still answers HTTP 200 with the "API problem" banner, so Render's health check does not flap. Checked in Task 3.
2. **`PCBX_WEB_CONTROLS` added by mistake:** a guard test fails. Task 1.
3. **Registry mode differs from the laptop's:** `/m/mill.fabswarm.eth` shows empty or wrong rate cards. Checked in Task 3.
4. **`PCBX_PUBLIC_API_URL` left on localhost or with a trailing slash:** file links and the copyable `verify` command point at the visitor's own machine. Checked in Task 3.
5. **Build runs out of memory at 512 MB:** a capped local build rehearses it. Task 2.

---

### Task 1: Harden the blueprint and guard it with a test

**Files:**
- Modify: `render.yaml`
- Create: `web/test/render-blueprint.test.ts`

**Interfaces:**
- Produces: the env var names Task 3 sets in the dashboard: `PCBX_API_URL`, `PCBX_PUBLIC_API_URL`, `PCBX_ENS_FROM_BLOCK` (all `sync: false`).

- [ ] **Step 1: Write the failing test** `web/test/render-blueprint.test.ts`. It reads the file as text with `readFileSync(new URL("../../render.yaml", import.meta.url), "utf8")` (no YAML parser needed; no path strings). Tests, each asserting on that text:
  - `"is a single free web service"`: exactly one `- type:` line, it is `web`, and `/^\s*plan:\s*free\s*$/m` matches; no `/^\s*disk:/m`.
  - `"never turns the control panel on"`: `/^\s*-\s*key:\s*PCBX_WEB_CONTROLS\b/m` does not match.
  - `"keeps tunnel URLs and the ENS start block out of git"`: for each of `PCBX_API_URL`, `PCBX_PUBLIC_API_URL`, `PCBX_ENS_FROM_BLOCK`, a `key: <name>` line is followed by `sync: false`.
  - `"caps Node's heap for the 512 MB build"`: the `buildCommand` line contains `--max-old-space-size=`.
  - `"reads names from ENS and balances from Hedera"`: contains `PCBX_REGISTRY` with value `ens`, `PCBX_ENS_ROOT` `fabswarm.eth`, `PCBX_CHAIN_UNITS` `hedera`.

- [ ] **Step 2: Run to verify it fails**

  Run: `corepack pnpm -F web exec vitest run test/render-blueprint.test.ts`
  Expected: FAIL on the heap cap, `PCBX_ENS_FROM_BLOCK` and `PCBX_REGISTRY` tests; the others pass.

- [ ] **Step 3: Edit `render.yaml`.**
  - Prefix the install and build commands with `NODE_OPTIONS=--max-old-space-size=400` (my call; tune by trial in Task 2). Keep `corepack enable && pnpm install --frozen-lockfile --filter web...`.
  - Add env vars `PCBX_REGISTRY: ens`, `PCBX_ENS_ROOT: fabswarm.eth`, and `PCBX_ENS_FROM_BLOCK` as `sync: false`. Add a one-line comment: it must equal the block `pnpm ens:setup` printed for the live setup version (v3 on 3 Dec), and the laptop demo must run the same `PCBX_REGISTRY` mode. (My call: ENS mode, because STATUS.md says the live names are on Sepolia. Yash to confirm in Task 3.)
  - Replace the "UNVERIFIED: never deployed" header with a line saying the blueprint is deployed from the pushed commit and points at docs/HOSTING.md. Keep the `PCBX_WEB_CONTROLS` comment.

- [ ] **Step 4: Run to verify it passes**

  Run: `corepack pnpm -F web exec vitest run test/render-blueprint.test.ts`
  Expected: PASS, 5 tests.

- [ ] **Step 5: Commit** (printed for Yash, not run)

  ```bash
  git add render.yaml web/test/render-blueprint.test.ts
  git commit -m "render: cap build heap, read names from ENS, guard the blueprint with a test"
  ```

### Task 2: Rehearse the Render build locally under the memory cap

**Files:** none changed unless the rehearsal fails (then `render.yaml` heap value only).

**Interfaces:**
- Consumes: the `buildCommand` from Task 1.

- [ ] **Step 1: Run the exact build** in a clean checkout of the working tree (inside the sandbox, `$TMPDIR` for scratch):
  `NODE_OPTIONS=--max-old-space-size=400 corepack pnpm install --frozen-lockfile --filter 'web...' && NODE_OPTIONS=--max-old-space-size=400 corepack pnpm --filter web build`
  Expected: exit 0, `next build` prints the route table.
  If it fails with "heap out of memory", raise the cap in steps of 50 (the Render limit is 512 MB total, so 450 is the ceiling), update `render.yaml`, rerun. If 450 still fails, stop and tell Yash the build must move to Starter or be done elsewhere.

- [ ] **Step 2: Smoke the start command** in one command (server and check together, sandbox networking): start `PCBX_API_URL=http://127.0.0.1:1 corepack pnpm --filter web start -p 3999` in the background, wait for the port, `curl -s -o /dev/null -w '%{http_code}' localhost:3999/`, then kill it.
  Expected: `200` (the page renders with the API-problem banner when the API is unreachable; this is Review Focus 1).

- [ ] **Step 3: Run the regular checks:** `corepack pnpm -F web typecheck` and `corepack pnpm -F web test`.
  Expected: both exit 0.

### Task 3: Update the hosting docs, then go live (Yash drives the dashboard)

**Files:**
- Modify: `docs/HOSTING.md` (status line, steps 3 and 5, the keep-warm note)
- Modify: `web/README.md` ("Host it for judging": mention the ENS vars and the keep-warm pinger)

**Interfaces:**
- Consumes: env var names from Task 1.

- [ ] **Step 1: Edit `docs/HOSTING.md`.** Replace "Status: written, never deployed" with the real status after go-live (fill the date and Render URL after Step 4). Add to step 3 the three extra vars (`PCBX_REGISTRY=ens` is in the blueprint; `PCBX_ENS_FROM_BLOCK` is set in the dashboard). Add a "Keep it awake" bullet: Render's own cron jobs are not free, so use a free external pinger (UptimeRobot or cron-job.org, 5-minute interval, `GET /`). Keep the "Know before you publish" section unchanged.

- [ ] **Step 2: Print for Yash, in order** (assistant runs none of these):
  1. Laptop: `( set -a; . ./.env.hedera; set +a; make demo-external )` and leave it running.
  2. Tunnel the API only: stable is `cloudflared tunnel login`, `cloudflared tunnel create fabswarm-api`, `cloudflared tunnel route dns fabswarm-api api.<your-domain>`, `cloudflared tunnel run --url http://localhost:8790 fabswarm-api`; fallback is `cloudflared tunnel --url http://localhost:8790` (URL changes at every restart).
  3. Git, main only: print `git status` first, then commit the pending work in small one-concern commits, then
     `git pull --rebase --autostash && git push origin main`. Never add `rough/`.
     Mention that once the blueprint is connected, every push to `main` redeploys the site.
  4. Render: New, Blueprint, pick `Viscous106/fabswarm`. Set `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` to the tunnel URL and `PCBX_ENS_FROM_BLOCK` to the block of the live ENS setup (Yash reads it from `docs/STATUS.md` or his setup output; the assistant does not read `.env*`). Deploy.

- [ ] **Step 3: Verify the live site** (assistant runs the curls against the Render URL Yash pastes; needs the sandbox's network to allow that host):
  - `curl -s -o /dev/null -w '%{http_code}'` on `/`, `/flow`, `/m/mill.fabswarm.eth`, `/stack`, and `/jobs/<id>` for an id from the home page: all `200` (`/jobs` alone is a 404: no index page).
  - `/jobs` body links to files on the tunnel host, not `localhost` (Review Focus 4); `/m/mill.fabswarm.eth` shows a real rate card (Review Focus 3); `/control` says controls are off.
  - Stop the tunnel, reload `/`: still `200` with the API-problem banner, then restart the tunnel (Review Focus 1).

- [ ] **Step 4: Finish the docs.** Put the real URL, date and the pinger's name into `docs/HOSTING.md`; print the commit for Yash:

  ```bash
  git add docs/HOSTING.md web/README.md
  git commit -m "docs: hosting steps now match the first Render deploy"
  ```
