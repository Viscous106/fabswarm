# Sponsor write-ups: status

The partner rubrics are read at kickoff (Thu 3 Dec, 10:30pm IST). Nothing here answers a rubric yet, because writing
answers before reading the questions would be guessing. This file records what is **actually built and tested** per
sponsor, so the real write-ups start from facts.

## Hedera (contract + x402 payments)

| Piece | State |
| --- | --- |
| Same 402 header names as x402 v2 (`PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE`), quote-bound payments | built and tested against the local ledger |
| `JobBoard.sol` + `EvmJobBoard` adapter, tested on a local EVM | see `contracts/README.md` (phase 2 work, local EVM only) |
| Deployed on Hedera testnet (chain 296) | **not done**: needs a funded ECDSA testnet account and network access |
| Real x402 settlement through a facilitator (`@x402/*` 2.32.0) | **not done**: the facilitator could not be reached from the build environment, and no testnet account exists yet |
| HashScan links on the website | the site turns a configured URL template into links (`PCBX_EXPLORER_TX_URL`); unset in phase 1 |

## ENS

| Piece | State |
| --- | --- |
| ENS-style record keys (`eth.pcbx.*`, `agent-endpoint[web]`, ...), versioned rate-card history, `RegistryPort` | built and tested against a local registry |
| Live names and records on Sepolia (`EnsRegistry`) | **not done**: needs the project name (issue #15), a funded Sepolia key and network access |

## What is real today

The market cycle (post, compete, verify, refuse the cheater, pay, print) runs end to end locally with the real KiCad
pipeline. Money is a local ledger, names are a local registry. See the root `README.md` for the security model.
