# The API on Render (design)

> **Superseded on 4 Dec 2026 by `2026-12-04-hetzner-api-design.md`** (Yash did not want a paid Render plan and chose the always-on Hetzner box).
> Kept as history. The restore-once script and its tests from this design are reused.

Approved by Yash on 4 Dec 2026. Size: small change (blueprint, one start script, docs). It extends
`2026-12-04-render-deploy-design.md`, which put only the website on Render and left the API on the laptop behind a tunnel.

## Intent and why

Yash does not want the public site to depend on the laptop (power, sleep, Wi-Fi, a tunnel whose URL changes). With the API on
Render the site keeps showing the recorded Hedera-testnet market cycle with the laptop off, and keeps indexing new chain
events. The agents (designers, mill, verifier) still run only on the laptop: Render cannot run their `docker run` pipeline.

## Goals

- A `fabswarm-api` Render service in chain mode (chain 296, JobBoard `0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d`, units
  `hedera`, start block 43872549) whose database lives on a persistent disk.
- The laptop's current database (design files, event history, registry with payee addresses, quote logs) is the starting state,
  and the indexer resumes from its saved cursor.
- The website's `PCBX_API_URL` and `PCBX_PUBLIC_API_URL` point at the API's Render URL. No tunnel.

## Non-goals and anti-goals

- No agents, verifier or machine on Render. The site is a snapshot that keeps indexing; it shows new activity only if someone
  sends transactions to the contract. Docs must say so (honest product rule).
- `PCBX_DEV_FAUCET`, `PCBX_OPERATOR_TOKEN` and `PCBX_WEB_CONTROLS` are never set in the blueprint.
- No overwriting a database file the running API has open.
- No secrets in git or in the snapshot steps (the snapshot is the API's SQLite file only; the verifier's state files are not part of it).

## Constraints

- Disk needs a paid plan: `fabswarm-api` is Starter with a 1 GB disk (cost is Yash's to confirm in the Render dashboard).
- Render health check cannot be `/health` (503 while the indexer lags would fail the deploy); use `/ledger/balances`.
- The API binds `127.0.0.1` by default: the blueprint sets `PCBX_HOST=0.0.0.0`. `PORT` comes from Render.
- The API has no authentication. Chain mode refuses job and money writes (`409 CHAIN_MODE`), but `POST /files` stays open: anyone
  can fill the disk. Accepted for a testnet demo and written in `docs/HOSTING.md`.
- Git writes, the Render dashboard, the SSH key and the `scp` are Yash's. The assistant prepares files and prints commands.
- Tests must pass on Linux and Windows (the shell-script test skips on win32).

## Approaches

1. **Persistent disk plus a one-time snapshot copy (chosen).** Keeps the files and payee labels the registry gave the events.
   Costs a paid plan and a manual `scp`.
2. **Fresh re-index on Render, no snapshot.** Free of manual copying, but the design files (only in the laptop's database) are
   lost, so job-page file links break, and payment events are labelled from a registry that must be filled before the indexer
   starts (a snapshot-at-index-time rule in the indexer), so labels would be wrong. Not chosen.
3. **Free plan with the database committed to git as a seed.** No disk, so every sleep or deploy resets it. Not chosen.

## Decided

- Snapshot is made on the laptop with SQLite `VACUUM INTO 'snapshot.sqlite'` (one consistent file, safe while the demo runs).
- Restore-once, by a start script, not by hand: the service always runs `bash scripts/render-api-start.sh`. If
  `/var/data/snapshot.sqlite` exists and `/var/data/.snapshot-restored` does not, the script replaces `/var/data/live.sqlite`
  (and removes its `-wal` and `-shm`), writes the marker, then starts the API. The API's `PCBX_DB` is `/var/data/live.sqlite`.
  Sequence: first deploy (API starts with an empty database), `scp` the snapshot to `/var/data/snapshot.sqlite`, restart the
  service (the script restores before the API opens the file).
- Website variables are set in the dashboard to `https://<api-service>.onrender.com` (no trailing slash).

## Left to the builder

- The exact bash in the script, within the behaviour above.
- Wording of the `docs/HOSTING.md` rewrite and the printed step list.
