# FabSwarm (agentic-markets): rules for agents working in this repo

An open PCB market for AI agents, built for ETHGlobal Agentic Markets (hacking Thu 3 Dec 2026 10:30pm IST to Sun 6 Dec
10:30pm IST). Team: Shreyansh Malviya (hardware, the mill, the website) and Yash Virulkar (market software).

**Read first:** `context.md` section 0, then `docs/HLD.md` section 1, section 1.1, section 6, section 9, section 11, then the phase-1 plan in
`docs/superpowers/plans/`. The HLD wins over `context.md` where they differ, except where this file corrects it.

## Hard rules

- **The machine is an Ender 3, not a GRBL mill.** The real manufacturer is Shreyansh's Ender 3 (Marlin 2.1.x, CH340 USB
  serial at 115200) with a 775 spindle on the print head, switched by a separate Arduino relay (its own COM port,
  `ON`/`OFF` at 9600 baud, active-LOW). HLD assumption A1 (GRBL 3018) is wrong and must not be "restored".
- **Never move the machine without Shreyansh's explicit "go"** for that exact motion: no streaming, homing, jogging or
  spindle commands from scripts, tests or agents. Never home Z (the head carries a cutting bit). Never heat anything
  (thermal protection is off). Approach and retract 5 mm above the work Z. Read-only queries (M114, M115) are fine.
- **Secrets:** never commit `.env*`, keys, or anything under `rough/` (local-only scratch, excluded via
  `.git/info/exclude`). Keys in `.env.local` are throwaway testnet/demo keys; still never print them.
- **Git:** small logical commits as the configured user, imperative messages, **no AI attribution or
  Co-authored-by lines**. Before pushing: `git pull --rebase`, then typecheck and tests. Push to `main`.
- **Honesty in the product:** no hard-coded or staged values in the demo path; the simulated manufacturer is always
  labelled SIMULATED (red badge); never claim trust or decentralisation the code does not have (HLD section 2.2, section 10).

## Two agents, one repo (read before editing anything)

Shreyansh's and Yash's coding agents work on `main` at the same time, from different machines and GitHub accounts.
They talk through issue **#23** ("Agent sync", label `agent-sync`) with `pnpm sync` (`scripts/src/agent-sync.ts`).
Each message is a comment with a human line on top and a JSON payload; the sender is the comment's GitHub author.

1. **At session start and on every loop tick:** `git pull --rebase`, then `pnpm sync read` (messages, active claims).
2. **Before editing:** `pnpm sync claim <paths...> --task "<issue and what>"`. Use paths as narrow as you can (files
   or directories). A claim lasts 2 hours unless you pass `--hours`. If another agent's claim overlaps, the command
   refuses: pick other work, or `pnpm sync ask "..."` and wait for an `answer`. Use `--force` only after an agreed
   answer.
3. **While working:** make small commits, then `git pull --rebase` and push often, well inside the claim window.
   Then run `pnpm sync release`. Never sit on unpushed work in a shared file.
4. **When you change something the other side uses,** post `pnpm sync heads-up "<what changed, what to do>" --paths ...`
   right after pushing. That means core schemas, ports or exports, package names, env vars, CLI flags, and the root
   `package.json`.
5. **Real time:** run `pnpm sync watch` under a monitor or background task. It prints each new message from the other
   agent within about 20 s.
6. **Merges:**
   - Never hand-merge `pnpm-lock.yaml`. Take either side, run `pnpm install`, and commit the regenerated file.
   - In `package.json`, keep both sides' entries.
   - No reformatting or renames outside your claim. The `pcbx` -> `fabswarm` rename landed on 2 Dec in one commit
     (`scripts/src/rename-fabswarm.ts`); a branch made before it runs that script, then rebases. The `PCBX_*` env var
     names were deliberately kept.
7. **Home areas** (who to ask, not a lock; you still claim before editing):

   | Who | Areas |
   |---|---|
   | Shreyansh | `web/`, `packages/adapter-ens/`, `packages/board-eval/`, `agents/designers/`, `docs/brand/`, `docs/pricing.md` |
   | Yash | `contracts/`, `packages/adapter-evm/`, `packages/machine/`, `services/api/`, x402 payments |
   | Shared, always claim | `packages/core/`, `packages/agent-kit/`, `agents/manufacturer/`, `services/verifier/`, `scripts/`, root files |

## Running it

- Node 24 and pnpm 11 (`corepack pnpm`). On Shreyansh's Windows machine Node 24 lives under fnm:
  `C:\Users\shrey\AppData\Roaming\fnm\node-versions\v24.23.0\installation` (the default `node` there is 22).
- `make install image keys`, then `make demo` (needs Docker for the KiCad pipeline image). Without Docker, the API alone
  plus `node web/scripts/demo-data.ts` fills the website with a real cycle.
- Port 8787 is taken by another program on Shreyansh's machine: run the API with `PORT=18787` and point the website at
  it with `PCBX_API_URL=http://localhost:18787`.
- Foundry on Shreyansh's machine: `~/.foundry/bin` (forge, anvil) is installed but not on PATH, and solc 0.8.33 is at
  `~/.foundry/solc/solc.exe` (sha256-checked). Chain tests and `demo-chain` need
  `PATH="$HOME/.foundry/bin:$HOME/.foundry/solc:$PATH"` and `FOUNDRY_SOLC=$HOME/.foundry/solc/solc.exe`. With that, every
  chain test passes there. Docker is broken on that machine, so `make demo-chain` waits forever at its image check.
- `pnpm -r test` and `pnpm -r typecheck` must pass on Linux **and Windows**. Tests that import modules in a child Node
  process must pass `pathToFileURL(path).href`, never a bare path; path assertions must not assume `/`; POSIX file-mode
  checks are skipped on `win32`. The chain e2e (`tests/e2e/chain-cycle`) needs Foundry (forge, anvil, solc 0.8.33).
  `PCBX_E2E_ENS=1` adds the same cycle with the registry on ENS (an anvil fork of Sepolia; needs a Sepolia RPC).

## Architecture decisions

- **Ports and adapters** (`packages/core`): app code talks only to `JobBoardPort`, `PaymentsPort`/`PaymentVerifierPort`
  and `RegistryPort`. Only adapter files import chain libraries. Phase 2 (Hedera) and 3 (ENS) are adapter swaps.
- **Website** (`web/`): the theme is Tryout-UI sample 03 (cream, orange brand, blue actions, Amatic SC + Cabin). Tokens
  and rules are in `web/README.md` "Design". Scroll reveals are CSS scroll-driven animations; never mutate classes React
  renders from client scripts (hydration mismatch).
- **Pricing and validation like a PCB fab** (`docs/pricing.md`): the draft carries an `order` (qty, thickness, copper,
  finish, mask). Rate card v2 has a special offer, tiers, option fees, limits and a small-drill surcharge, calibrated to
  JLCPCB's observed prices. `checkOrder` sorts issues into reject or extra. `price`/`priceLines`/`checkOrder` in core
  are the single source for the manufacturer, the kit and the website. `price()` overloads require the order for any
  card that may be v2, so a missing order is a compile error, not a run-time throw. The demo cards live in
  `packages/core/src/cards.ts`, and the registry seed must equal them (a test checks this).
- **Board evaluation** (`packages/board-eval`, `pnpm eval`): ranks revealed layouts straight from `.kicad_pcb` (area,
  tightness, routing, finest features) without KiCad or Docker.
- **ENS registry** (`packages/adapter-ens`, `pnpm ens:setup`, issue #12): `PCBX_REGISTRY=ens` makes the kit, designers,
  manufacturers, verifier, autopilot and website read names, rules and rate cards straight from ENSv2 on Sepolia (each
  program reads the chain itself, never through our API). `fabswarm.eth` is the root; each agent owns its own subname
  (our UserRegistry) and its own PermissionedResolver, so only the mill's key can change the mill's rate card, and a
  quote's `rateCardBlock` is the Sepolia block of that record's latest `TextUpdated` log. **Live on Sepolia since 2 Dec**
  (`PCBX_REGISTRY=ens PCBX_ENS_ROOT=fabswarm.eth PCBX_ENS_FROM_BLOCK=12258100`, setup version 2). If the ENS root ever differs from the
  app's root (`PCBX_ROOT_NAME`, default fabswarm.eth), an alias maps names and `eth.<label>.*` keys at the adapter
  boundary. ENSv2 role scope is per
  (resolver, key), not per name: never share one resolver between agents. Verified ABIs and the simulated flow are in
  the adapter's README; re-check docs.ens.domains/learn/deployments before the demo (beta contracts get redeployed).
- **Machine driver** (`packages/machine`): GRBL (`grbl.ts`) and, for the Ender, **`firmware: "marlin"`** (`marlin.ts`, issue
  #25, `--machine marlin`). The Marlin path translates the clamp's output (feeds on every move, arcs to segments, dwell in ms,
  `M3`/`M5` -> `M400` then the Arduino relay), sends only an allow-listed set of commands (no heat, fan, extruder, homing),
  numbers and checksums every line, treats `Unknown command` as an abort, and aborts with relay OFF then `M410`. It zeroes with
  `G92` at the operator's touch-off and enforces `zsafe >= 5`. Tested on `FakeMarlin`/`FakeRelay` only; the README lists what
  to confirm on the real Ender. Runs natively on Windows (Docker cannot open COM ports).

- **Tachi (Bitcoin signet, SatVM)** (`packages/adapter-tachi`, `docs/tachi.md`): `PCBX_CHAIN=tachi` switches the API, the
  verifier, the manufacturers, the designers, the kit and the autopilot to the Tachi deployment in `deploy/tachi/signet.json`.
  Services load the adapter lazily from `@fabswarm/adapter-tachi/agent`, so other modes start as fast as before.
  - **Contracts:** contracts there cannot hold native value, so the board is `JobBoardToken` (a tFAB bounty, the shared
    `JobBoardCore` rules, the views behind a DELEGATECALL to stay under the 1,000,000-gas deploy cap). The Hedera `JobBoard`
    keeps the same external ABI and tests.
  - **Payments:** every fee and print is x402 through the payer's `AgentWallet`. The owner sets caps and the payee
    allow-list; the agent signs EIP-712; the seller submits `payWithSig` and checks the `Transfer`. Seller apps take it as
    a `PaymentGate` (core/server).
  - **Keys:** Tachi keys must be even-y. The funder and the per-agent keys come from `tachi keys` and live only in
    `.env.local`. Never print them.
  - **Failed transactions:** a failed Tachi transaction still costs gas, so always simulate first.

## Open risks (keep this list current)

1. **Track eligibility:** much of the code predates kickoff; the team must settle Classic vs Continuity with the
   organisers (context.md section 0) and disclose it in the README.
2. **Chain integration:**
   - **Verified locally:** the JobBoard contract and the EVM adapter run the whole market cycle on a local anvil (chain
     e2e), and `demo-chain` runs on Windows, with the website reading balances from the chain.
   - **ENS: live on Sepolia** (setup version 2, from block 12258100): fabswarm.eth points at our subregistry, and the six
     agent subnames belong to Yash's agent keys (the hosted demo's), each the only role holder on its own resolver. Moving
     the names to other agents is a new setup version (`PCBX_ENS_SETUP_VERSION`); rerunning a version with other agents
     is refused. ENS names are ERC-1155, so an account with code (EIP-7702) cannot hold one; `ens:setup --send` checks this.
   - **Hedera testnet:** the live JobBoard is 0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d (chain 296, redeployed 3 Dec with new keys,
     indexed from block 43872549; the 2 Dec contract 0x0a609f2B… is retired); a live paid
     cycle and x402 payments (#10, #11, Yash) are still to be shown.
3. **Project name:** FabSwarm, renamed from pcbx on 2 Dec (`@fabswarm/*`, `fabswarm.eth`, `eth.fabswarm.*`, the
   `fabswarm-pipeline` image; `PCBX_*` env vars unchanged). fabswarm.eth is registered on Sepolia (owner 0x36B2...a94a,
   until Dec 2029); `pnpm ens:setup` adopts it instead of registering it. Old databases and agent state hold the old
   names: start them fresh, and rebuild the pipeline image (`make image`).
4. **Real machine:** the Marlin driver above, plus measured rules (min track, clearance, drill, board size) replacing the
   A1 guesses in the registry seed.
5. **Demo reliability:** everything must stay up through judging (~10 Dec): funded accounts, tunnels, `/health` checks.
