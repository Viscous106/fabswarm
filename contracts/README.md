# contracts: JobBoard (issue #10)

`src/JobBoard.sol` is the on-chain job board. It keeps the functions, events and error names of the phase-1
`LocalJobBoard` (`services/api/src/jobBoard.ts`), so `@fabswarm/adapter-evm`'s `EvmJobBoard` can replace it behind
`JobBoardPort`.

**Tooling: Foundry, not Hardhat 3.** The issue names Hardhat 3; Foundry (`forge`, `anvil`, `cast`) and `solc` 0.8.33
are what this environment has, and nothing can be downloaded (no `forge install`, no solc auto-download). So the
project uses no libraries: `test/utils/Test.sol` is a few lines standing in for forge-std (cheatcode interface and
asserts). Point `FOUNDRY_SOLC` at a solc 0.8.33 binary; the package scripts default it to the `solc` on `PATH`.

## Build and test

```sh
cd contracts
FOUNDRY_SOLC=$(command -v solc) forge build
FOUNDRY_SOLC=$(command -v solc) forge test        # or: pnpm -F @fabswarm/contracts test
```

`test/JobBoard.t.sol` mirrors `services/api/test/jobBoard.test.ts` (the plan's W5 list) case for case, then adds
security cases: re-entry from a malicious winner, a winner that refuses payment, a return-data bomb, a gas-burning
winner, non-verifier scoring, owner-only `setVerifier`, double finalize/refund, exact escrow accounting across jobs,
three-way ties, copied reveals and replayed commitments, and a fuzzed check that the incrementally tracked best
equals a full scan.

The adapter (`packages/adapter-evm`) also runs the phase-1 behaviour suite against this contract on a local anvil
through `EvmJobBoard`: `pnpm -F @fabswarm/adapter-evm test` (it runs `forge build` first).

## Contract notes

- **Commitment:** `keccak256(abi.encode(uint256 jobId, address designer, bytes32 layoutHash, bytes32 salt))`, also
  exposed as `commitmentOf(...)`. Equal to `packages/core` `commitment()` (shared vector `0x36e8b4…fe64`).
- **Best score tracked as scores arrive:** smallest `areaMm2` among passes, a tie goes to the earlier reveal.
  `finalize` has no loop; the contract has no loops at all.
- **Units:** the bounty is `msg.value` as the chain reports it, never scaled: tinybars on Hedera, wei on anvil.
  The adapter converts at its boundary (`packages/adapter-evm/src/units.ts`).
- **Payouts:** `call{value:}` with no return-data copy (never `transfer`/`send`, which cannot create Hedera hollow
  accounts), after the state is settled (checks-effects-interactions), under a re-entrancy lock on every
  state-changing function. If the recipient refuses the payment, the amount is credited to `owed[recipient]`
  (`PayoutDeferred` event) and can be pulled with `withdraw()`. A job therefore always settles exactly once, and a
  hostile winner or client can only delay their own money.
- **Errors** are named exactly like the API's codes: `NO_JOB`, `BAD_DEADLINES`, `COMMIT_CLOSED`,
  `ALREADY_COMMITTED`, `REVEAL_WINDOW`, `COMMIT_MISMATCH`, `ALREADY_REVEALED`, `NOT_VERIFIER`, `NOT_REVEALED`,
  `ALREADY_SCORED`, `SCORE_CLOSED`, `TOO_EARLY`, `NO_PASS`, `HAS_PASS`, `SETTLED`, `NOT_FINALIZED`, plus the
  ledger's `BAD_AMOUNT` (zero bounty) and the contract-only `NOT_OWNER`, `NOTHING_OWED`, `REENTRANT`, `PAY_FAILED`.
- **Differences from HLD §11.2** (all additive): `Committed` also carries the commitment, `Finalized` and
  `Refunded` also carry the amount, caller (and client), so the adapter emits the same event data as
  `LocalJobBoard`; `withdraw`, `owed`, `getJob`, `getEntry`, `commitmentOf`, `jobCount` and the `VerifierSet`,
  `PayoutDeferred`, `Withdrawn` events are new. The owner is fixed at deployment (no ownership transfer); the
  owner can only change the verifier (`address(0)` disables scoring). Not upgradable, no pause.
- **EVM version `paris`** (no PUSH0, no transient storage) to stay safe on Hedera until a newer target is confirmed
  on chain 296.

## Deploy

`script/deploy.sh` runs `script/Deploy.s.sol` with forge. Everything comes from the environment; the key is read
inside the script with `vm.envUint` and is never put on a command line, printed or written (the adapter's
`test/deploy.test.ts` checks the output, forge's broadcast record and its cache for it).

Locally (anvil's first default account is a public test key):

```sh
anvil &   # in another terminal
cd contracts
RPC_URL=http://127.0.0.1:8545 \
DEPLOYER_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
VERIFIER_ADDRESS=0x70997970C51812dc3A010C7d01b50e0d17dc79C8 \
bash script/deploy.sh
# -> JOBBOARD_ADDRESS=0x...
```

### Hedera testnet (deployed 2 Dec 2026 with exactly the commands below; no extra forge flags were needed)

Needed: an **ECDSA** testnet account with HBAR (portal.hedera.com; ED25519 accounts cannot deploy), its hex
private key, and the verifier's EVM address.

```sh
cd contracts
FOUNDRY_SOLC=$(command -v solc) forge build
read -rs DEPLOYER_PRIVATE_KEY && export DEPLOYER_PRIVATE_KEY    # paste the key; keeps it out of shell history
RPC_URL=https://testnet.hashio.io/api VERIFIER_ADDRESS=0x<verifier> bash script/deploy.sh --slow
```

Not needed on Hashio so far: `--legacy`, `--with-gas-price`, `--skip-simulation` (the deploy worked with only `--slow`). Still untested: the Sourcify verification on chain 296, which would be something like

```sh
forge verify-contract <address> src/JobBoard.sol:JobBoard --chain-id 296 \
  --verifier sourcify --verifier-url https://server-verify.hashscan.io/ \
  --constructor-args $(cast abi-encode "constructor(address)" 0x<verifier>)
```

Then record the address (and the deployment block) in `docs/` and env, and configure the adapter:

```ts
new EvmJobBoard({
  rpcUrl: "https://testnet.hashio.io/api", chainId: 296, contractAddress, fromBlock, privateKey, // units default to tinybars
  events: new MirrorNodeEventSource({ baseUrl: "https://testnet.mirrornode.hedera.com", contract: contractAddress, startTimestamp }),
});
```

## Payments are not x402 here

`@fabswarm/adapter-evm` also has `ChainPayments` / `ChainPaymentVerifier`: plain native-value transfers carrying the
LocalLedger's quote-binding memo as calldata, checked from the receipt. That is **not x402**. Real x402 settlement on
Hedera (issue #11: `@x402/hedera`, the x402.org or Blocky402 facilitator) needs the facilitator, which this
environment cannot reach; it was neither built nor tested.
