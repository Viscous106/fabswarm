# @fabswarm/adapter-ens: the registry on ENSv2 (Sepolia)

`EnsRegistry` implements `RegistryPort` from `@fabswarm/core` on real ENS, so the manufacturers' rules and rate cards, the
lists of agents and their addresses are read from ENS instead of the phase-1 API.

| Port method | Read from |
|---|---|
| `getText(name, key)` | the Universal Resolver (`0xeEeE...EeEe`): the same answer any ENS client gets |
| `getAddress(name)` | the addr record: Hedera testnet coin type `2147483944` first, then ETH (`60`) |
| `textHistory(name, key)` | the name's resolver's `TextUpdated(recordId, keyHash, key, value)` logs, one row per block |
| `currentBlock(name, key)` | the block of the latest of those logs: a quote's `rateCardBlock` is a Sepolia block anyone can check |

Nothing is cached, so a rate card changed on chain is what the next quote check sees.

```ts
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import { EnsRegistry, viemReader } from "@fabswarm/adapter-ens";

const client = createPublicClient({ chain: sepolia, transport: http(RPC_URL) });
const registry = new EnsRegistry({
  reader: viemReader({ client }),
  fromBlock: 12_300_000n, // the block our records were first written in
  // only when the ENS root differs from the app's (here a hypothetical other.eth):
  alias: { fromRoot: "fabswarm.eth", toRoot: "other.eth", fromKeyPrefix: "eth.fabswarm.", toKeyPrefix: "eth.other." },
});
```

`alias` lets the app keep calling its names `*.fabswarm.eth` while the records live under another root. The live
records are under fabswarm.eth itself, so the live setup has no alias.

Public RPCs cap `eth_getLogs` (publicnode: 50,000 blocks per call), so history is read in windows of `maxLogRange`.

## Tests

`pnpm -F @fabswarm/adapter-ens test` runs the logic against an in-memory reader. `PCBX_ENS_LIVE=1` adds
`test/live.test.ts`, which reads a real ENSv2 name on Sepolia (value, two-entry history with block numbers, address).

## Putting the market on ENS: `pnpm ens:setup`

`src/setup.ts` builds the transactions; `scripts/src/ens-setup.ts` simulates or sends them.

| Name | Owner | Resolver (its only role holder) |
|---|---|---|
| `fabswarm.eth` | the operator (`PCBX_ENS_OPERATOR_KEY`) | the operator: the lists of manufacturers and designers, the library hash |
| `mill.fabswarm.eth`, `sim.`, `verifier.`, `d1.`... | **that agent's own key** (a subname in our UserRegistry) | **that agent**: its rules, rate card, endpoint, address |

So only the mill's key can change the mill's rate card, and each change is a `TextUpdated` log whose block the client
agent checks a quote against. The operator pays the gas but holds no role on any agent's resolver and no unregister
role on the subregistry. As owner of `fabswarm.eth` it could still repoint the root at another subregistry; that would
be a public event on chain, and every agent's own resolver and history would stay as they are.

```
pnpm ens:setup              # simulate the whole thing on live Sepolia (eth_simulateV1): no key, nothing sent
pnpm ens:setup -- --send    # send it (PCBX_ENS_OPERATOR_KEY in .env.local, a little Sepolia ETH)
```

**`fabswarm.eth` is already registered on Sepolia** (owner `0x36B2...a94a`, until Dec 2029). For a root that is already
registered, the setup does not register anything. Its owner (`PCBX_ENS_OPERATOR_KEY` must be that wallet's key) points the
name at our subregistry and root resolver (`ETHRegistry.setSubregistry` / `setResolver`): no fee, no commit, no 60 s wait.
A root registered to someone else is refused with the owner's address. Without a key, the simulation runs as the name's
real owner.

**Publish the addresses of the agents that run the live demo.** Each agent's address is published (addr and
`eth.fabswarm.hedera-account`), and it owns that agent's name and resolver. It is taken from `PCBX_ADDR_<AGENT>`, a public
address, or else from the agent's local key `PCBX_KEY_<AGENT>`. If the live agents run on another machine, put their
addresses in `PCBX_ADDR_MILL`, `PCBX_ADDR_SIM`, `PCBX_ADDR_VERIFIER`, `PCBX_ADDR_D1`..`D3`; only public addresses cross
machines. A mismatch makes the client refuse to pay (its payTo check).

Both paths were sent for real on Sepolia forks:
- registering a free name;
- adopting fabswarm.eth after moving it on the fork to a test operator, in 18 transactions. A rerun sends nothing.

The simulation runs every transaction in two simulated blocks 61 s apart (the registrar's commit-reveal), then resolves
every record through the Universal Resolver and compares it with what was written. It then proves the ownership: the operator
and another agent both try to change the mill's rate card and must be refused, the mill's own key changes it, and the
new card must be what resolves. `--send` runs the same simulation
first and sends nothing if it fails; a re-run skips what already exists. The registration fee is paid in ENS's
MockUSDC test token, which the script mints. `PCBX_ENS_LIVE=1 pnpm -F @fabswarm/scripts test` runs the simulation as a
test, including two cases that must fail (a tampered value, a missing registration).

### Sent for real on a Sepolia fork (2 Dec 2026)

The whole `--send` path was run against an anvil fork of Sepolia (`anvil --fork-url <sepolia rpc> --chain-id 11155111
--block-time 2`), so the transactions ran against the real ENSv2 contracts:

- the simulation, 20 transactions, the 60 s commit wait and the agent funding all ran;
- `ens:publish` changed the mill's rate card with the mill's own key at a later block, and the sim's key was refused;
- `registryFromEnv` read it all back with the app's own names: the manufacturer list, the addresses, and a 2-version
  rate-card history with its blocks;
- the website with `PCBX_REGISTRY=ens` showed that history on `/m/mill.fabswarm.eth`.

It also found a real trap. **The operator and every agent must be plain accounts with no code.** ENSv2 names are ERC-1155
tokens, and minting one to an account with code reverts with `ERC1155InvalidReceiver`. Anvil's well-known test key 0 has an
EIP-7702 delegation on Sepolia, so it cannot be used. `ens:setup --send` now checks every account first and refuses with
the reason.

To repeat it: start the fork, fund a fresh key with `anvil_setBalance`, then run with `PCBX_ENS_RPC_URL=http://127.0.0.1:8546`.

## Changing a record: `pnpm ens:publish`

An agent changes one of its own records, signed by its own key (`PCBX_KEY_<AGENT>`), the only key its resolver accepts:

```
pnpm ens:publish -- mill eth.fabswarm.pcb.ratecard @new-card.json           # simulate as the mill: allowed or not
pnpm ens:publish -- mill eth.fabswarm.pcb.ratecard @new-card.json --send    # publish it
```

Rate cards and rules are checked against core's schemas and written as canonical JSON. The old version stays in the
history; quotes from then on must name the new block. `pnpm ens:setup -- --send --fund-agents` gives the mill and the
sim a little Sepolia ETH for this.
