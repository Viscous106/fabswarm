# Hedera testnet runbook: the first live run

How to run the whole market (`make demo-external`) against the JobBoard contract on **Hedera testnet**, step by step, and
how to read what goes wrong first.

> **First live run: 2 Dec 2026** (section "First live run" at the end). Before that this page was **never run against a live network**. Everything on this page about Hedera, the Hashio relay, the faucet, rate limits and
> the mirror node is **unverified**: written from the docs and from what the local anvil does. What *has* been run is the
> mode itself, against a local anvil standing in for a remote chain (contract deployed with `contracts/script/deploy.sh`,
> actors funded with `cast`, then `make autopilot-chain` to a finished cycle). Steps marked **[UNTESTED LIVE]** are where
> the first real surprise is most likely. Treat the first run as a test of this page too, and fix the page afterwards.

## What the mode does (and does not)

`PCBX_CHAIN_EXTERNAL=1 make demo-chain` (the same thing: `make demo-external`) is `make demo-chain` for a chain that already
exists. It:

- starts **no anvil**, builds and **deploys nothing**, **funds nobody**;
- validates the configuration before it touches Docker or anything else, then **reads** the chain: its id, that the units fit
  it, that `PCBX_JOBBOARD_ADDRESS` has contract code, that the contract's `verifier()` is the verifier actor's address, and
  every actor's balance. It prints a table (addresses and amounts, never keys). An empty actor, no code, or a different
  verifier stops the run with exit 1 and says what to fix;
- **refuses Hedera mainnet** (chain 295, real HBAR) unless `PCBX_ALLOW_MAINNET=1` is set in the shell: the check stops with
  exit 1 and says so, and every service and the autopilot refuse it the same way;
- then starts the API in chain mode (a persistent database per chain and contract, see step 5), seeds the registry (no
  faucet) **before** it waits for the indexer, and starts the verifier, the manufacturers, the designers and the website exactly
  as `make demo-chain` does. Each process still gets only its own key, and every one of them gets `PCBX_CHAIN_START_BLOCK`
  (an agent without it would read the board from block 0).

You run the check alone, any time, without starting anything: `node scripts/src/external-check.ts` (the same variables).

## 1. Accounts (ECDSA, not ED25519) [UNTESTED LIVE]

Hedera accounts come in two key types. **Only ECDSA (secp256k1) accounts work here: an ED25519 account cannot sign an EVM
transaction, so it cannot deploy.**

1. Go to <https://portal.hedera.com>, create a **testnet** account and choose **ECDSA** as the key type. Note its hex
   private key (the "HEX encoded private key", not the DER string) and its EVM address. This is the **deployer**, and also a
   convenient funder. Its key is *not* one of the market's keys and does not go in `.env.local`.
2. The portal's faucet gives testnet HBAR to that account (a daily limit applies; the amount is whatever the portal says).
3. The market's seven actors are the keys in `.env.local` (`pnpm keys` makes it; **use new keys for a live network**, do not
   reuse a key that has ever been in a log). They are plain ECDSA keys, so each already has an EVM address. On Hedera, the first
   native transfer to an EVM address that has no account **creates a hollow account** there (it becomes a full account when it
   first signs). So you do not need seven portal accounts: you fund the seven addresses from the deployer (step 3).

Print the seven addresses (no keys):

```sh
PCBX_ENV_FILE=.env.local node -e 'import("./scripts/src/keys.ts").then(async k=>{const fs=await import("node:fs");for(const a of k.parseActors(k.parseEnv(fs.readFileSync(process.env.PCBX_ENV_FILE,"utf8")),"fabswarm.eth"))console.log(a.id.padEnd(9),a.address)})'
```

## 2. Deploy the contract [UNTESTED LIVE]

From `contracts/README.md` ("Hedera testnet"). The verifier's address is the **verifier actor's**; the contract refuses
scores from anybody else, and the check refuses to start if they differ.

```sh
cd contracts
FOUNDRY_SOLC=$(command -v solc) forge build
read -rs DEPLOYER_PRIVATE_KEY && export DEPLOYER_PRIVATE_KEY    # paste the deployer's key; keeps it out of shell history
RPC_URL=https://testnet.hashio.io/api VERIFIER_ADDRESS=0x<the verifier actor's address> bash script/deploy.sh --slow
unset DEPLOYER_PRIVATE_KEY
cd ..
```

It prints `JOBBOARD_ADDRESS=0x...`. Write it down. If forge refuses or hangs, the flags `contracts/README.md` lists as untested
are the first things to try: `--legacy`, `--with-gas-price <weibars>`, `--skip-simulation`.

Find the **deployment block**: the block the contract was created in (the indexer and every agent start reading there; from
genesis they would crawl the whole chain, so the check refuses to start without it, and refuses `0`). Any of:

- the HashScan page of the contract (<https://hashscan.io/testnet/contract/0x...>): the creating transaction, then its block;
- forge's record: `contracts/broadcast/Deploy.s.sol/296/run-latest.json` (`transactions[0].hash`), then
  `cast receipt <hash> --rpc-url https://testnet.hashio.io/api blockNumber`.

Use the deployment block **exactly**. Not a later one (events before the start block are never read, so the job board would
miss its first events), and **not an earlier one either**: the indexer reads every block from the start block to the head (one
`eth_getBlockByNumber` per block, about 43,000 blocks a day on Hedera), so a start block "to be safe" a day early is a day of
extra catch-up against a rate-limited relay.

## 3. Fund the actors [UNTESTED LIVE]

Run the check now (`node scripts/src/external-check.ts`, with the variables of step 4 loaded as shown there): it prints every actor's balance,
who is empty, the address to fund and the recommended amount, and it exits 1 until the contract and every balance are right.
Recommended amounts (the same as `make demo-chain` hands out): client 100 HBAR (bounties and prints), each designer 2 HBAR,
verifier, mill and sim 1 HBAR each (gas; sim never earns anything). Below that an actor is shown as "low" and the run goes on.
**Below the minimum it is "SHORT" (or "EMPTY" at zero) and the run stops**, because the cycle would fail partway: client
5 HBAR (it pays the bounty and the print), verifier 0.5, each designer 0.3 (the verifier's fee and gas), mill 0.2, sim 0.1. These
minimums are estimates from the local runs, not measured on Hedera; set `PCBX_MIN_BALANCE=<tinybars>` to replace all of them
with one number, exactly that many port units for every actor (tinybars on `hedera`/`scaled` units, wei on `native`; on `native`
it also replaces the built-in gas allowance). `0` means "any non-empty balance" on every unit type; an empty actor always fails.

From the deployer, with `cast`. **The JSON-RPC relay speaks weibars: `--value 1ether` is 1 HBAR** (10^18 weibars; the
contract sees tinybars).

```sh
cast wallet import deployer --interactive      # once: paste the deployer's key at the hidden prompt, choose a password
cast send --rpc-url https://testnet.hashio.io/api --account deployer --value 100ether 0x<client address>
# ... the same for the others; add --legacy if the relay rejects the fee fields
```

Why not `--private-key "$DEPLOYER_PRIVATE_KEY"`: a command-line argument is visible to every user on the machine in `ps`
(and lands in shell history if typed). `cast wallet import` keeps the key in an encrypted keystore (`~/.foundry/keystores`) and
`--account deployer` asks for its password, so the key is never in an argument. (`contracts/script/deploy.sh` reads its key from
the environment inside forge for the same reason.) When the run is over, delete the keystore file if the account holds
anything you care about.

(Or send HBAR to each address from the portal or a wallet; any way that lands the HBAR on the address works.)

## 4. Configure

Put these in the **shell environment**, or in a **separate file loaded on purpose**, for example `.env.hedera` (git-ignored by
`.env*`). **Never in `.env.local`**: that file holds the keys only, and the scripts refuse to run when it carries a chain
setting (`PCBX_CHAIN_*`, `PCBX_JOBBOARD_ADDRESS`). The reason: `make autopilot` merges `.env.local`, so a Hedera setting there
would make a later "local" autopilot post a job on Hedera and pay the bounty from the client key with real HBAR, and the local
seed would stop using the faucet.

Load the file for one command only, in a subshell, so nothing stays exported in your terminal:

```sh
( set -a; . ./.env.hedera; set +a; node scripts/src/external-check.ts )
( set -a; . ./.env.hedera; set +a; make demo-external )
```
(the file is plain `NAME=value` lines; quote a value that holds `&`, `$` or spaces.) The variables:

| Variable | Value |
| --- | --- |
| `PCBX_CHAIN_RPC_URL` | `https://testnet.hashio.io/api` |
| `PCBX_JOBBOARD_ADDRESS` | the `JOBBOARD_ADDRESS` from step 2 |
| `PCBX_CHAIN_UNITS` | `hedera` (required). `scaled` is demo-only and refused on every chain but anvil; `native` is refused on Hedera ids, and `hedera` on any chain that is not 295-298 |
| `PCBX_CHAIN_START_BLOCK` | the deployment block from step 2, **exactly** (required on every chain except 31337). `make demo-external` hands it to the API and to every agent and writes it to `.env.chain` |
| `PCBX_CHAIN_ID` | `296` (optional; if set it must match what the node says) |
| `PCBX_MIN_BALANCE` | optional: the minimum every actor must hold, in port units (tinybars on Hedera), replacing the per-actor defaults (step 3); `0` = any non-empty balance |
| `PCBX_ALLOW_MAINNET` | `1` only if you really mean Hedera mainnet (chain 295, real HBAR). Without it the check, every service and the autopilot refuse chain 295. Read from the shell only |
| `DEMO_DB` | optional: the API database. Default in this mode: `data/api-chain-<chainId>-<contract>.sqlite`, **kept between runs** (see step 5). The API refuses a database that was indexed for another contract |
| `PCBX_VERIFIER_STATE_FILE` | optional: the verifier's state file (fee references it has consumed, run counts per job and designer). Default in this mode: next to the database, `<database minus .sqlite>.verifier-state.json`. Without a state file a verifier restart forgets both |
| `PCBX_WAIT_STALL_SECONDS` | optional, default 300: how long the start waits for the indexer with **no progress** before giving up (it never gives up while the indexed block moves) |
| `PCBX_EXPLORER_TX_URL` | optional: `https://hashscan.io/testnet/transaction/{tx}` makes every transaction on the site a HashScan link |
| `PCBX_CHAIN_POLL_MS` / `PCBX_CHAIN_MAX_LAG` / `PCBX_CHAIN_CONFIRMATIONS` | optional, API only. See "first failures" |

The chain id 296 is Hedera testnet; the Hashio URL above is the public relay. A hosted relay with an API key in the path
works the same (the key is never printed by these scripts; it sits in the shell's environment and in `.env.chain`, mode 600,
which `make demo-external` writes quoted for the shell and removes on exit only if that run wrote it).

## 5. Run it

```sh
( set -a; . ./.env.hedera; set +a; make demo-external )   # terminal 1: check, then the API (indexing from the start block), seed, the agents, the website
make autopilot-chain                                      # terminal 2: the scripted client, signing on Hedera, until Done
```

(Terminal 1 loads the settings the same way as step 4, in a subshell; terminal 2 needs nothing from you: it reads `.env.chain`.)

The first thing to expect is the **catch-up**. The API's database is `data/api-chain-<chainId>-<contract>.sqlite`: it survives
Ctrl-C and reruns, so the indexer resumes where it stopped and a restart through judging does not start from the start block
again (delete the file to re-index from scratch; `make clean` removes `data/`). The first run reads every block since the
deployment: a contract that is a day old is about 43,000 blocks, and the public relay's rate limit decides how long that takes,
possibly many minutes. The start does not time out meanwhile: once the API answers it seeds the registry (the indexer labels
payments by the registered payees as it reads them, so the registry comes first), then waits for `/health` to turn `200`,
printing `indexing: <indexedBlock>/<head> (<n> blocks behind)` every 10 seconds. It gives up only after `PCBX_WAIT_STALL_SECONDS`
(300) without progress; Ctrl-C stops it at any time. If the numbers move but too slowly, see "first failures".

`make demo-external` writes `.env.chain` (RPC URL, contract, units, start block, API URL: no keys) for `make autopilot-chain`, and removes it
on Ctrl-C. Open <http://localhost:3000/control> to drive it by clicking instead. Expect it to be slower than anvil: a block
on Hedera is about 2 seconds and each step is a transaction that has to reach consensus, so the cycle takes minutes longer
than the local one. The autopilot's deadlines are the same, so a very slow network can make a deadline slip: see below.

If the check stops the run, it printed a table like this (addresses and amounts, no keys):

```
actor    address                                     balance             minimum             recommended         status
client   0x...                                       0.0 HBAR            5.0 HBAR            100.0 HBAR          EMPTY: fund this address
```

and the list of reasons below it. Fix them and run again; nothing was started.

## 6. First failures, and what they mean [all UNTESTED LIVE]

| What you see | Likely cause |
| --- | --- |
| `PCBX_CHAIN_UNITS ... not allowed on chain 296` or `UNITS_MISMATCH` | `PCBX_CHAIN_UNITS` is not `hedera`. |
| `... is not an exact multiple of 10000000000`, or amounts 10^10 too big or too small anywhere | the units do not match the chain's: on Hedera the relay's `value` is weibars and the contract's `msg.value` is tinybars (`hedera` units convert; nothing else does). Never "fix" it by changing amounts. |
| `chain 295 is Hedera mainnet: real HBAR would move` | the RPC URL points at mainnet. Testnet is 296. Only set `PCBX_ALLOW_MAINNET=1` if you mean to move real HBAR. |
| `no contract code at 0x...` | wrong address, wrong network (testnet vs previewnet vs mainnet), or the deploy has not reached the relay yet (wait a few seconds and run again). |
| `the contract's verifier() is 0x... but the verifier actor ... is 0x...` | the contract was deployed for another verifier address, or `.env.local` was regenerated after the deploy (`pnpm keys --force`). Redeploy with the right `VERIFIER_ADDRESS`, or restore the keys file. |
| `the node did not answer eth_chainId` | the URL, the network, or the relay's rate limit. Try the same call by hand: `cast chain-id --rpc-url $PCBX_CHAIN_RPC_URL`. |
| `could not read the contract's code (eth_getCode): the node's rate limit (HTTP 429)` (or "timed out") | the relay, not your address: the check keeps "the node failed" apart from "nothing at that address". Wait a minute and run again. |
| `... SHORT: below the minimum` | an actor holds some HBAR but less than the cycle needs (step 3 lists the minimums); fund the address shown, or lower `PCBX_MIN_BALANCE` if you know better. |
| `could not read every actor's balance (rate limit?)` | HTTP 429 from the relay (the public Hashio endpoint is rate limited; the numbers are not known to us). Wait a minute and run again; use a keyed relay if it keeps happening. |
| the API is up but `/health` stays `503` with `lagging` | the indexer is behind the head or failing (it polls every `PCBX_CHAIN_POLL_MS`, default 1 s, and reads blocks with their transactions: many calls). If the cause is rate limiting, raise `PCBX_CHAIN_POLL_MS` (try 3000) and lower nothing else; if it is only slow, raise `PCBX_CHAIN_MAX_LAG` (default 100 blocks). `make demo-external` keeps waiting for the first `200` while `indexedBlock` moves (it prints `indexed/head`) and gives up after `PCBX_WAIT_STALL_SECONDS` (300) with no progress. A start block earlier than the deployment block only makes it longer (step 2). |
| an event (a commit, a score) is on HashScan but not yet on the site | the relay's log index trails the head (it is fed by the mirror node, which lags by seconds). Set `PCBX_CHAIN_CONFIRMATIONS=1` or `2`: a block is read once that many newer blocks exist. Note that the API's indexer uses the JSON-RPC relay (`eth_getLogs`); the adapter's `MirrorNodeEventSource` exists but is not wired into the services. |
| `nonce too low` / `replacement transaction underpriced` / `already known` in an agent's log | two things signed with one key at the same time. Inside one process the adapter sends one transaction at a time per key; two **processes** sharing a key are not covered. Check you did not start a second copy of an agent (for example a second `make demo-external`, or the kit server and the autopilot with the same key). A stale nonce from the relay right after a transaction is the other candidate: the retry usually clears it. |
| `INSUFFICIENT_PAYER_BALANCE` / `insufficient funds` | an actor ran out of HBAR for gas (the verifier and the manufacturers hold gas money only). Fund the address the table shows and rerun the check. |
| a deadline passed (`COMMIT_CLOSED`, `REVEAL_WINDOW`, `TOO_EARLY`) | transactions took longer than the job's windows. The windows are in the job's parameters (see `scripts/src/autopilot.ts`); give them more room before blaming the contract. |
| `gave up waiting for the API's /health: no progress for 300 s` | the indexer stood still (its node does not answer, or every poll fails): read `$LOG_DIR/api.log` (the path is printed first) and see the `/health` row above. A slow node that still moves never triggers this. |
| `nothing answered at .../health` at start | the API process died or never bound its port: read `$LOG_DIR/api.log`. |
| the website shows tinybar amounts as plain numbers or the wrong asset | the units: `PCBX_CHAIN_UNITS=hedera` reports the asset as HBAR, and amounts are tinybars (100000000 = 1 HBAR). |

## 7. Rollback to the local demo

The external mode changes nothing about the local one as long as the Hedera settings stay out of `.env.local` (the scripts
refuse a keys file that has them, so a mistake is loud, not silent). Ctrl-C stops everything and removes the `.env.chain` this run
wrote. To go back, start a command without the settings:

```sh
env -u PCBX_CHAIN_EXTERNAL -u PCBX_CHAIN_RPC_URL -u PCBX_JOBBOARD_ADDRESS -u PCBX_CHAIN_UNITS -u PCBX_CHAIN_START_BLOCK -u PCBX_CHAIN_ID make demo-chain
make demo                   # or the phase-1 ledger: no chain at all (from a terminal where nothing was exported)
```

If you did export them in your terminal (`set -a` without a subshell), `unset` them first, or open a new terminal: the
seed and the autopilot read the shell too, and would act on the chain. If a script says the keys file has a chain setting, delete
that line from `.env.local` and put it in `.env.hedera`.

The API keeps one database per contract and refuses one indexed for another contract. In external mode the default database
is named after the chain and the contract, so switching contracts just picks another file; with your own `DEMO_DB`, use a fresh one
when you switch. Local `make demo` and `make demo-chain` use a new temporary database every run.

## Checklist for the day

1. `pnpm keys` (new keys), print the addresses (step 1), create the ECDSA deployer account, faucet.
2. Deploy with the verifier's address; note the address and the deployment block, exactly (step 2).
3. Fund the seven addresses (step 3); the check (step 4's subshell form) until it exits 0.
4. `( set -a; . ./.env.hedera; set +a; make demo-external )`, then `make autopilot-chain` (it reads `.env.chain`).
5. Write what actually happened (every failure and its fix) into this page: the rows above are guesses until then.

## First live run (2 Dec 2026)

Contract `0x0a609f2B9C68197bcd326141eBF9Fd9dCD7f9038` on Hedera testnet (chain 296), deployment block 43839889, deployed with
`contracts/script/deploy.sh --slow` and nothing else. The market's seven actors were funded from one portal account with `cast`.

**Verified live (observed, not assumed):**
- the deploy (about 6.4 HBAR was the forge estimate; no extra flags needed) and the deployment block read from forge's receipt;
- `node scripts/src/external-check.ts`: chain 296, contract code present, `verifier()` equals the verifier actor, all balances `ok`;
- `make demo-external`: the API indexed from the start block and caught up within about a minute (a few hundred blocks), `/health`
  reported `mode chain, chainId 296, units hedera, lagging null`; one `poll failed (RPC_ERROR, HttpRequestError)` from the relay was retried
  by the indexer on its own;
- `make autopilot-chain` posted job 1 (3 HBAR bounty), three designers committed and revealed, the verifier scored (201, 522, 201 mm2),
  the client finalized and the 3 HBAR bounty was paid to the winner on chain. Amounts matched exactly (bounty 300000000 tinybars = 3 HBAR,
  verification fees 0.1 HBAR each), so the `hedera` units setting is right;
- `finalize` said `TOO_EARLY` twice (the host clock was ahead of consensus time) and the autopilot's retry handled it (3rd try);
- the website showed the whole timeline with five HashScan transaction links (links not opened; see `rough/playwright/live-hedera/`, local only).

**Did not happen on the first run (see "Second run" below):** the mill's payment and the print. The honest mill answered `CANNOT_MAKE` (its card requires a board of at least
10 x 10 mm; the winner was 8.26 x 24.38 mm), the simulated manufacturer's quote (0.56 HBAR against 0.4 recomputed) was refused, so the
autopilot ended with "nothing was paid". That is a rate-card decision, not a Hedera problem.

**Practical notes from the day:** a shell variable holding the deployer key is lost in a new terminal tab; set it and use it in one
command (`bash -c 'read -rsp ... K; DEPLOYER_PRIVATE_KEY="$K" ... bash contracts/script/deploy.sh --slow'`). Keep `.env.hedera` to
single-line writes (`printf`), a pasted heredoc once carried terminal escape codes into the file. If `cat` is aliased to `bat`, use
`command cat`. `cast wallet import deployer --interactive --unsafe-password <pw>` avoids retyping a hidden password (testnet only);
`cast send ... --account deployer --password <pw>`.

**Still unverified live:** the print payment to a manufacturer, `eth_getLogs` range limits for the agents' event reader (1,000 blocks per
request; the run was short), Hashio's rate limits over a long run, the mirror node, Sourcify verification, x402.

## Second run (2 Dec 2026, 22:20 IST): the whole cycle, including the mill's payment

After the mill's card was changed to accept boards down to 5 x 5 mm (it had refused the 8.26 x 24.38 mm boards that win), the same
stack was restarted on the kept database (the registry already held the new card) and `make autopilot-chain` posted job 2:

- 3 designers committed, revealed and were scored (201, 201 and 522 mm2); `finalize` said `TOO_EARLY` twice, then succeeded;
- `mill.pcbx.eth` quoted 0.69638 HBAR and the client's recomputation from the mill's published card matched exactly (`OK`);
- `sim.pcbx.eth` quoted 0.56 HBAR against 0.4 recomputed and was refused (`AMOUNT`) before any payment;
- the client paid 0.69638 HBAR to the mill in transaction `0xe243951908f29f40d2484405014ff0dcbafce5bb183a64a1d205b82ebd39851d`
  (HashScan: `https://hashscan.io/testnet/transaction/0xe243951908f29f40d2484405014ff0dcbafce5bb183a64a1d205b82ebd39851d`);
- the autopilot ended with `print done`. **The print is simulated**: no real machine is connected (the Marlin driver for the Ender is
  tested only on fakes), so this proves the market and the money, not the milling.

Same evening, the `pcbx` to `fabswarm` rename landed (package names `@fabswarm/*`, default root `fabswarm.eth`) while the stack
was running: the website's dev server failed to resolve `@fabswarm/adapter-ens` until `pnpm install` relinked the workspace. After a
rename or any `package.json` change: stop the stack, `pnpm install`, start again. Do not run `pnpm install` under a running stack.

## Third run (6 Dec 2026): x402 on Hedera

Same JobBoard `0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d` (chain 296, start block 43872549), the hosted keys, run from Yash's
machine (Docker, the `fabswarm-pipeline:dev` image). The verification fees and the print are **x402**: each payer signs a Hedera
transfer, the seller settles it through the public facilitator `https://x402.org/facilitator` (fee payer `0.0.9185802`), nothing
is mocked. The bounty and the award stay contract calls. All times below are UTC (5 Dec 19:56 UTC = 6 Dec 01:26 IST).

```sh
node --env-file=.env.local scripts/src/hedera-complete.ts --check        # every actor a complete ECDSA account
LIVE_PAYEE_EVM=<the verifier actor> node --env-file=.env.local packages/adapter-x402/scripts/live-smoke.ts
( set -a; . ./.env.hedera; set +a; PCBX_PAYMENTS=x402 PCBX_X402_FEE_PAYERS=0.0.9185802 \
  PCBX_EXPLORER_TX_URL='https://hashscan.io/testnet/transaction/{tx}' make demo-external )
make autopilot-chain                                                      # second terminal, once the agents are warm (see failure 4)
```

### Step 1: one x402 payment, alone (`live-smoke.ts`): PASS

d1 (`0.0.11711129`) paid the verifier actor (`0.0.11711134`) 100000 tinybars. The 402, the signature, settlement through the
facilitator in 2.1 s, a replay of the same payload answered from the claim store (the handler ran once, nothing charged twice),
and the mirror node showing `SUCCESS` with exactly +100000 / -100000. Transaction `0.0.9185802@1796499159.875350948`:
<https://hashscan.io/testnet/transaction/1796499167.733195768>. (The script's default payee is an old hosted-demo address; set
`LIVE_PAYEE_EVM` to an actor of your own key set.)

### Step 2: the whole market with x402 (job 7): PASS

| Step | Transaction |
| --- | --- |
| job 7 posted, 3 HBAR bounty into the contract | [`0xa291294b…381824`](https://hashscan.io/testnet/transaction/0xa291294b6341cb6efe621dea3b39898695bc27e08266a7f0ae6db48e97381824) |
| commit d3 / d2 / d1 | [`0xed288900…234270`](https://hashscan.io/testnet/transaction/0xed28890029cbd3a17f0b02dd2eb18039268a025671b2859f5913b71dd4234270), [`0x22e73c0f…6143ba`](https://hashscan.io/testnet/transaction/0x22e73c0fdfc5ae163081988c58c92f75947f5a2cfaa0d2a4c30f711c516143ba), [`0xb1db813a…4da6c1`](https://hashscan.io/testnet/transaction/0xb1db813a9f39db740fab11385cb7c9cee169fa7861530d4b254bf77a087fa6c1) |
| reveal d1 / d3 / d2 | [`0xbe87ea41…94ff7a3`](https://hashscan.io/testnet/transaction/0xbe87ea41171dc31afe9f7ebf73dc7472c3667161159b01814f295b40d94ff7a3), [`0x3282f59f…7dcc50`](https://hashscan.io/testnet/transaction/0x3282f59f6a3ac0dbd45195dc6a000be5b26d70c7972ac92fa76e89eefb7dcc50), [`0x5e4cdebd…2bfcd8`](https://hashscan.io/testnet/transaction/0x5e4cdebd294bc3611371ff240f7a7d6f389ff81e31882810cc063cd01a2bfcd8) |
| **x402 verification fee** d2 / d3 / d1 → verifier, 0.1 HBAR each | [`0.0.9185802@1796501202.632673436`](https://hashscan.io/testnet/transaction/1796501219.773590436), [`0.0.9185802@1796501203.209447140`](https://hashscan.io/testnet/transaction/1796501227.149177650), [`0.0.9185802@1796501205.932669459`](https://hashscan.io/testnet/transaction/1796501231.928641220) |
| score d2 (pass, 201 mm2) / d3 (pass, 201) / d1 (pass, 522) | [`0xa4cbe01a…5e784b`](https://hashscan.io/testnet/transaction/0xa4cbe01af2f924d86f1e5d3670d46b94a6dbac77a96763931a7e208c6d5e784b), [`0xcf2ae837…e41649`](https://hashscan.io/testnet/transaction/0xcf2ae837cbf82715fc23940a97eb714849b2c89b8bc2de6d62fdc2d814e41649), [`0xc7c73958…ad997`](https://hashscan.io/testnet/transaction/0xc7c73958f0f6144e33480db9301c96c5d52831bba3e82419cc540a20956ad997) |
| finalize: winner d3 `0x487e10ed…`, 3 HBAR award (after one `TOO_EARLY` retry) | [`0xf0159bba…c00aa3c`](https://hashscan.io/testnet/transaction/0xf0159bba6ac20a079a877c4b14f82b0ee052c8d3b20fe9b3e28aa8248c00aa3c) |
| quotes: mill 0.69638 HBAR, recomputed 0.69638 → OK; sim 0.56 against 0.4 → **REFUSED (AMOUNT)**, nothing paid | signed quote logs (API events 64, 65) |
| **x402 print payment** client `0.0.11711127` → mill `0.0.11711136`, 0.69638 HBAR, settled before the print | [`0.0.9185802@1796501317.877334868`](https://hashscan.io/testnet/transaction/1796501326.933494104) |
| PrintStarted (carries the x402 payment id) | [`0xb96770ad…e9f8bd6`](https://hashscan.io/testnet/transaction/0xb96770ad68df0c8321d32bf28268be0ca0c50dc7c728b14ba33b7b104e9f8bd6) |
| PrintDone (**simulated print**: no machine connected) | [`0xf9e1aea4…fb9b7`](https://hashscan.io/testnet/transaction/0xf9e1aea439fdd8e7288af17a798f69bcf80599f90998d970f8f5d7c9fc0fb9b7) |

Each x402 transaction id above was read back from the mirror node: result `SUCCESS`, the payer debited and the payee credited exactly
the quoted amount. From post to print done: 3 min 37 s.

### What failed first, and the fixes (each with a test, in the order met)

1. **The API indexer got the IP banned by the public relay.** The kept database was ~68,000 blocks behind (the contract is three
   days old). The indexer read every block with its transactions (to find native memo payments), 8 at a time, with no pause between
   polls: Hashio's Cloudflare answered `429` with `error code: 1015` (`retry-after: 48`) to every method, `/health` hung behind the
   retries and the catch-up stopped. With x402 no payment is a memo transfer, so under `PCBX_PAYMENTS=x402` the indexer now reads only
   the blocks that hold a board log (for their timestamps) and polls 1,000 blocks per `eth_getLogs` (the relay's cap) instead of 200.
   Catch-up went from ~20 blocks/s (then a stall) to ~1,000 blocks/s, with no 429.
2. **Every board read re-read the chain from the deployment block.** `JsonRpcEventSource.logs` (behind every `getJob` and
   `listJobs` of every agent) fetched all logs since the start block on every call: 105 `eth_getLogs`, 35 s, for this contract. On
   2-3 Dec the contract was hours old, so nobody noticed. The mill and the sim read the whole board before they listen (resume) and
   missed `demo.sh`'s fixed 20 s health wait. Now the source caches the blocks it has read (Hedera blocks are final) and re-reads only
   the last 20 below the head (the relay's log index trails it): a warm read is 3 requests in 1.2 s. The first read of each process
   is still a full one, so `demo.sh` waits for the verifier and the manufacturers while their process lives (up to ~10 minutes),
   not 20 s.
3. **Job 5: the designers refused the verifier's 402 with `PAY_TO`** (`payTo 0x75d5… is not the expected payee 0x75d5…`). x402 pays
   Hedera account ids; the buyer refuses any `payTo` that is not `0.0.x`. `eth.fabswarm.hedera-account` held the EVM addresses,
   because `pnpm seed` (run by every `make demo-external`) wrote them and overwrote any hand-set account id. Nobody could pay for
   verification, `finalize` reverted `NO_PASS`. Under `PCBX_PAYMENTS=x402` the seed now publishes each payee's `0.0.x` from the
   mirror node (verifier `0.0.11711134`, mill `0.0.11711136`, sim `0.0.11711137`). Job 5: posted
   [`0x955e746e…0d46fd`](https://hashscan.io/testnet/transaction/0x955e746e3194cf9133e5c9f41c48a0360f5d804435989f616e805c18de0d46fd),
   3 commits, 3 reveals, no score.
4. **Job 6: posted into a cold stack.** Started right after "stack is up", while all six agents did their first full board read at
   once; the designers' first poll came at 20:03:22, after the commit deadline (20:03:07). Nothing was wrong in the code; with warm
   agents the designers committed 15-25 s after the post. **Wait a minute or two after "stack is up" before `make autopilot-chain`**
   (or until each designer has logged a poll). Job 6: posted
   [`0x6f59c582…ef2b8b`](https://hashscan.io/testnet/transaction/0x6f59c5827246dc9615420347d03b573ff5e20c426b3e9882cf387d723cef2b8b),
   no commits.

**Open after this run:** the 3 HBAR bounties of jobs 5 and 6 were still held by the contract (state `Scoring`, no pass). **Refunded
on 6 Dec** (fourth run below): job 5 [`0x630d1e36…adabc8`](https://hashscan.io/testnet/transaction/0x630d1e362d06f797340f198ee8ccd0e032ea39459d6a767d3963a279bcadabc8),
job 6 [`0xd81077c5…365747`](https://hashscan.io/testnet/transaction/0xd81077c53718080028503ddf83c7095b8cc0bcd8db00ca800438266b5a365747). Also on
this contract, from another run on 5 Dec 18:19 UTC: job 4 (posted, no commits, refunded) and the refund of job 1.

### x402 had already settled once, unrecorded (3 Dec)

The claim stores kept in the main checkout's `data/` show an earlier x402 cycle on this contract (3 Dec, about 15:10 IST), with the
payee records set to account ids by hand at the time: job 2's and job 3's verification fees (0.1 HBAR each to `0.0.11711134`) and
job 3's print, client → mill 0.69638 HBAR, `0.0.9185802@1796290903.836272447`, `SUCCESS` on the mirror node:
<https://hashscan.io/testnet/transaction/1796290912.730747852>. It was never written down, and a later seed reverted the records, which
is failure 3 above.

## Fourth run (6 Dec 2026): escrowed print and on-chain ratings, twice

Same JobBoard `0x3a55a7cc9afaacd9f77e756805a426fdfe5e523d` (chain 296), the hosted keys, run from Yash's machine (Docker, the
`fabswarm-pipeline:dev` image), **native HBAR, no x402** (x402 pays the print directly and would bypass the escrow). Two contracts next
to the board, each only reading `board.getJob`; both read back `board() = 0x3A55a7cc…E523D`:

- **PrintEscrow** `0xd09e34caf98679f96a3d9d8bd3ccb07f3f452175` (deployed by Shreyansh's agent): the print is locked, the manufacturer
  marks it delivered with PrintDone, the client releases.
- **Ratings** [`0xbbc6cac269189ac97356297b92cfeac8c201c077`](https://hashscan.io/testnet/contract/0xbbc6cac269189ac97356297b92cfeac8c201c077),
  block 43976061, deployed by the client key with `scripts/src/ratings-deploy.ts`: tx [`0x783962fe…6ad7ff`](https://hashscan.io/testnet/transaction/0x783962fef202b8b804c3b2dbb8ce0a27a282f5358ca12e4d322d83e23d6ad7ff). See `docs/ratings.md`.

```sh
( set -a; . ./.env.hedera; set +a; node --env-file=.env.local scripts/src/ratings-deploy.ts )
( set -a; . ./.env.hedera; set +a; unset PCBX_PAYMENTS; PCBX_ESCROW_ADDRESS=0xd09e34caf98679f96a3d9d8bd3ccb07f3f452175 \
  PCBX_RATINGS_ADDRESS=0xbbc6cac269189ac97356297b92cfeac8c201c077 PCBX_EXPLORER_TX_URL='https://hashscan.io/testnet/transaction/{tx}' \
  make demo-external )
PCBX_STEP_MINUTES=2 make autopilot-chain      # twice, second terminal; .env.chain carries both addresses
```

`demo.sh` hands both addresses to every service (`/proc/<pid>/environ` of the API, mill and sim checked) and to `.env.chain`.

| Step | Run 1: job 9 | Run 2: job 10 |
| --- | --- | --- |
| posted, 3 HBAR bounty into the board | [`0x4bda1ad8…b43d7f`](https://hashscan.io/testnet/transaction/0x4bda1ad83f6fa1246c6e61351240d2f756bc9fe6610697a272166fb4b3b43d7f) | [`0xcc8f0076…eb513b`](https://hashscan.io/testnet/transaction/0xcc8f007620e60c948d55fd3a0fbe79c16132a6ac279a09a21fa7ae327feb513b) |
| commits (3) | [`0x07443dd0…fd22ad`](https://hashscan.io/testnet/transaction/0x07443dd0c1f944afbb0203711c794102de85d358adfb5183ae49775297fd22ad), [`0x11cc033f…080a8e`](https://hashscan.io/testnet/transaction/0x11cc033f04bd57f8f684970a7442c5645e126c8cdaad3f411884807e1e080a8e), [`0x09ff1e6d…cf730a`](https://hashscan.io/testnet/transaction/0x09ff1e6d5a94f6d06d524ffcec246ee25bfaffaa636f055f88467ec737cf730a) | [`0x968d0fa1…3f7b08`](https://hashscan.io/testnet/transaction/0x968d0fa1e642e2ec8ad07aa68ae7e1566d441fb70c9c9fdb278578ef493f7b08), [`0x906f56a5…6138ed`](https://hashscan.io/testnet/transaction/0x906f56a5e9938bf79486135d85550e2d75413bb6a510b32ad1d8e483536138ed), [`0xd471ba19…a224e6`](https://hashscan.io/testnet/transaction/0xd471ba19dab41d60f2b26a3d13b8c09593a6bb5cdf915499e1b0b4fd3ba224e6) |
| reveals (3) | [`0x4914c2a1…49680a`](https://hashscan.io/testnet/transaction/0x4914c2a1c29bee828e02a2eaa1c0b98532f1d0420351ad3b8102c8a2f349680a), [`0xe91e6ba0…84d514`](https://hashscan.io/testnet/transaction/0xe91e6ba01473a5b6baa76b26b32eaf0ec5325980374c899759349836e084d514), [`0xd14ae4b9…8911ac`](https://hashscan.io/testnet/transaction/0xd14ae4b9abb0a047e90228cdb4c1a2ca40ad6a71ce61c2fa0d597b19958911ac) | [`0x060327e7…d0f451`](https://hashscan.io/testnet/transaction/0x060327e7218210f6cfac3ad10142a7650b555af084d5dd5dbfb115dee6d0f451), [`0xc412382a…7b5e2e`](https://hashscan.io/testnet/transaction/0xc412382a03cbc92582388a8bccb4efcc4d6960682708aed022eb0439c47b5e2e), [`0xbcee460f…6db44f`](https://hashscan.io/testnet/transaction/0xbcee460f67ec3676edc2319ad9bd7303d0cebba3a5fe9525b1ae5a09ff6db44f) |
| verification fees, native, designer → verifier (3) | [`0x7129f208…17cec0`](https://hashscan.io/testnet/transaction/0x7129f2089efe7fe557fc47fdbc4fc23bb33a5ff0569b4cf68386e8c58017cec0), [`0xcd6a76d6…ea0421`](https://hashscan.io/testnet/transaction/0xcd6a76d63a6bbc5b8cded4d7d69e4d523f6b5ea3b76753030ea0b6f472ea0421), [`0x77a21f3e…2705e4`](https://hashscan.io/testnet/transaction/0x77a21f3ea494ef7c855a8617e0fb4f62227db44e8ff34ce63ed27c8c762705e4) | [`0x156a297d…f48752`](https://hashscan.io/testnet/transaction/0x156a297dd75eb290f8a3276ba7eb4bfccd982c69c7df98daa2cd857658f48752), [`0x8f95afd8…0dcd42`](https://hashscan.io/testnet/transaction/0x8f95afd853367cf2e76d2b09e52e2a3a58a9ac2f3a2900c29a6f6ffe700dcd42), [`0xa401677b…613e93`](https://hashscan.io/testnet/transaction/0xa401677bf401df1205149923fe69d2f6cdf47be3cdf28ea1d23c0ec6bb613e93) |
| scores (d1 522, d2 201, d3 201 mm2; all pass) | [`0x383ddd2c…488e8b`](https://hashscan.io/testnet/transaction/0x383ddd2c78d868ecf731f6882807c79937f32022caf252708aa3898cea488e8b), [`0x49e5a432…01515b`](https://hashscan.io/testnet/transaction/0x49e5a43252995ac2f9f4df9016a394f52b55b4539e9d484c9cade7ad5c01515b), [`0xb4e43d2b…49b709`](https://hashscan.io/testnet/transaction/0xb4e43d2b865fe62ced444503eeed8cd194b090fe37363cffd6ac5644f949b709) | [`0x1aecb13a…a04187`](https://hashscan.io/testnet/transaction/0x1aecb13acb701acef5da5fead2ce18f7e811f9402d6b42ce533f2c3a49a04187), [`0x5c06c538…1e799c`](https://hashscan.io/testnet/transaction/0x5c06c53894c5959ab9676183b622a02e2492cf417221ff73aa96ff55a51e799c), [`0x0e3ba9e1…e31666`](https://hashscan.io/testnet/transaction/0x0e3ba9e16bfa4787eccc7209913802c7cdf099e4224f89a22880c002cee31666) |
| finalize: winner d3 `0x487e10ed…`, 3 HBAR award (one `TOO_EARLY` retry) | [`0xde40c158…8af8fb`](https://hashscan.io/testnet/transaction/0xde40c158fd33219103942efde0a19b25c9539e95fc27c23d527a4ecdbe8af8fb) | [`0xe1ff9444…66bf7c`](https://hashscan.io/testnet/transaction/0xe1ff9444f281c8e1b1ac2cf81bc6284a7d6265d654ffa5f9e63a29cf0d66bf7c) |
| quotes as the client read them | mill 0.69638 OK, `unrated (neutral 3)`; sim 0.56 vs 0.4 **REFUSED (AMOUNT)** | mill 0.69638 OK, **`rating 5 (1 job), effective 0.626742`**; sim refused |
| **lock** 0.69638 HBAR, client → PrintEscrow (lock 1 / lock 2) | [`0x1ec78144…90d853`](https://hashscan.io/testnet/transaction/0x1ec7814441a6ae4a47af7c55cc5478528357f149dd864c3c4e2a84f9ee90d853) | [`0x986236c9…359a32`](https://hashscan.io/testnet/transaction/0x986236c9922a216a4f4c03f936469e90316336f2b8e8eb27fa4c3a783a359a32) |
| PrintStarted (carries the lock tx) | [`0xc6a1111f…193eff`](https://hashscan.io/testnet/transaction/0xc6a1111fa0c7b0a2944c8e8f69af521bd0615678e089787ee1b4e7044a193eff) | [`0x351f2eea…3b01c7`](https://hashscan.io/testnet/transaction/0x351f2eea06700e2405623538b99d2ebc60ff8151159203467a4b78d45f3b01c7) |
| PrintDone (**simulated print**) | [`0x977b1fd9…0be22c`](https://hashscan.io/testnet/transaction/0x977b1fd980750f4558958968ac94e4a53fc63b9870c05218171f8a78350be22c) | [`0x25a45a54…d88c52`](https://hashscan.io/testnet/transaction/0x25a45a547c88707f0584534165cffcf5fbd6036df091b91df83369fd7fd88c52) |
| **delivered** (the mill's `markDelivered`) | [`0xa74f7ba0…15ea35`](https://hashscan.io/testnet/transaction/0xa74f7ba05eceeae39ab25593a3d4c9f4286f0f3b3c4a8fe03c631217d215ea35) | [`0x7f023890…c7ea6b`](https://hashscan.io/testnet/transaction/0x7f023890d95ffbe3f0c3d7c9ea6710de3599cae47acf1eccc31ba3d006c7ea6b) |
| **release** by the client: mill +0.69638 HBAR in that block, exactly | [`0x02d857dc…85f3ee`](https://hashscan.io/testnet/transaction/0x02d857dc40c4de73ed14e4eabb2292bcf169e49a655dcd9464052e582985f3ee) (block 43976576) | [`0xc227a55d…374277`](https://hashscan.io/testnet/transaction/0xc227a55dce935bc2f3827eb977c53622d14997acbc7be6ab3e47a5a3f6374277) (block 43976790) |
| **rating**: mill 5 | [`0x66058098…d97825`](https://hashscan.io/testnet/transaction/0x66058098ac540cf88cb8c7ea2466ffb069749432b2d900a7d74ed1fe44d97825) | [`0x2d296a75…f556ce`](https://hashscan.io/testnet/transaction/0x2d296a750d677349d4237acae54365cdedc2282f067614490be806bbc9f556ce) |
| **rating**: winner d3 5 | [`0x621fccd5…d646cc`](https://hashscan.io/testnet/transaction/0x621fccd5012004234566feae1cac4102516bffc96f143822f80178a830d646cc) | [`0x75e57c77…f7ede3`](https://hashscan.io/testnet/transaction/0x75e57c77eb1560a11243b6668d37dcdaa084b70e3a27a2c3385843fb7bf7ede3) |

After run 2, read from the contracts: `getLock(1|2).state = Released`; `scoreOf(mill, manufacturer) = {count 2, sum 10, weight
600000000, weightedSum 3000000000}`, the same for d3 as designer, the sim `{count 0}`. The mill's balance rose by exactly 0.69638 HBAR
(696380000000000000 weibar) in each release block and not at the lock.

### What failed first, and the fixes

1. **Cold designers missed a 1-minute window (job 8, under x402, before this run).** Freshly started designers first retried the old
   jobs 5 and 6 they found open (verification `SCORE_CLOSED`, about 25 s), and reached job 8 after its commit deadline: finalize said
   `NO_PASS`. Fix: jobs 5, 6 and 8 refunded (job 8 [`0x05ff7465…5105e9b`](https://hashscan.io/testnet/transaction/0x05ff74659ea84794dda4fc2a937d45b51d4c7ad1f61a8f1b09b1daf375105e9b)),
   and the runs use `PCBX_STEP_MINUTES=2`.
2. **`demo.sh` did not hand `PCBX_ESCROW_ADDRESS` (or `PCBX_RATINGS_ADDRESS`) to the services**: `start()` runs each with `env -i`, so
   the manufacturer's `markDone` would never have marked the lock delivered. Fix: both go into `CHAIN_ENV` and `.env.chain` when set
   (test in `scripts/test/demo-script.test.ts`).
3. **The release raced the delivery (run 1).** The manufacturer marks the lock delivered in its own transaction after PrintDone; the
   autopilot saw `Done` and read lock 1 one second later, still `Locked`, and did not release. Lock 1 was released by hand with the
   fixed function. Fix: `releaseAfterPrint` re-reads a `Locked` lock up to 30 times, 2 s apart (`scripts/test/autopilot-escrow.test.ts`).
   Run 2 shows it live: "lock 2 not marked delivered yet; waiting…", released 10 s later.

