# Sponsor write-ups: status

The partner rubrics are read at kickoff (Thu 3 Dec, 10:30pm IST). Nothing here answers a rubric yet, because writing
answers before reading the questions would be guessing. This file records what is **actually built and tested** per
sponsor, so the real write-ups start from facts.

## Hedera (contract + x402 payments)

| Piece | State |
| --- | --- |
| Same 402 header names as x402 v2 (`PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE`), quote-bound payments | built and tested against the local ledger |
| `JobBoard.sol` + `EvmJobBoard` adapter, tested on a local EVM | see `contracts/README.md` (phase 2 work, local EVM only) |
| Deployed on Hedera testnet (chain 296) | **done 2 Dec 2026**: `JobBoard` at `0x0a609f2B9C68197bcd326141eBF9Fd9dCD7f9038`, deployment block 43839889. A full cycle ran through finalize with real native transfers (bounty, fees, award). The print payment to the mill has not happened yet. Contract source not yet verified on Sourcify/HashScan |
| Real x402 settlement through a facilitator (`@x402/*` 2.32.0) | **not done**: the facilitator could not be reached from the build environment, and no testnet account exists yet |
| HashScan links on the website | the site turns a configured URL template into links (`PCBX_EXPLORER_TX_URL`); unset in phase 1 |

## ENS

| Piece | State |
| --- | --- |
| ENS-style record keys (`eth.fabswarm.*`, `agent-endpoint[web]`, ...), versioned rate-card history, `RegistryPort` | built and tested against a local registry |
| `EnsRegistry` (`packages/adapter-ens`): reads through the Universal Resolver, history and block numbers from `TextUpdated` logs | built; **checked live** on Sepolia against an existing ENSv2 name |
| `PCBX_REGISTRY=ens` in the kit, designers, manufacturers, verifier, autopilot and website | built and unit-tested; not yet run against our own names (they are not registered yet) |
| `pnpm ens:setup`: `fabswarm.eth`, one subname and one resolver per agent, owned by that agent's key | **simulated** end to end against live Sepolia state (all transactions succeed, all records resolve, only the mill's key can change its rate card); **not sent**: needs a funded Sepolia key |
| `pnpm ens:publish`: an agent changes its own record with its own key | built; needs the names above |

## Built offline, never run live

- `packages/adapter-x402`: x402 v2 seller middleware, buyer with spend controls, claim stores and a mock facilitator that wraps
  the real `@x402/hedera` verification code. Not wired into any service; its README has the wiring checklist.
- The x402 adapter cannot be claimed in a sponsor write-up as working until a live run exists (see `docs/LIVE-INTEGRATION.md`).
  The ENS adapter is Shreyansh's (`packages/adapter-ens`): reads checked live, setup simulated against live state, not sent.
  An earlier offline version written by Yash's overnight run (tested against a MOCK resolver on anvil) is not in the tree; it
  is kept locally under `rough/adapter-ens-offline` for reference only.

## What is real today

The market cycle (post, compete, verify, refuse the cheater, pay, print) runs end to end locally with the real KiCad
pipeline. Money is a local ledger, names are a local registry. See the root `README.md` for the security model.
