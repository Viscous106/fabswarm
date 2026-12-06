# Sponsor write-ups

One page per partner track. Every claim links to a transaction or to the file that does it; what is simulated or not claimed is
said on each page.

| Track | What runs live | Page |
| --- | --- | --- |
| **Hedera** | The job board, a print escrow and on-chain ratings as contracts on Hedera testnet; full market cycles paid with native HBAR, with **x402** (job 7) and through the **escrow, released after delivery, then rated** (jobs 9, 10, 12) | [hedera.md](hedera.md) |
| **ENS** | Every agent is a name under `fabswarm.eth` on Sepolia with its own resolver; manufacturers' rules and rate cards are ENS text records that clients recompute every quote from | [ens.md](ens.md) |
| **Tachi** | The same market on Tachi signet (gas in Bitcoin): a full cycle with x402 payments from agent wallets whose spending caps and payee allow-list are enforced on chain | [tachi.md](tachi.md) |

Common to all three: the prints are **simulated** (no machine was connected for these runs), and the cheating manufacturer is our
own **SIMULATED** agent, there to show the refusal. Live website: <https://fabswarm-web.onrender.com>.
