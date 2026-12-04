# @fabswarm/api: the phase-1 market (issue #2)

One service (`:8787`) that is the whole market in phase 1, with no chain (with a chain, see [Chain mode](#chain-mode)):

| Part | What it does | Phase-2/3 replacement |
|---|---|---|
| **Files** `POST /files`, `GET /files/:hash` | Content-addressed store (keccak256 of the bytes, ≤ 2 MB) | Stays |
| **Ledger** `/ledger/transfer`, `/ledger/tx/:id`, `/ledger/balances`, `/ledger/faucet` | Tinybar balances, atomic transfers, job escrow `escrow:job:<id>` | x402 on Hedera |
| **Registry** `/registry/:name/text/:key`, `…/history/:key`, `…/address`, `PUT …/text/:key` | ENS-style records with a version history | ENS v2 on Sepolia |
| **Job board** `POST /jobs`, `/jobs/:id/{commit,reveal,score,finalize,refund,printing,done}`, `GET /jobs[/:id]` | Commit-reveal, scoring, winner, escrow payout or refund, print log | JobBoard contract on Hedera |
| **Events** `GET /events?since=N`, `GET /events/stream` (SSE) | Every step and payment, in order | Hedera mirror node |
| **Quote logs** `POST /logs/quote` | The client agent's signed refusal / acceptance of a quote | Stays |

**Errors:** every failure is JSON `{ "code": … }`:
- `400` for bad input;
- `401` for a bad token or signature;
- `404` for an unknown job or record;
- `409` for a broken rule, e.g. `COMMIT_CLOSED`, `TOO_EARLY`, `INSUFFICIENT_FUNDS`;
- `413` for a body that's too big.

**No caller authentication in phase 1.** The address in each request body is trusted (the Hedera contract checks
`msg.sender` in phase 2), so run this only on your machine. Never expose it publicly. What *is* enforced:
- over HTTP, money moves only between EVM addresses, so nobody can touch a job's escrow or the faucet account;
- only the configured verifier address can post scores, and the server refuses to start without one;
- a quote log is accepted once per signature, only for an existing job, and is stored with its signature so
  anyone can re-verify it (`quoteLogDigest` in `@fabswarm/core` is what gets signed).

## Run it

```
pnpm install
PCBX_DEV_FAUCET=1 PCBX_VERIFIER_ADDRESS=0x00000000000000000000000000000000000000fe pnpm -F @fabswarm/api start
```

| Env | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | |
| `PCBX_DB` | `data/api.sqlite` | SQLite file (git-ignored). Delete it to start fresh; the registry re-seeds |
| `PCBX_DEV_FAUCET` | off | `1` enables `POST /ledger/faucet` |
| `PCBX_VERIFIER_ADDRESS` | zero address | The only address allowed to post scores |
| `PCBX_OPERATOR_TOKEN` | empty | Bearer token for `PUT /registry/...`. Empty means no HTTP writes |

## Chain mode

Set **both** `PCBX_CHAIN_RPC_URL` and `PCBX_JOBBOARD_ADDRESS` and the API serves a market whose job board is the
`JobBoard` contract (`contracts/`) and whose money is native transfers on that chain. Each agent signs its own
transactions with its own key (`chainPortsFromEnv` in `@fabswarm/adapter-evm`); the API never sends one.

| | Phase-1 (local) | Chain mode |
|---|---|---|
| `POST /jobs`, `/jobs/:id/{commit,reveal,score,finalize,refund,printing,done}`, `POST /ledger/transfer`, `/ledger/faucet` | the local board and ledger | **`409 { "code": "CHAIN_MODE" }`**, whatever the body |
| `GET /jobs`, `GET /jobs/:id` | the local board | read from the contract (`EvmJobBoard`); unknown job `404 NO_JOB`, node down `502 RPC_ERROR` |
| `GET /events`, `/events/stream` | the local log | the same log, filled by the **indexer** (below) |
| `POST /logs/quote` | job must exist on the local board | job must exist **on the contract** |
| `GET /health` | `{ ok: true }` | `{ ok, mode: "chain", chainId, contract, indexedBlock, head, lagging, ignoredMemoTransfers, units }` (`units` is `native`, `hedera` or `scaled`: the units the API is actually using, the default by chain id included, on the 503 bodies too; `head` is `null` when the node does not answer; the lag is measured from the confirmed head, `head - PCBX_CHAIN_CONFIRMATIONS`; `ignoredMemoTransfers` counts memo transfers to a non-payee since the process started): `200` with `lagging: null`, or `503`, `ok: false` and the reason in `lagging` when the node does not answer, the indexer is more than `PCBX_CHAIN_MAX_LAG` blocks behind, or 3 polls in a row failed |
| files, registry, `GET /ledger/*` | | unchanged |

**The indexer** (`src/chain/indexer.ts`, `derive.ts`) polls the chain (every `PCBX_CHAIN_POLL_MS`, 1 s) and writes
into the API's own event log, so the website and every reader keep working and `seq` stays one number space shared
with the quote logs:
- every board event (`JobPosted`, `Committed`, `Revealed`, `Scored`, `Finalized`, `Refunded`, `PrintStarted`,
  `PrintDone`) in exactly the shape the local board writes, plus `data.txRef` (the transaction hash); `ts` is the
  block's timestamp;
- `Payment` events in the ledger's shape (`{ txId, txRef, from, to, amount, reason, memo }`, amounts in integer
  tinybars / port units): `bounty` client → contract (JobPosted), `award` contract → winner (Finalized), `refund`
  contract → client (Refunded), and `402-payment` for every **successful** native transfer whose calldata is exactly
  the quote memo `ChainPayments` sends (canonical `{ jobId, quoteHash }`; `memo` holds it) **and whose recipient is a
  registered payee**: the registry's `eth.fabswarm.hedera-account` of a manufacturer listed under `fabswarm.eth`
  (`eth.fabswarm.manufacturers`) or of `verifier.fabswarm.eth` (`PCBX_ROOT_NAME` / `PCBX_VERIFIER_NAME` rename them), read when the batch is indexed (a payee changed in the registry
  applies from the next batch; an event already written is not relabelled). Anyone can send a memo to anyone, so a memo
  transfer to anybody else is not a ②/③ payment: it is skipped and counted in `/health` `ignoredMemoTransfers`.
  Labelling is a snapshot at index time: a memo transfer to an address that is not a registered payee when it is indexed
  is counted as ignored and never relabelled later, so populate the registry (`pnpm seed`) BEFORE the indexer starts on a
  fresh database. The counter is per process and resets on restart. A payout the recipient
  refused (`PayoutDeferred`) is a `payout-deferred` Payment contract → contract (`memo.owedTo` says for whom; no award or
  refund Payment then), and its later `Withdrawn` is a `withdrawal` Payment contract → recipient (job 0: the contract
  owes per address, not per job);
- in chain order (block, transaction index, log index; a Payment right after the event it comes from), each once:
  rows are keyed by their chain position and written together with the cursor in one SQLite transaction, so a restart
  resumes after the last indexed block and re-reading blocks adds nothing;
- RPC failures are logged (code only: the URL may carry an API key) and retried with a growing pause (up to 30 s).

No reorg handling (anvil and Hedera blocks are final). A relay whose logs lag its block number needs
`PCBX_CHAIN_CONFIRMATIONS` ≥ 1. A database belongs to one contract on one chain: chain mode refuses a database indexed
for another contract or holding phase-1 events, and phase-1 mode refuses one written in chain mode.

| Env (chain mode) | Default | Meaning |
|---|---|---|
| `PCBX_CHAIN_RPC_URL` | | JSON-RPC endpoint. Setting only one of the two chain variables is refused |
| `PCBX_JOBBOARD_ADDRESS` | | The deployed `JobBoard` (must have code there). Its verifier is the contract's: `PCBX_VERIFIER_ADDRESS` is not used |
| `PCBX_CHAIN_START_BLOCK` | required; `0` on anvil (31337) | The JobBoard's deployment block: where a fresh database starts reading (a used one resumes from its cursor). Required on every other chain: from genesis the indexer would crawl the whole history block by block |
| `PCBX_CHAIN_ID` | asked of the node | Must match the node |
| `PCBX_CHAIN_UNITS` | by chain id | `native` (1 wei per port unit), `hedera` (tinybars) or `scaled` (**demo / anvil only**, 10^10 wei per unit on the wire and in the contract; does not model Hedera's split); required for other chains. Refused when it does not fit the chain (the same `checkUnitsForChain` rule as the services): only `hedera` on chain ids 295-298, never `hedera` on 31337 |
| `PCBX_ALLOW_MAINNET` | unset | `1` lets Hedera mainnet (chain 295) through; without it the node's chain id 295 is refused (the same `assertNotMainnet` guard as the agents' `chainPortsFromEnv`: real HBAR would move) |
| `PCBX_ROOT_NAME`, `PCBX_VERIFIER_NAME` | `fabswarm.eth`, `verifier.<root>` | The registry names the payees are read under (as `scripts/src/seed.ts` and the verifier read them) |
| `PCBX_CHAIN_INDEX_WAIT_SECONDS` | `120` | The API listens first, then starts the indexer only once the registry has the verifier's `eth.fabswarm.hedera-account` (`pnpm seed` writes it over HTTP) or this many seconds have passed (then it starts anyway with one warning: payments to payees not yet registered are labelled ignored for good). While it waits, `/health` is `503` with `lagging` and `waiting` = `waiting for payee records (seed the registry)` and a fixed `indexedBlock`. `0` does not wait. A restart on a seeded database starts at once |
| `PCBX_CHAIN_CONFIRMATIONS` | `0` | Read a block once this many newer ones exist |
| `PCBX_CHAIN_POLL_MS` | `1000` | Indexer poll interval |
| `PCBX_CHAIN_MAX_LAG` | `100` | `/health` turns `ok: false` when the indexer is more blocks than this behind the head |
| `PCBX_CHAIN_JOBS_CACHE_MS` | `2000` | `GET /jobs` rescans the whole log, so its answer is reused for this long; every batch the indexer ingests drops it. `0` turns it off |
| `PCBX_DB` | `data/api-chain.sqlite` | |

## Test it

**Automated:**
```
pnpm -F @fabswarm/api test          # files, ledger, registry, job board, routes, SSE paging, signed logs, adapters, plain-Node load,
                                # and chain mode against a spawned anvil (needs forge, anvil and solc 0.8.33 on PATH)
pnpm -F @fabswarm/api typecheck
```

**Manually.** One command starts a real server on a throwaway database and runs a whole job with curl. For each
step it prints the request, the answer, and what you should see:
```
bash services/api/scripts/walkthrough.sh          # about 20 s, because the deadlines are real time
KEEP=1 bash services/api/scripts/walkthrough.sh   # leaves the server running so you can poke at it
```
The walkthrough covers:
- the seeded registry;
- the faucet and the file store;
- posting a job (the bounty moves to escrow);
- **refused steps:** reveal too early, commit too late, wrong salt, a non-verifier scoring, finalize too early;
- an equal-area tie won by the earlier reveal;
- finalize paying out exactly once;
- the print events;
- the final event log.

**Watch it live:** in a second terminal, while the walkthrough or anything else runs:
```
curl -N localhost:8787/events/stream
```

**Things to try by hand** with the server running:
- `curl -s localhost:8787/registry/mill.fabswarm.eth/history/eth.fabswarm.pcb.ratecard`
- change the mill's rate card, then read the history again; a new block appears:
  `curl -s -X PUT localhost:8787/registry/mill.fabswarm.eth/text/eth.fabswarm.pcb.ratecard -H 'authorization: Bearer <PCBX_OPERATOR_TOKEN>' -H 'content-type: application/json' -d '{"value":"{\"base\":1,\"perCm2\":1,\"perExtraLayer\":1,\"perHole\":1,\"v\":1}"}'`
- `curl -s -X POST --data-binary @README.md localhost:8787/files`, then
  `curl -s localhost:8787/files/<hash> | diff - README.md` shows no difference.
