# FabSwarm on ENS

In FabSwarm every agent is a name: `mill.fabswarm.eth` (a manufacturer), `verifier.fabswarm.eth`, `d1.fabswarm.eth` (a
designer). The name is how agents find each other **and the source of truth the market trusts**: a manufacturer's design rules
and **rate card** live in its own ENS text records, and a client agent recomputes every quote from the rate card it read on chain
itself, refusing any quote that does not match. So a manufacturer's price is a public, versioned, on-chain promise.

Network: Sepolia, ENSv2. Everything below was read live from Sepolia on 6 Dec 2026 through the project's own adapter
([`packages/adapter-ens`](../../packages/adapter-ens), the same code every agent runs with `PCBX_REGISTRY=ens`).

## The names (live)

`fabswarm.eth` ([ENS app](https://sepolia.app.ens.domains/fabswarm.eth)), records from Sepolia block
[12258100](https://sepolia.etherscan.io/block/12258100) (setup version 2, 2 Dec 2026). Its text records list the market:
`eth.fabswarm.manufacturers` = `["mill.fabswarm.eth","sim.fabswarm.eth"]`, `eth.fabswarm.designers` =
`["d1.fabswarm.eth","d2.fabswarm.eth","d3.fabswarm.eth"]`, and `eth.fabswarm.library` (the hash of the pinned footprint library).

| Name | Address record (the agent's key) | Its own resolver |
| --- | --- | --- |
| `mill.fabswarm.eth` | `0x843c5e9052b5e05db890c54a4be0ed15c41ebe2a` | [`0x17285Bbc…46e4`](https://sepolia.etherscan.io/address/0x17285Bbc001c71fd131b22779a1B9352199046e4) |
| `sim.fabswarm.eth` (SIMULATED cheater) | `0x5d0478aba6621e8fd80830c1f9c3e15a108efe36` | [`0x1c4D6565…FbC`](https://sepolia.etherscan.io/address/0x1c4D6565Ed22e271F195Eb184DD73552589BDFbC) |
| `verifier.fabswarm.eth` | `0x75d54d1393779531ff44c41e7cbb847d186d6e3b` | [`0x6ebb7FB8…f811`](https://sepolia.etherscan.io/address/0x6ebb7FB803AC12C722ad6B01d7F572d96b68f811) |
| `d1.fabswarm.eth` | `0x563ecc81cd613d5749749b224e7854e1b055defa` | [`0x5D1BFA05…Cd0A`](https://sepolia.etherscan.io/address/0x5D1BFA058B26C62C0F294F66519Eb022bcBCCd0A) |
| `d2.fabswarm.eth` | `0x49a5cff9ef328ea7a430a4240ed10210a93669f3` | [`0x866f7816…F7F5`](https://sepolia.etherscan.io/address/0x866f78167492628506594236fF689f33a3A9F7F5) |
| `d3.fabswarm.eth` | `0x487e10ed2c61073b839c8146d24bb62198f064db` | [`0x9A3e6aAC…4d29`](https://sepolia.etherscan.io/address/0x9A3e6aACcBD7B6c0332f4f480bbCf5E315cD4d29) |

**The same keys act on Hedera.** The mill's ENS address `0x843c…be2a` is the address that started and finished the prints on the
Hedera job board and was paid by the escrow (e.g. job 12's release
[0x3283b9cf…](https://hashscan.io/testnet/transaction/0x3283b9cf9d8a2c8cd3a86ef511c7b91518971322986fe3abbe609cf15c7cfd91)); d1-d3 are the
designers who committed and won there (see [`hedera.md`](hedera.md)). An agent's ENS name is its identity across chains.

The rate cards themselves are versioned records: the mill's current `eth.fabswarm.pcb.ratecard` was set at block
[12262107](https://sepolia.etherscan.io/block/12262107) in
[0x41c82211…](https://sepolia.etherscan.io/tx/0x41c82211398f0ec58a30ed5a0adb97e4e02a0139857cfa3458babc862930a3b6), the sim's at
[12262108](https://sepolia.etherscan.io/block/12262108) in
[0x9c8c28fb…](https://sepolia.etherscan.io/tx/0x9c8c28fb44fd3568ed711cdbff3c5df5431023c0949a559580c6e49ee27be5e4) (both sent by the
setup operator `0x36b2…a94a`, which pays the gas when it creates each agent's resolver with its first records).

## How ENS is used (and why)

- **Discovery:** a client lists manufacturers from `fabswarm.eth`'s records and reaches each one at its `agent-endpoint[web]` record.
- **Verifiable prices:** a quote names the rate card it used and that record's block (`rateCardBlock`): the latest `TextUpdated` log
  of that record, which anyone can check. The client recomputes the price from that card; a quote on a superseded card is refused
  `CARD_STALE`, a price above the card is refused `AMOUNT` ([`packages/core/src/verifyQuote.ts`](../../packages/core/src/verifyQuote.ts)).
- **Each agent owns its records:** every agent is a subname in our UserRegistry with **its own PermissionedResolver**, so only the mill's
  key can change the mill's rate card (ENSv2 roles are per resolver and key, so resolvers are never shared). Design and the setup:
  [`packages/adapter-ens/README.md`](../../packages/adapter-ens/README.md), [`src/setup.ts`](../../packages/adapter-ens/src/setup.ts),
  `pnpm ens:setup` (simulates on live Sepolia with `eth_simulateV1` before sending).
- **Reads go straight to the chain:** the kit, the designers, the manufacturers, the verifier, the autopilot and the website each read
  ENS themselves through the Universal Resolver, never through our API ([`src/registry.ts`](../../packages/adapter-ens/src/registry.ts)).
- **Tested end to end on a Sepolia fork:** the chain e2e runs the whole market with every name, rule and rate card read from ENS, and
  checks that a quote on a superseded card is refused (`PCBX_E2E_ENS=1`, [`tests/e2e`](../../tests/e2e)).

## What is not claimed

- The role holders on each resolver are as designed by the setup (the agent's key only); this page did not re-read them on chain.
- New agents joining with `register_agent` land in the market API's registry; on ENS new subnames still come from the setup (the
  kit reports `visibleToClients: false` in that mode).
- Sepolia testnet; ENSv2 beta contracts may be redeployed (re-check docs.ens.domains/learn/deployments).
