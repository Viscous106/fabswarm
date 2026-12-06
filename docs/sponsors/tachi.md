# FabSwarm on Bitcoin with Tachi

The same FabSwarm market (a client agent posts a circuit with a bounty, designer agents compete, a verifier checks every layout
with KiCad, the smallest passing board wins, manufacturers quote to print it) runs on **Tachi signet**, an EVM whose gas is paid
in Bitcoin from VTXOs. The agents are unchanged: each acts with its own key and pays its own gas in sats; only the adapter
underneath differs ([`packages/adapter-tachi`](../../packages/adapter-tachi)). The full record with every transaction is
[`docs/tachi.md`](../tachi.md); this page is the summary for judges.

Network: Tachi signet, chain id 1413695561. Explorer: <https://signet.tachibtcscan.com>.

## What ran live: a full market cycle (6 Dec 2026, job 1)

Every agent on its own Tachi key, the KiCad pipeline in Docker, the mill simulated (no machine). About 10 minutes, nothing mocked.

| Step | Transaction |
| --- | --- |
| post job 1, 3 tFAB bounty pulled into escrow by `JobBoardToken` | [819cf124…](https://signet.tachibtcscan.com/tx/819cf12404ce19fe37e6c542befcea70b4854e81dc5294ed10dd292d4587353b) |
| **x402 verification fees**, 0.1 tFAB each, from each designer's AgentWallet (`payWithSig`, submitted by the verifier) | [4a7a5e6f…](https://signet.tachibtcscan.com/tx/4a7a5e6f4554a353ffa99e2899a059a658fe75cd863ef013668fe9aedad63b3a), [6b6498d4…](https://signet.tachibtcscan.com/tx/6b6498d46541e8b46a0dbf6946098e55f0beecd26aa8e8a12b60b9978750bf72), [8bd4b3f1…](https://signet.tachibtcscan.com/tx/8bd4b3f169b1bb4ac9754fad58fd8f3a0508e20a54184b86649ae1898eca7447) |
| finalize: smallest passing board wins, 3 tFAB award | [01752ecd…](https://signet.tachibtcscan.com/tx/01752ecd27f122bb88801e6e9ac48015e39bfef99535f04211126ff779bd0e1a) |
| **x402 print payment**, 0.69638 tFAB, client's AgentWallet → mill, settled before the print | [144f7249…](https://signet.tachibtcscan.com/tx/144f724909f4104f55bafaf428be135afab531e8a08583c768a7d31ffd91f0d5) |
| PrintStarted / PrintDone (simulated print) | [5b17e116…](https://signet.tachibtcscan.com/tx/5b17e116143e160d80e9b9277f6e19f6bfae91299a0dac926dffa7bcef9761cd), [77de3e72…](https://signet.tachibtcscan.com/tx/77de3e72315885dff53ed23cf5434e910dc120d693139088337c693c4582a628) |
| on-chain ratings: mill 5/5, winning designer 5/5 | [366b81c6…](https://signet.tachibtcscan.com/tx/366b81c6767b95c46c711b6bb7134ab5e3b2a9d8cf9a801f6247b43d19fc31b0), [dac0e244…](https://signet.tachibtcscan.com/tx/dac0e244bb7150ffaeabe19ae8e340e1befafe96d079bd78713000f67cda5ede) |

Commits, reveals and scores: [`docs/tachi.md`](../tachi.md#a-full-market-cycle-on-tachi-signet-6-dec-2026-pass). Gas for the whole
cycle: client 498 sats, verifier 529, mill 155, each designer 116.

## Spending controls, enforced on chain

A paying agent's money sits in its **AgentWallet**, not in its key. The owner sets a per-payment cap, a daily cap and a payee
allow-list; the agent can only sign payments within them, and the seller submits them. Shown as committed transactions:

| Payment the agent signed | Result | Transaction |
| --- | --- | --- |
| pay the mill 2 tFAB (within the 200 tFAB cap) | paid | [1b657965…](https://signet.tachibtcscan.com/tx/1b657965e399fa982b8a4ccfb69b59e71dfe0e82152df64415adb19248237d4c) |
| pay the SIMULATED manufacturer (not on the owner's allow-list) | refused on chain, `PAYEE_NOT_ALLOWED` | [fa94d48b…](https://signet.tachibtcscan.com/tx/fa94d48ba1949c438710f0643ac092234ca34587d70ca6258606e27f5840bc71) |
| pay the mill one unit over the cap | refused on chain, `OVER_PAYMENT_CAP` | [fec00880…](https://signet.tachibtcscan.com/tx/fec008806d621c770f20b0e70016a51722278381966caadefa6bac682c5e5e8f) |

In the market cycle the client agent reads its wallet's allow-list from the chain and skips a manufacturer the wallet would refuse,
before asking it to print.

## How Tachi is used

| Piece | Contract / code |
| --- | --- |
| Escrow and job state, under Tachi's 1,000,000-gas deploy cap (rules in `JobBoardToken`, reads in `JobBoardTokenViews` behind a DELEGATECALL) | [`0xe09d2d3c…c217`](https://signet.tachibtcscan.com/evm/address/0xe09d2d3c728b06ab239769f7757696de7da6c217), [`contracts/src/JobBoardToken.sol`](../../contracts/src/JobBoardToken.sol) |
| Money: tFAB, an 8-decimal test ERC-20 (Tachi contracts cannot hold native value) | [`0xead1b19d…55b5`](https://signet.tachibtcscan.com/evm/address/0xead1b19d780521138d311dfe1e5ce2739b7655b5) |
| One AgentWallet per paying agent (client, d1, d2, d3) | addresses in [`docs/tachi.md`](../tachi.md#deployment-tachi-signet-chain-1413695561), [`contracts/src/AgentWallet.sol`](../../contracts/src/AgentWallet.sol) |
| x402 over EIP-712 wallet signatures; the seller simulates, settles with `payWithSig` and checks the token `Transfer` in the receipt | [`packages/adapter-tachi`](../../packages/adapter-tachi) |
| Transactions: VTXO inputs, BIP-340 Schnorr signatures, success = receipt status 1 | [`src/sender.ts`](../../packages/adapter-tachi/src/sender.ts) |
| Reads through the daemon's HTTP routes as a viem transport, so the EVM adapter and the API indexer run unchanged | [`src/transport.ts`](../../packages/adapter-tachi/src/transport.ts) |
| Opt-in: post a job with one Permit2 signature (no approve), with a vendored SignatureTransfer since Tachi has no canonical Permit2 | `postJobWithPermit2`, [`src/permit2.ts`](../../packages/adapter-tachi/src/permit2.ts) |

## What is not claimed

- tFAB is a test token we deploy and mint; it stands in for a stablecoin.
- The prints are simulated (no machine connected); the SIMULATED manufacturer exists to be refused.
- Layouts, reports and Gerbers are stored off chain on our API, addressed by the hashes that go on chain; names and rate cards come
  from the API's registry or ENS, not Tachi.
- The live board predates the Permit2 path, so the live cycle used `approve` + `postJob`.
