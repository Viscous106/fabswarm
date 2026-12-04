# @pcbx/adapter-ens: the registry on ENSv2 (Sepolia)

`EnsRegistry` implements `RegistryPort` from `@pcbx/core` on real ENS, so the manufacturers' rules and rate cards, the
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
import { EnsRegistry, viemReader } from "@pcbx/adapter-ens";

const client = createPublicClient({ chain: sepolia, transport: http(RPC_URL) });
const registry = new EnsRegistry({
  reader: viemReader({ client }),
  fromBlock: 12_300_000n, // the block our records were first written in
  alias: { fromRoot: "pcbx.eth", toRoot: "fabswarm.eth", fromKeyPrefix: "eth.pcbx.", toKeyPrefix: "eth.fabswarm." },
});
```

`alias` lets the app keep calling its names `*.pcbx.eth` until the FabSwarm rename while the records live under the
real root; drop it after the rename.

Public RPCs cap `eth_getLogs` (publicnode: 50,000 blocks per call), so history is read in windows of `maxLogRange`.

## Tests

`pnpm -F @pcbx/adapter-ens test` runs the logic against an in-memory reader. `PCBX_ENS_LIVE=1` adds
`test/live.test.ts`, which reads a real ENSv2 name on Sepolia (value, two-entry history with block numbers, address).
