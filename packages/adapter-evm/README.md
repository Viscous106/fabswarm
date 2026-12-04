# @fabswarm/adapter-evm

Phase-2 adapters over an EVM chain. Hedera's EVM is reached like any other chain (a JSON-RPC URL); chain id 296, the
Hashio URL and tinybar units are configuration. Built and tested against a local anvil only.

- `EvmJobBoard implements JobBoardPort` over `contracts/src/JobBoard.sol` (viem). Contract errors come back as
  `RemoteError` with the same codes the HTTP adapter raises (`NO_JOB` 404, rule violations 409).
- `EventSource`: `JsonRpcEventSource` (eth_getLogs, paged by block range; `logsInRange(from, to)` returns every log of
  the contract in a block range with its transaction index, unfiltered, which services/api's indexer reads) and `MirrorNodeEventSource` (Hedera mirror
  node REST, 7-day windows). **The mirror source is tested only against a fake fetch; it has not been exercised
  against a live mirror node.**
- `ChainPayments` / `ChainPaymentVerifier`: `PaymentsPort` / `PaymentVerifierPort` over plain native transfers with
  the LocalLedger's quote-binding memo as calldata. **Not x402**: real x402 settlement needs the facilitator, which
  could not be reached, built or tested here.
- `units.ts`: the port's integer tinybars vs the chain's value units. Hedera: JSON-RPC `value` is weibars
  (`rpcPerUnit = 10^10`), `msg.value` is tinybars (`contractPerUnit = 1`). Anvil (31337): 1:1 wei. Other chains must
  pass `units` explicitly. Conversions are exact or they throw.

Signers: every port call names its actor; the adapter sends as that actor, so `accounts` must hold its key
(`privateKeyToAccount(...)`), or name a node-managed address (anvil). Otherwise `NO_SIGNER`. Transactions of one signer
are sent one at a time (until the receipt) across every adapter instance in the process, so parallel calls never race
for a nonce (`oneAtATime`, `test/sameSigner.test.ts`); two processes sharing a key are not covered.

`chainPortsFromEnv(env, { key })` (`src/fromEnv.ts`) is what the services call in chain mode: one actor's ports from the
environment and that actor's `0x` private key. It returns `{ board, payments, paymentVerifier, network, asset, units, address }`
(`EvmJobBoard`, `ChainPayments`, `ChainPaymentVerifier`; all on one transport and the per-signer send queue).

| Variable | |
| --- | --- |
| `PCBX_CHAIN_RPC_URL` | required: JSON-RPC endpoint |
| `PCBX_JOBBOARD_ADDRESS` | required: the deployed JobBoard (must have contract code there) |
| `PCBX_CHAIN_ID` | optional; default read from the node; if set it must match the node |
| `PCBX_CHAIN_UNITS` | optional `native` (1 wei per port unit, asset ETH), `hedera` (tinybars, relay weibars on the wire, asset HBAR) or `scaled` (**demo / anvil only**: 10^10 wei per unit on the wire and in the contract, asset reported as HBAR; it does not model Hedera's asymmetric split). Default by chain id as `unitsFor` does (unknown chains must say). Refused when it does not fit the chain (`checkUnitsForChain`, shared with the API): only `hedera` on chain ids 295-298, never `hedera` on a local dev chain (31337) |
| `PCBX_CHAIN_START_BLOCK` | the JobBoard's deployment block: where every event scan (`getJob`, `listJobs`, `events`) starts. **Required** except on a local dev chain (`LOCAL_DEV_CHAIN_IDS`, 31337), where it defaults to `0`; an explicit value is honoured on any chain. A live chain read from block 0 would take thousands of `eth_getLogs` pages per call (Hedera testnet's head is in the tens of millions). Refused with a `ChainConfigError` naming the variable (`resolveStartBlock`, `parseStartBlock`; the API's chain mode uses the same two) |
| `PCBX_ALLOW_MAINNET` | `1` lets Hedera mainnet (chain 295) through; without it the chain id is refused (`assertNotMainnet(chainId, env)`, also used by the API's chain mode and scripts/external-check) |

`network` is `chain:<chainId>` (the verifier insists on it; quotes carry it) and `asset` is `HBAR` for hedera units, `ETH` for
native. A missing or wrong setting throws `ChainConfigError` (`code` `BAD_CONFIG`, status 400, `variable` = the variable name or
`key`). Neither the key nor the RPC URL (hosted endpoints put an API key in the path) is ever put in an error.
`ChainError` keeps only a redacted `{ name, message }` summary of the underlying error as its (non-enumerable) `cause`, with
every URL removed (viem puts `URL: <rpc url>` in its messages, and `util.inspect` prints a `cause`), so logging a thrown error
cannot leak a keyed RPC URL; `.code` and `.status` are unchanged. The event scan starts at `PCBX_CHAIN_START_BLOCK` (block 0
only on a local dev chain).

```sh
pnpm -F @fabswarm/adapter-evm test       # needs forge, anvil and solc 0.8.33 on PATH; runs forge build first
pnpm -F @fabswarm/adapter-evm typecheck
pnpm -F @fabswarm/adapter-evm gen:abi    # after changing JobBoard.sol (test/abi.test.ts fails on drift)
```

`test/boardConformance.ts` is the phase-1 job-board behaviour list as a function (exported as
`@fabswarm/adapter-evm/conformance`); it runs against `EvmJobBoard` here and against `LocalJobBoard` in
`services/api/test/conformance.local.test.ts` (so this package does not depend on `@fabswarm/api`), asserting the chain-inherent differences (tx hashes, gas, no Payment events, block-based cursors)
explicitly.
