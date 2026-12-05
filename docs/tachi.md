# FabSwarm on Bitcoin with Tachi

FabSwarm's market runs on **Tachi signet** (the SatVM, an EVM whose gas is paid in Bitcoin from VTXOs). The same agents
that run on Hedera run here unchanged: each one acts with its own key and pays its own gas in sats. Only the adapter
underneath them differs (`packages/adapter-tachi`).

## What the agents do on their own

One job, start to finish, with no person in the loop after `deploy`:

1. **The client agent** (`pnpm autopilot` with `PCBX_CHAIN=tachi`) posts a circuit with a bounty in tFAB. `JobBoardToken`
   pulls the bounty into escrow (`postJob`, after a one-time `approve`).
2. **Three designer agents** lay out the board, commit a hash of their layout before the deadline, then reveal it.
3. Each designer **buys a check from the verifier over x402**. The designer signs an EIP-712 `Payment`. The verifier
   runs KiCad DRC, settles the payment through the designer's `AgentWallet` (it submits `payWithSig`), and posts the
   score on `JobBoardToken`. Only the verifier's key can post scores.
4. The client **finalizes**: the contract picks the smallest passing board and pays its designer the bounty from escrow.
5. The client asks both manufacturers for a print quote and **recomputes each quote** from the manufacturer's published
   rate card. It refuses a quote that does not match. It also skips any manufacturer its `AgentWallet` may not pay: it
   reads the wallet's allow-list from the chain, and the owner allowed only the mill.
6. The client **pays the print over x402**, settled before the print starts, and the manufacturer marks the job
   printing, then done.

Every step that changes state is a Tachi transaction, signed with BIP-340 Schnorr by the agent that took the step.

## Where Tachi is used

| Piece | On Tachi | Code |
|---|---|---|
| Escrow and job state | `JobBoardToken` (rules, money) + `JobBoardTokenViews` (reads, print events, reached by DELEGATECALL so each contract deploys under Tachi's 1,000,000-gas cap) | `contracts/src/JobBoardToken.sol`, `JobBoardCore.sol` |
| Money | `FabToken` (tFAB), a plain ERC-20 test token with 8 decimals. Contracts on Tachi cannot hold native value, so bounties and payments are tFAB | `contracts/src/FabToken.sol` |
| Agent spending | `AgentWallet` per paying agent. The owner sets a per-payment cap, a daily cap and the payee allow-list. The agent's key can only sign payments within those limits. The seller submits them (`payWithSig`) and pays the gas | `contracts/src/AgentWallet.sol` |
| x402 | `PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE` headers. The payload is the agent's EIP-712 signature for its wallet (`eip155:1413695561`, asset = the tFAB address). The seller simulates, settles on Tachi, and checks the token `Transfer` to itself in the receipt before it answers | `packages/adapter-tachi/src/x402.ts` |
| Transactions | VTXO inputs, Schnorr signatures, a change output, and waiting for the receipt (success means receipt status 1, never just the broadcast) | `packages/adapter-tachi/src/sender.ts` |
| Reads | a viem transport over the daemon's HTTP routes (`tachi_evmCall`, `tachi_evmLogs`, `tachi_evmReceipt`, ...), so the existing EVM adapter and the API's indexer run unchanged | `packages/adapter-tachi/src/transport.ts` |
| Gas money | signet BTC from the faucet goes into a TAURUS vault, which is registered as a VTXO. The funder then gives each agent its gas as VTXO outputs of the deploy transaction | `packages/adapter-tachi/src/fund.ts`, `deploy.ts` |

## Deployment (Tachi signet, chain 1413695561)

Addresses and transaction hashes are in [`deploy/tachi/signet.json`](../deploy/tachi/signet.json), which `tachi deploy`
writes. The spending-control transactions are in [`deploy/tachi/guard-signet.json`](../deploy/tachi/guard-signet.json),
written by `tachi guard --send`. Explorer: `https://signet.tachibtcscan.com/tx/<hash without 0x>`.

Deployed on 5 Dec 2026 from height 2093120:

| Contract | Address | Deploy tx |
|---|---|---|
| JobBoardToken (the board) | [`0xe09d2d3c728b06ab239769f7757696de7da6c217`](https://signet.tachibtcscan.com/evm/address/0xe09d2d3c728b06ab239769f7757696de7da6c217) | [3148f969...](https://signet.tachibtcscan.com/tx/3148f9694d0ada5a9e6650edbddbeb04d30f968d9a40f302e505ca7f479ce7d7) |
| JobBoardTokenViews | [`0xb287c473f9ba51fb65f2224ea614399da90299e9`](https://signet.tachibtcscan.com/evm/address/0xb287c473f9ba51fb65f2224ea614399da90299e9) | [35f4ae5a...](https://signet.tachibtcscan.com/tx/35f4ae5aa9c718f6746c5a711fda08c0941790483d3b7823f1214c9b20c3e9ad) |
| FabToken (tFAB) | [`0xead1b19d780521138d311dfe1e5ce2739b7655b5`](https://signet.tachibtcscan.com/evm/address/0xead1b19d780521138d311dfe1e5ce2739b7655b5) | [72696be6...](https://signet.tachibtcscan.com/tx/72696be62eedf2c601002a9771207e581cbed44cf198c782bfa2bd2ee08e043e) (also gave each agent its gas as VTXOs) |
| AgentWallet: client (pays the mill and the verifier) | [`0xd1c951bfa33ba04663ebf8fa7ddd0e61ab902a29`](https://signet.tachibtcscan.com/evm/address/0xd1c951bfa33ba04663ebf8fa7ddd0e61ab902a29) | [023ed227...](https://signet.tachibtcscan.com/tx/023ed227bda8f7a8e7508480a950e64eb0de923e6e36f241b1cb8de88a722c0c) |
| AgentWallet: designer d1 (pays the verifier) | [`0xd1c26f351913bccb0c7c848ab03fd4f469582b08`](https://signet.tachibtcscan.com/evm/address/0xd1c26f351913bccb0c7c848ab03fd4f469582b08) | [8af8247e...](https://signet.tachibtcscan.com/tx/8af8247ead1ee93c7786a3bfba0213b67eaaf2cfa71f2dd5dfdcc6a2bf9c4a2c) |
| AgentWallet: designer d2 | [`0xe435ed2f8614902ca92c057f375c2f13d2654155`](https://signet.tachibtcscan.com/evm/address/0xe435ed2f8614902ca92c057f375c2f13d2654155) | [6340d74e...](https://signet.tachibtcscan.com/tx/6340d74e04310813e570286b89d69b9a0d2aa869474b6d57ca698e5d5912c58a) |
| AgentWallet: designer d3 | [`0x2af29c5cc9e698872c26dc217371517220820821`](https://signet.tachibtcscan.com/evm/address/0x2af29c5cc9e698872c26dc217371517220820821) | [e52ea669...](https://signet.tachibtcscan.com/tx/e52ea6690cd2d5f0a31afce7da2f55f70f7e2e35a008a08393b1aed3b550cbe7) |

The funder [`0xc44611b77609bac70f7abbb3f149e99000c6a41d`](https://signet.tachibtcscan.com/evm/address/0xc44611b77609bac70f7abbb3f149e99000c6a41d) owns the board and the wallets. Its gas came from
faucet signet BTC deposited into a TAURUS vault (L1 `cf90a5f0336bcef83969824a83f90c766ef6a6161c33df83c157a96d64e27b3d`,
registered as VTXO `13cba57f...`). All 18 deploy and setup transactions are listed in `deploy/tachi/signet.json`.

**Spending controls, as committed transactions** (`tachi guard --send`). The client agent signed three x402 payments,
and each payee submitted `payWithSig` to the client's AgentWallet:

| Case | Result | Tx |
|---|---|---|
| Pay the mill 2 tFAB (within the 200 tFAB per-payment cap) | paid: status 1, a `Transfer` of 2 tFAB to the mill | [1b657965...](https://signet.tachibtcscan.com/tx/1b657965e399fa982b8a4ccfb69b59e71dfe0e82152df64415adb19248237d4c) |
| Pay the SIMULATED manufacturer (not on the owner's payee list) | refused on chain: status 0, `PAYEE_NOT_ALLOWED` | [fa94d48b...](https://signet.tachibtcscan.com/tx/fa94d48ba1949c438710f0643ac092234ca34587d70ca6258606e27f5840bc71) |
| Pay the mill 200.00000001 tFAB (one unit over the cap) | refused on chain: status 0, `OVER_PAYMENT_CAP` | [fec00880...](https://signet.tachibtcscan.com/tx/fec008806d621c770f20b0e70016a51722278381966caadefa6bac682c5e5e8f) |

## Run it

From the repo root, with Node 24 and `corepack pnpm install` done:

```sh
T="node --env-file=.env.local packages/adapter-tachi/scripts/tachi.ts"
$T keys        # a funder mnemonic and one even-y key per agent, appended to .env.local (never printed); prints addresses
$T check       # simulates every contract deploy on the live SatVM: gas against the 1,000,000 cap (no funds needed)
#   faucet.tachibtc.com/signet -> the funder's tb1q... address (a person signs in and posts on X; 0.005 BTC a day)
$T status      # waits for the faucet's BTC to confirm on signet
$T deposit 400000   # vault deposit + Tachi registration (one signet confirmation, ~10-20 min)
$T deploy      # contracts, agent gas, wallets, payees, tokens -> deploy/tachi/signet.json (~3 min, resumable)
$T guard --send     # the wallet allows one payment and refuses two, as committed transactions
```

The market itself (needs Docker for the KiCad pipeline image, `make image`): start the API, the verifier, the
manufacturers, the designers and the autopilot with `PCBX_CHAIN=tachi`, each with its own key:

| Agent | `PCBX_AGENT_KEY` | Extra |
|---|---|---|
| API | none | `PCBX_CHAIN=tachi` indexes the board for the website |
| verifier | `PCBX_TACHI_KEY_VERIFIER` | `PCBX_VERIFIER_STATE_FILE` |
| mill | `PCBX_TACHI_KEY_MILL` | `PCBX_X402_CLAIMS_FILE`, `--simulate` unless the Ender is armed |
| sim | `PCBX_TACHI_KEY_SIM` | `PCBX_X402_CLAIMS_FILE`, `--simulate` (labelled SIMULATED) |
| designers | `PCBX_TACHI_KEY_D1..D3` | |
| autopilot | none (reads `PCBX_TACHI_KEY_CLIENT`) | |

Seed the API's registry with `PCBX_CHAIN=tachi pnpm seed`: it writes each agent's Tachi address as its `addr` and payee
record (`eth.fabswarm.hedera-account`), which the buyers check `payTo` against, and skips the ledger faucet. The website: `PCBX_EXPLORER_TX_URL=https://signet.tachibtcscan.com/tx/{rawtx}`
and `NEXT_PUBLIC_PCBX_AMOUNT_UNIT=tFAB`.

## What is mocked or off-chain

- **tFAB is a test token** we deployed and mint. It stands in for a stablecoin; it has no value.
- **Off-chain:** the layouts, reports and Gerbers are stored on our API, addressed by their hashes, which go on chain
  (commit, reveal, score). The registry (names, rate cards, payee records) is the API's or ENS on Sepolia, not Tachi.
  The KiCad check runs in the verifier's container.
- **The SIMULATED manufacturer** does not make anything. It is labelled SIMULATED everywhere, and its AgentWallet payee is
  deliberately not allowed. The mill runs `--simulate` too unless the real Ender is armed by a person.
- **Nothing on the Tachi path is mocked.** Every address comes from a committed receipt. Every payment is a real
  `payWithSig` settlement whose token `Transfer` the seller checks in the receipt.

## Security note

- **Key custody.** Every key is a throwaway signet key in `.env.local`, which git ignores and the code never prints:
  the funder's BIP-39 mnemonic and one secp256k1 key per agent. Each agent process holds only its own key. A key must be
  even-y, so its Tachi sender, its `msg.sender` and its EIP-712 signer are one address (`keys.ts` refuses others).
- **Spending controls (on chain).** A paying agent's money sits in its `AgentWallet`, not in its key. The owner (the
  funder) sets `perPaymentCap`, `dailyCap` and the payee allow-list. The agent can only sign payments; it cannot change
  the limits or withdraw. Each signature names payee, amount, job, quote hash, a one-time nonce and an expiry, and is
  bound to the chain id and the wallet. A seller cannot raise the amount, replay a nonce or pay someone else. Signatures
  with a high `s` are refused.
- **Spending controls (off chain).** Before signing, the buyer checks that the payee is the one it verified in the
  registry, that the asset is its token and the network is Tachi. The kit's budget (`PCBX_BUDGET`) caps it further.
  The client also recomputes every quote before paying.
- **Trusted services.**
  - The Tachi signet daemon (`rpc-signet.tachibtc.com`) is trusted for reads and for broadcasting. Agents check
    receipts, not broadcast answers, and simulate before sending.
  - The verifier is trusted to run the published KiCad rules. It is the only key that may post scores.
  - Our API stores the files. Their hashes are on chain, so a swapped file is detected.
  - The faucet, and the TAURUS validators that co-sign vault exits, are Tachi's.
- **Limitations.**
  - A refused or reverted Tachi transaction still costs its sender gas and a nonce. The agents simulate first to avoid
    this.
  - One process per key: two processes with the same key could pick the same VTXOs.
  - The seller pays the settlement gas.
  - The daily cap uses block time (UTC days).
  - The owner of the board and the wallets is the funder key. There is no multisig and no timelock.
  - The contracts are unaudited hackathon code.
