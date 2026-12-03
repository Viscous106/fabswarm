# @pcbx/api: the phase-1 market (issue #2)

One service (`:8787`) that is the whole market in phase 1, with no chain:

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
  anyone can re-verify it (`quoteLogDigest` in `@pcbx/core` is what gets signed).

## Run it

```
pnpm install
PCBX_DEV_FAUCET=1 PCBX_VERIFIER_ADDRESS=0x00000000000000000000000000000000000000fe pnpm -F @pcbx/api start
```

| Env | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | |
| `PCBX_DB` | `data/api.sqlite` | SQLite file (git-ignored). Delete it to start fresh; the registry re-seeds |
| `PCBX_DEV_FAUCET` | off | `1` enables `POST /ledger/faucet` |
| `PCBX_VERIFIER_ADDRESS` | zero address | The only address allowed to post scores |
| `PCBX_OPERATOR_TOKEN` | empty | Bearer token for `PUT /registry/...`. Empty means no HTTP writes |

## Test it

**Automated:**
```
pnpm -F @pcbx/api test          # 84 tests: files, ledger, registry, job board, routes, SSE paging, signed logs, adapters, plain-Node load
pnpm -F @pcbx/api typecheck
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
- `curl -s localhost:8787/registry/mill.pcbx.eth/history/eth.pcbx.pcb.ratecard`
- change the mill's rate card, then read the history again; a new block appears:
  `curl -s -X PUT localhost:8787/registry/mill.pcbx.eth/text/eth.pcbx.pcb.ratecard -H 'authorization: Bearer <PCBX_OPERATOR_TOKEN>' -H 'content-type: application/json' -d '{"value":"{\"base\":1,\"perCm2\":1,\"perExtraLayer\":1,\"perHole\":1,\"v\":1}"}'`
- `curl -s -X POST --data-binary @README.md localhost:8787/files`, then
  `curl -s localhost:8787/files/<hash> | diff - README.md` shows no difference.
