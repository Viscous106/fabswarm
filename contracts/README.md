# contracts: JobBoard (issue #10)

`src/JobBoard.sol` is the on-chain job board. It keeps the functions, events and error names of the phase-1
`LocalJobBoard` (`services/api/src/jobBoard.ts`), so `@fabswarm/adapter-evm`'s `EvmJobBoard` can replace it behind
`JobBoardPort`.

**Tooling: Foundry, not Hardhat 3.** The issue names Hardhat 3; Foundry (`forge`, `anvil`, `cast`) and `solc` 0.8.33
are what this environment has, and nothing can be downloaded (no `forge install`, no solc auto-download). So the
project uses no fetched libraries (the one vendored source tree is `lib/permit2`, see below): `test/utils/Test.sol` is a few lines standing in for forge-std (cheatcode interface and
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

## Posting a token bounty with one Permit2 signature (JobBoardToken)

`JobBoardToken` (the token board, used on Tachi) has two ways to fund a job:

- `postJob(draftHash, rulesHash, commitDl, revealDl, scoreDl, bounty)`: the client approves the board, then calls
  this; the board pulls `bounty` with `transferFrom`. Unchanged.
- `postJobWithPermit2(client, draftHash, rulesHash, commitDl, revealDl, scoreDl, bounty, permit, signature)`: the
  client has approved [Uniswap Permit2](https://github.com/Uniswap/permit2) once (the usual Permit2 setup) and signs one
  `PermitWitnessTransferFrom` (domain `Permit2`, the chain id, the Permit2 address) with `permitted = (token, amount >=
  bounty)`, `spender = the board`, an unordered nonce, a deadline, and the witness
  `PostJob(bytes32 draftHash,bytes32 rulesHash,uint64 commitDl,uint64 revealDl,uint64 scoreDl,uint256 bounty)`.
  The board calls `permitWitnessTransferFrom` with that witness and
  `witnessTypeString = "PostJob witness)PostJob(...)TokenPermissions(address token,uint256 amount)"` (also readable on
  the board as `WITNESS_TYPE_STRING()` and `POST_JOB_TYPEHASH()`).

**Who the client is.** The client is an explicit parameter, not `msg.sender`: Permit2 checks the signature against it.
So anyone (the client, or a relayer that pays the gas) can submit. A relayer cannot change the terms, the bounty or the
client (`InvalidSigner`), reuse the signature (`InvalidNonce`), use it after the deadline (`SignatureExpired`), or ask for
more than permitted (`InvalidAmount`); a permit for another token is `BAD_TOKEN`. The money always goes to the board, and
any refund to the signing client. The board's other rules (deadlines, nonzero bounty) apply as with `postJob`.

**Where the code is.** To keep `JobBoardToken` under Tachi's 1,000,000-gas deploy cap, `postJobWithPermit2` lives in
`JobBoardTokenViews` and is reached through the board's DELEGATECALL fallback (like `getJob`). It reads the token and the
Permit2 address from the board itself, so the two cannot disagree. Permit2 is the board's 4th constructor argument
(`JobBoardToken(verifier, token, views, permit2)`): the canonical `0x000000000022D473030F116dDEE9F6B43aC78BA3` where it
exists, our own deployment elsewhere, or `address(0)` to turn the path off (it then reverts).

Tachi-profile deploy gas (measured on a Cancun anvil; `tachi check` measures it on the live SatVM):

| Contract | before | after |
|---|---|---|
| JobBoardToken | 818,959 gas (3,318 B runtime) | 836,338 gas (3,397 B) |
| JobBoardTokenViews | 407,478 gas (1,535 B) | 769,286 gas (3,208 B) |
| Permit2 SignatureTransfer (new, optional) | - | 920,232 gas (3,999 B) |

**Vendored Permit2.** `lib/permit2` is the SignatureTransfer half of Uniswap Permit2 (MIT, `lib/permit2/LICENSE`) at
commit `cc56ad0f`, as source (no submodule, no network at build time). Changes: `pragma 0.8.17` relaxed to `^0.8.17`,
and solmate's `SafeTransferLib` (AGPL) replaced by `lib/permit2/src/libraries/SafeTransferFrom.sol`. `foundry.toml`
maps `permit2/` to it and compiles `SignatureTransfer.sol` with via-ir (it does not fit the legacy pipeline's stack);
our contracts keep the legacy pipeline. Tests deploy it; on Tachi `tachi deploy --permit2` deploys it.

**Tests:** `test/JobBoardTokenPermit2.t.sol` (happy path through a relayer, wrong signer, another client named,
tampered terms and permit fields, replayed nonce, expired deadline, bounty above the permitted amount, another token,
board rules, Permit2 off, the approve path next to it). The adapter side (`packages/adapter-tachi/test/permit2.test.ts`)
signs the typed data with viem and posts through `TachiJobBoard` on anvil.

**Why the Hedera board does not need it.** `JobBoard` takes the bounty as native HBAR: `postJob` is `payable` and the
bounty is `msg.value`, so funding a job is already one transaction with no allowance at all. Permit2 exists to replace
the ERC-20 approve-then-transferFrom dance; native value has no such dance, and Permit2 cannot move native value anyway.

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
