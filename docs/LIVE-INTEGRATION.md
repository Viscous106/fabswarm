# Going live: what exists offline, what is left, in what order

Everything here was built and tested **without network access**: the build sandbox could not reach Hedera (Hashio, the mirror
node), the x402 facilitator or Sepolia. This page is the bridge to the first live run (issues #10, #11, #12, and the hosting
part of #21). **Every item marked UNVERIFIED LIVE has never run against the real service**; expect the first live run to find
bugs, and budget time for it.

Owners (from `CLAUDE.md`): **Yash = market software** (this page), **Shreyansh = hardware, the mill and the website**
(issue #25 for the real machine).

## What you need before starting

| Need | For | How |
| --- | --- | --- |
| A funded Hedera **ECDSA** testnet account (the deployer) | deploying the contract | portal.hedera.com, 100 HBAR/day per account. ED25519 accounts cannot deploy |
| The market's seven actor keys, **new keys for a live network** | the demo stack | `pnpm keys --force`, then fund each address (the check prints the table) |
| The Hashio RPC URL `https://testnet.hashio.io/api`, chain id 296 | everything on-chain | rate-limited; a keyed provider is safer for judging |
| A funded Sepolia key (`PCBX_ENS_OPERATOR_KEY`) | ENS | done: the owner of `fabswarm.eth` sent the setup on 2 Dec (#12) |
| Network access from wherever you run this | all of it | the build sandbox had none |

## Order of work (each step gives something visible; stop at any point and the demo still works)

1. **Hedera, board and payments as they are today (issue #10). DONE on 2 Dec 2026, through the paid print** (contract `0x0a609f2B9C68197bcd326141eBF9Fd9dCD7f9038`, block 43839889; job 2's mill paid in `0xe243951908f29f40d2484405014ff0dcbafce5bb183a64a1d205b82ebd39851d`, block 43843589; see "First live run" in `HEDERA-RUNBOOK.md`). Follow [`HEDERA-RUNBOOK.md`](HEDERA-RUNBOOK.md): deploy
   `JobBoard` with `contracts/script/deploy.sh`, set `PCBX_CHAIN_UNITS=hedera` and the **exact deployment block**, run
   `make demo-external`. Payments are native transfers (not x402). Success = `make autopilot-chain` completes a cycle and
   `/flow` shows transactions you can open on HashScan (set `PCBX_EXPLORER_TX_URL=https://hashscan.io/testnet/transaction/{tx}`).
   - UNVERIFIED LIVE: Hashio's `eth_getLogs`/`getBlock` limits and rate limits, the real weibar/tinybar split through the relay
     (the code converts with `rpcPerUnit = 10^10`, `contractPerUnit = 1`; anvil cannot model the asymmetry, the unit tests do),
     hollow-account creation by a native transfer, how many HBAR each actor really needs, the mirror node's lag.
   - Likely first failures: units (`BAD_UNITS`), `429`, a slow indexer (`/health` 503 "catching up" is normal), nonces.
   - Also UNVERIFIED LIVE: the `eth_getLogs` block-range cap. The API indexer reads 200 blocks per poll, the agents' event reader
     1,000 per request (`maxBlockRange` in `packages/adapter-evm/src/events.ts`); if Hashio answers with a range error, lower it.
     Also: `wait-health --pid` may not see a Git Bash process on Windows (bash's pid is not the Windows pid Node checks), and
     `scripts/demo.sh` does not pass `PCBX_ROOT_NAME` / `PCBX_VERIFIER_NAME` to the API (the defaults match the seed).
2. **ENS names and records (issue #12). DONE on 2 Dec 2026:** `fabswarm.eth` on Sepolia, records from block 12258100 (setup version 2). Run every
   agent and the website with `PCBX_REGISTRY=ens PCBX_ENS_ROOT=fabswarm.eth PCBX_ENS_FROM_BLOCK=12258100`.
   - The names belong to the hosted demo's agent keys (Yash's). If those keys change, run a new setup version
     (`PCBX_ENS_SETUP_VERSION=3` with `PCBX_ADDR_<AGENT>`): it prints the new `PCBX_ENS_FROM_BLOCK`.
   - ENSv2 beta contracts get redeployed: re-check docs.ens.domains/learn/deployments before the demo.
   - An earlier offline adapter written overnight (MOCK-resolver tests, incremental log cache with reorg handling) is archived at
     `rough/adapter-ens-offline` (local, not committed); take pieces from it only if the live adapter needs them.
3. **x402 on Hedera (issue #11). DONE live on 6 Dec 2026:** job 7 on the JobBoard `0x3a55a7cc…e523d` paid three verification fees and
   the print (0.69638 HBAR, `0.0.9185802@1796501317.877334868`) through `https://x402.org/facilitator`, each `SUCCESS` on the mirror
   node; see "Third run" in [`HEDERA-RUNBOOK.md`](HEDERA-RUNBOOK.md) for every link and the four failures fixed on the way (relay ban,
   board reads from the deployment block, payee records as EVM addresses, a cold stack). Run it with `PCBX_PAYMENTS=x402
   PCBX_X402_FEE_PAYERS=0.0.9185802 make demo-external`. The original plan, kept for the record: `packages/adapter-x402` had the seller
   middleware, the buyer, the claim stores and a mock facilitator, then unwired. Its README has the exact **wiring checklist** (about seven changes in `verifyQuote.ts`, `ports.ts`,
   `paid.ts`, the manufacturer and verifier apps), and it explains why slow side effects (a Gerber export up to 120 s, a
   verifier pipeline up to 180 s) do not fit the ~120 s window of a signed payload, with a recommended option per service.
   Do this last: it changes the money path of both services.
   - VERIFIED LIVE (6 Dec): the facilitator's verify and settle, consensus acceptance of the signed transfer, the fee payer
     `0.0.9185802`, the seller's replay of a used payload from its claim store (no second charge).
   - STILL UNVERIFIED LIVE: a duplicate settle answered by the facilitator, its alias policy on a hollow account, its rate limits.
4. **Keep it alive through judging (issue #21).** Persistent databases per contract (external mode does this), the verifier's
   state file, `/health` monitoring, funded accounts, tunnels; the control panel and the phase-1 API have **no authentication**
   and must stay on localhost.

## Safety rules that already protect you (do not remove them)

- Chain settings (`PCBX_CHAIN_*`, `PCBX_JOBBOARD_ADDRESS`) are refused if they come from the keys file; they live in the
  shell or in a separate `.env.hedera`, so a "local" run can never spend on a live chain by accident.
- `scaled` units are demo-only and refused on Hedera ids; `hedera` units are refused anywhere else; Hedera **mainnet** is
  refused unless `PCBX_ALLOW_MAINNET=1`.
- External mode deploys nothing, funds nobody and prints no key.
- A failed payment path never marks a job paid twice; a job already journaled on a real machine is never re-milled.

## When something fails on the day

Start from the runbook's failure table, then `curl <api>/health` (chain mode reports `indexedBlock`, `head` and `lagging`),
then the service logs under `$LOG_DIR`. If the chain is the problem, roll back to the local demo: `make demo` still works
and shows the same market with a local ledger.
