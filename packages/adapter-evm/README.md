# @pcbx/adapter-evm

Phase-2 adapters over an EVM chain. Hedera's EVM is reached like any other chain (a JSON-RPC URL); chain id 296, the
Hashio URL and tinybar units are configuration. Built and tested against a local anvil only.

- `EvmJobBoard implements JobBoardPort` over `contracts/src/JobBoard.sol` (viem). Contract errors come back as
  `RemoteError` with the same codes the HTTP adapter raises (`NO_JOB` 404, rule violations 409).
- `EventSource`: `JsonRpcEventSource` (eth_getLogs, paged by block range) and `MirrorNodeEventSource` (Hedera mirror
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

```sh
pnpm -F @pcbx/adapter-evm test       # needs forge, anvil and solc 0.8.33 on PATH; runs forge build first
pnpm -F @pcbx/adapter-evm typecheck
pnpm -F @pcbx/adapter-evm gen:abi    # after changing JobBoard.sol (test/abi.test.ts fails on drift)
```

`test/boardConformance.ts` is the phase-1 job-board behaviour list as a function; it runs against `LocalJobBoard`
and `EvmJobBoard`, asserting the chain-inherent differences (tx hashes, gas, no Payment events, block-based cursors)
explicitly.
