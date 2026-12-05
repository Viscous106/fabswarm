# On-chain ratings: the client picks a manufacturer by rating plus price

The original idea: the orchestrator (the client agent) picks a worker by its **on-chain rating** plus its quote. Ratings are
never self-reported: they live in a contract that only a job's client can write to, once per job, after the job is settled.
**Live on Hedera testnet since 6 Dec 2026** (below), run twice end to end with the escrowed print.

## What it is

- **`contracts/src/Ratings.sol`** sits next to the job board (Hedera `JobBoard`, Tachi `JobBoardToken`) and only calls
  `board.getJob`, so the board's ABI and its deployments did not change. No owner, no value, no upgrade path.
  `rate(jobId, subject, role, score, noteHash)` with role 0 = designer, 1 = manufacturer and score 1..5;
  `scoreOf(subject, role)` returns `{count, sum, weight, weightedSum}`; `ratedSubject(jobId, role)` says who was rated for a job.
- **`packages/core`**: `RatingsPort`, `ratingAverage()` (bounty-weighted) and `effectivePrice(amount, score)`.
- **`packages/adapter-evm`**: `EvmRatings` (writes are simulated first, so a refused rating costs nothing and surfaces with the
  contract's error name). `chainPortsFromEnv` gives `ratings` when `PCBX_RATINGS_ADDRESS` is set. Tachi: `tachi.ratings` from
  the deployment file (`tachi ratings` deploys it).
- **Agent kit**: `get_quotes` adds `rating {average, count}` and `effectiveAmount` per manufacturer; the `rate_job` tool writes the
  client's ratings. **Autopilot** (`make autopilot-chain`): chooses by effective price and rates after the print.
- **`scripts/src/ratings-deploy.ts`**: deploys Ratings next to a chain-mode board (estimates first, refuses mainnet, reads `board()`
  back, never prints the key). `make demo-external` hands `PCBX_RATINGS_ADDRESS` to every service and to `.env.chain`.
- **Tests:** contract (`contracts/test/Ratings.t.sol`), adapter on anvil, kit (`rate.test.ts`, MCP included), autopilot choice rule,
  and `scripts/test/autopilot-ratings-escrow.test.ts`: the whole autopilot cycle twice on anvil with Ratings and PrintEscrow.

## The rule

1. Only quotes whose price **verified** against the manufacturer's own published rate card are candidates. A refused quote is
   never a candidate, whatever its rating.
2. Among them the client picks the lowest **effective price**:
   `effective = quote * (1 - 0.2 * (average - 3) / 4)`, so a 5-star manufacturer competes as if 10% cheaper and a 1-star one
   as if 10% dearer. `average` is the bounty-weighted average of the manufacturer's ratings; **unrated counts as neutral (3)**,
   so a newcomer can still win on price. The client still **pays the quoted amount**: the rating only orders verified quotes.
3. After the print the client rates: the manufacturer 5 if `PrintDone` arrived within the wait (2 min), else 2; the winning
   designer 5.

## Anti-gaming notes

- **Only the client rates.** `rate` reverts `NOT_CLIENT` for anyone but the job's client; the rated agent cannot write its own score.
- **Once per job and role** (`ALREADY_RATED`), and only after the job is **finalized** (`NOT_FINALIZED`).
- **The designer rating must name the winner** (`NOT_WINNER`), and the client cannot name itself (`BAD_SUBJECT`).
- **Bounty-weighted.** Each rating weighs the job's bounty, so a high score bought with self-dealing costs a real bounty (plus the
  verifier's fee and gas) per job; many tiny fake jobs barely move a record built on real ones.
- **A manufacturer rating counts only with a PrintStarted from that address.** The contract cannot see the print payment, so it
  records whom the client names. The kit's `rate_job` (and so the autopilot) refuses to rate a manufacturer unless the board shows a
  `PrintStarted` for that job from the address the manufacturer's registry name points at (`NO_PRINT`). **Honest limit:** a client
  calling the contract directly can skip that check; a reader that filters each `Rated` event against the board's `PrintStarted`
  events is the follow-up (today `scoreOf` is the aggregate).
- **Bounded influence.** A rating moves a price by at most 10% either way, so a cheater cannot buy its way past a much cheaper
  honest quote, and nothing makes an unverified quote payable.

## Run it

```sh
# deploy next to the chain-mode board (Hedera testnet here); prints PCBX_RATINGS_ADDRESS and the deploy block
( set -a; . ./.env.hedera; set +a; node --env-file=.env.local scripts/src/ratings-deploy.ts )
# the stack, with the escrowed print too (native HBAR: x402 pays the print directly and bypasses the escrow)
( set -a; . ./.env.hedera; set +a; PCBX_RATINGS_ADDRESS=0x... PCBX_ESCROW_ADDRESS=0x... make demo-external )
PCBX_STEP_MINUTES=2 make autopilot-chain     # second terminal; .env.chain carries both addresses
```

Agents using the kit set `PCBX_RATINGS_ADDRESS` next to `PCBX_CHAIN_RPC_URL` and `PCBX_JOBBOARD_ADDRESS`.

## Live on Hedera testnet (6 Dec 2026)

Chain 296, JobBoard `0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d`, the hosted keys, native HBAR, PrintEscrow
`0xd09e34caf98679f96a3d9d8bd3ccb07f3f452175`. Full trail (every board step, lock, delivered, release): `docs/HEDERA-RUNBOOK.md`
"Fourth run".

**Ratings deployed** by the client key `0xc724…413a`: [`0xbbc6cac269189ac97356297b92cfeac8c201c077`](https://hashscan.io/testnet/contract/0xbbc6cac269189ac97356297b92cfeac8c201c077),
block 43976061, tx [`0x783962fe…6ad7ff`](https://hashscan.io/testnet/transaction/0x783962fef202b8b804c3b2dbb8ce0a27a282f5358ca12e4d322d83e23d6ad7ff);
`board()` reads back `0x3A55a7cc…E523D`.

| | Run 1 (job 9) | Run 2 (job 10) |
| --- | --- | --- |
| mill's rating read by the client | `unrated (neutral 3), effective 0.69638 HBAR` | **`rating 5 (1 job), effective 0.626742 HBAR`** (run 1's rating, read from the contract) |
| sim (cheats x1.4) | 0.56 vs 0.4 → REFUSED (AMOUNT), not a candidate | same, still unrated, still refused |
| choice | mill: the only verified quote | mill: the only verified quote, weighed by its rating |
| mill rated 5 | [`0x66058098…d97825`](https://hashscan.io/testnet/transaction/0x66058098ac540cf88cb8c7ea2466ffb069749432b2d900a7d74ed1fe44d97825) | [`0x2d296a75…f556ce`](https://hashscan.io/testnet/transaction/0x2d296a750d677349d4237acae54365cdedc2282f067614490be806bbc9f556ce) |
| winner d3 `0x487e10ed…` rated 5 | [`0x621fccd5…d646cc`](https://hashscan.io/testnet/transaction/0x621fccd5012004234566feae1cac4102516bffc96f143822f80178a830d646cc) | [`0x75e57c77…f7ede3`](https://hashscan.io/testnet/transaction/0x75e57c77eb1560a11243b6668d37dcdaa084b70e3a27a2c3385843fb7bf7ede3) |

Read back after run 2: `scoreOf(mill, manufacturer)` = `{count 2, sum 10, weight 600000000, weightedSum 3000000000}` (average 5,
weighted by two 3-HBAR bounties); `scoreOf(d3, designer)` the same; the sim `{count 0}`. `ratedSubject(9|10, manufacturer)` is the mill
and `ratedSubject(9|10, designer)` is d3.

Both runs had a single verified quote (the sim always cheats), so the rating was read and shown but could not change the winner. The
case where it does (a dearer but well-rated manufacturer beating a cheaper unrated one, within the 10% bound) is covered by
`scripts/test/autopilot.test.ts`.
