# Engineering hardening backlog (follow-ups from the reviews)
Labels: area:backend, area:agent-kit, phase:2, track:W
Assignees: yash

---

**Goal:** close the known gaps the independent reviews found and parked, before they cost money in front of judges.
Each item is small; do them in this order.

## Money and chain correctness
- [ ] `PCBX_CHAIN_UNITS` guards: `native`/`scaled` refused on Hedera chain ids, `hedera` refused on local dev ids, in
      BOTH `packages/adapter-evm` and `services/api/src/chain/mode.ts` (verify the fix round landed; add the asymmetric
      HEDERA_UNITS decode tests).
- [ ] Derived `402-payment` events: cross-check the memo's `quoteHash` against an issued quote before labelling a
      transfer as a print or verifier payment (today any well-formed memo is labelled).
- [ ] Kit: count gas in the budget (the budget counts value only); defensive check in the pay path that the ctx's
      network/asset were set explicitly when chain ports are used; document `createCtx` throwing in AGENTS.md.
- [ ] Verifier: keep `TOO_MANY_RUNS` counts across restarts (in memory today).
- [ ] Mirror-node event source: run it against the live mirror node and fix `index`/`transaction_index` semantics.

## API and structure
- [ ] `GET /jobs` rescans the whole log on every request in chain mode: add a short TTL cache before Hedera.
- [ ] Add `logsInRange` to adapter-evm and use it in the indexer instead of its own `eth_getLogs`.
- [ ] Break the pnpm dependency cycle `adapter-evm` (devDependency `@fabswarm/api` for the local conformance test) <->
      `api`: move that test.
- [ ] `/health` tests for `head: null` (node down) and the confirmations offset in the lag arithmetic; a `main.ts` test
      for the missing start block on a non-dev chain.

## Agents and the machine interface
- [ ] `Machine.print` takes the `jobId`; with a real machine `resume()` never re-mills (done: it refuses to restart
      automatically), but a proper journal of "already cut" boards is needed.
- [ ] A `print_status` endpoint and a progress hook for the manufacturer.
- [ ] Health endpoints (or a heartbeat event) for designers and agents so `/control` can show real up/down.
- [ ] The simulated mill's `PrintDone` photo hash is the fab manifest (JSON), not an image: store a real image or mark it.

## Done when
Every box is ticked or consciously dropped with a line saying why, and `make test` is green.

## References
`.superpowers/sdd/*/progress.md` (the parked minors), `docs/issues/10-*.md`, `docs/issues/13-*.md`.
