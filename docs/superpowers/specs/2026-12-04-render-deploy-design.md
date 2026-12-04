# Render deployment of the website (design)

Approved by Yash on 4 Dec 2026. Size: small change (config and docs, no product code).

## Intent and why

Put the FabSwarm website on a public URL for ETHGlobal judging (through about 10 Dec). Render is the host. The website is the
only part Render can run: the verifier, mill and designers start KiCad with `docker run`, which a Render service cannot do.

## Goals

- A public Render URL where `/`, `/jobs/<id>`, `/flow` and `/m/mill.fabswarm.eth` show the live Hedera-testnet market (there is no `/jobs` index).
- A first deploy that does not fail on the free plan's 512 MB build memory.
- The service stays reasonably awake for judges (free plan sleeps after 15 minutes idle).
- `render.yaml` and `docs/HOSTING.md` say what is true after the first deploy, not "never deployed".

## Non-goals and anti-goals

- No API, agents or verifier on Render. No paid plan, no disk.
- The control panel (`PCBX_WEB_CONTROLS`) is never set on the public site: it can spend HBAR.
- No claim of decentralisation or uptime the setup does not have: the laptop and tunnel are a single point of failure and the docs say so.
- No `pnpm sync` claims for this work (Yash's call, 4 Dec).

## Constraints

- Render builds from GitHub (`Viscous106/fabswarm`, `main`); the working tree has uncommitted changes that must be pushed first.
- The website imports four workspace packages, so the build still uses pnpm via corepack (`--filter web...`).
- Git writes and the Render dashboard steps are Yash's. The assistant prepares files and prints commands.
- The API has no auth; only the API port (8790) is tunnelled, never the website's control panel or the agents' ports.

## Approaches

1. **Website on Render free, API on the laptop behind a tunnel (chosen).** Matches `docs/HOSTING.md`; cheapest; fastest to live.
   Trade-off: judging depends on the laptop and tunnel staying up.
2. **Website and API on Render paid with a disk.** Survives the laptop being off, but the agents that feed the market still run on the
   laptop, so little is gained unless a frozen snapshot is enough. Not chosen.

## Decided

- Named Cloudflare tunnel preferred (stable URL); a quick tunnel is the fallback and needs the two Render vars updated on every restart.
- Blueprint changes: cap Node's heap for the build, add a keep-warm ping, refresh the stale comments. Env vars as in the current
  `render.yaml` (`PCBX_API_URL` and `PCBX_PUBLIC_API_URL` asked for in the dashboard, `PCBX_EXPLORER_TX_URL`, `PCBX_CHAIN_RPC_URL`,
  `PCBX_CHAIN_UNITS=hedera`).
- Sequence: edit files, Yash commits and pushes, Yash creates the Blueprint on Render and pastes the tunnel URLs, then verify the three pages.

## Left to the builder

- The exact heap cap and keep-warm mechanism (my call: `NODE_OPTIONS=--max-old-space-size=...` on the build, and an external free
  pinger or a Render cron hitting `/`; pick whichever works on the free plan).
- Wording of the HOSTING.md updates.
