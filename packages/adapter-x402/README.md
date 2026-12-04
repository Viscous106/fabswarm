# @fabswarm/adapter-x402

x402 v2 payments on Hedera testnet, both halves: a seller middleware that settles through a facilitator **after** the
handler succeeds, and a buyer `PaymentsPort` that **signs** a payment and never submits it. Built against the installed
`@x402/core`, `@x402/hedera` (and, in tests, `@x402/hono`, `@x402/fetch`), all pinned at 2.32.0.

**Nothing here has been confirmed against a live network yet.** Every test talks to a local **MOCK facilitator** and **MOCK
mirror node** (`test/mockFacilitator.ts`). `scripts/live-smoke.ts` is the first live check (one real payment on Hedera testnet
through the public facilitator, which lists `exact` on `hedera:testnet`). See "Unverified live" below.

**Wired (3 Dec):** the verifier fee (`services/verifier`, deliver-first, `PCBX_PAYMENTS=x402`), the print (`agents/manufacturer`,
`settleFirst`), and the buyer in `packages/agent-kit` (also used by `agents/designers` and the autopilot). Core's `QuoteExtra`
accepts the facilitator's `feePayer`; `PaymentsPort` has `signatureHeader`/`display` and `pay(req, payer, { payTo })`.

## What exists

### Seller: `requireX402Payment(options)` (`src/seller.ts`)

A Hono middleware with the same shape and behaviour as `requirePayment` in `@fabswarm/core/server`, and the same `PaidEnv`
(`c.get("payment") = { paymentRef, requirements }`).

| Option | |
| --- | --- |
| `getRequirements(c)` | as for `requirePayment`: deterministic for the same request, preconditions first. It runs only for requests that do **not** present a payload this store already holds (see the order below). A `maxTimeoutSeconds` above the route's `maxTimeoutSeconds` is clamped down to it |
| `facilitator` | an `HTTPFacilitatorClient` |
| `network`, `assetId` | `"hedera:testnet"`, `"0.0.0"` (HBAR, tinybars) |
| `maxTimeoutSeconds` | the advertised window, default and maximum `MAX_TIMEOUT_SECONDS` (110). A larger value is a configuration error **thrown once by `requireX402Payment(...)`**, never a per-request 500. The SDK backdates `validStart` 3–8 s and uses a 120 s duration, so a payload lives 112–117 s |
| `claims` | an `X402Claims` store. Default: `MemoryX402Claims`, one per middleware. Services need `openX402FileClaims(path)` (durable: atomic write, fsync, rename, directory fsync where possible, temp file removed on failure; memory changes only after the write succeeded). **One store per payTo, in one process**: locks are in-process and the file's last writer wins |
| `handlerBudgetSeconds` | default 30, must be below 110. A payload with less validity left is refused (`402 PAYMENT_EXPIRING`) before `/verify` and the handler |
| `maxFutureStartSeconds`, `maxValidDurationSeconds` | defaults 10 and 180. A transaction whose `validStart` is more than `maxFutureStartSeconds` ahead of this server's clock (its own small allowance, **not** widened by `clockSkewSeconds`), or valid for longer than 180 s, is refused (`402 PAYMENT_WINDOW`). For a start inside the allowance, the seller waits until `validStart` has passed before it settles (at most about 11 s; `sleep` is injectable). We rely on Hedera refusing such transactions at precheck (`INVALID_TRANSACTION_START`, `INVALID_TRANSACTION_DURATION`, maximum duration 180 s; **unverified live**). Without these checks, a payload no node will ever accept could run the handler and then stay "settling" forever |
| `clockSkewSeconds` | default 120: allowance for this server's clock against the network's. It widens only the expiry side: the "never reached consensus" decision, so a fast seller clock cannot burn a payment that landed. It is not added to the future-start bound (see above) or to the expiry budget check, both of which err on the side of refusing |
| `txStatus` | default `mirrorNodeTxStatus()`: before a **fresh** payload's handler runs, is its transaction id already on the network? Known: `402 PAYMENT_USED`. Lookup failed: `502 TX_STATUS_UNKNOWN` (fail closed) |
| `confirmSettlement` | default `mirrorNodeSettlementCheck()`, used only when settlement was indeterminate |
| `mirrorLagSeconds` | default 60 |
| `supportedTtlSeconds` | default 3600: how long `/supported` (the fee payer) is cached |

**The claim key is the Hedera transaction id parsed from the signed transaction** (`Transaction.fromBytes`, decoded
the way the facilitator decodes it). It is never the client's JSON. Every stored claim keeps the requirements the
payload was **issued** for, its signed-bytes hash and its expiry. Requests are handled in this order:

1. **A presented payload this store already holds is resolved first, before `getRequirements`.** After a paid run,
   the gate may refuse (`ALREADY_SCORED`, `SCORE_CLOSED`, `ALREADY_PAID`), so it must not stand between a buyer and a
   payment it already made. Matching is against the stored issued requirements, so a `/supported` refresh or a later
   price change cannot orphan a payment.

   | Held state | Answer |
   | --- | --- |
   | busy (in flight) | `409 PAYMENT_PENDING` |
   | done, same bytes, `accepted` matches what was issued | the stored response + `PAYMENT-RESPONSE`, whatever the current request body says |
   | settling, same bytes and match | settlement retried or confirmed; the handler never runs again |
   | failed (or a running record left by a crash: "interrupted") | `402 PAYMENT_FAILED` (burned) |
   | anything not matching (another job in `accepted.extra`, other bytes under the same id) | `402 PAYMENT_USED` |

2. `getRequirements` (preconditions before money is asked for), then `402` + `PAYMENT-REQUIRED` with no signature, or
   `402 INVALID_PAYMENT` for an unreadable one or a scheduled/nonce id.
3. **A fresh payload**, in order:

   | Step | Answer |
   | --- | --- |
   | `findMatchingRequirements` fails | `402` "No matching payment requirements" (also what non-deterministic `extra` gives) |
   | `validStart` in the future / duration over 180 s | `402 PAYMENT_WINDOW` |
   | expiry before `now + handlerBudgetSeconds` | `402 PAYMENT_EXPIRING` |
   | `txStatus`: already on the network | `402 PAYMENT_USED`. If the lookup fails: `502 TX_STATUS_UNKNOWN` |
   | facilitator `/verify` refuses | `402` with its `invalidReason`. `fee_payer_not_managed_by_facilitator` re-reads `/supported` once |
   | durable **running** record written | if it cannot be written: `500`, the handler does not run |
   | handler `>= 400` or throws | running record removed, nothing settled, the payment stays usable |
   | handler `2xx`/`3xx` | the response is kept as **settling**, then `/settle` |
   | settled | `PAYMENT-RESPONSE`, done |
   | DUPLICATE on this first settle attempt | it was settled elsewhere: `402 PAYMENT_USED`, nothing delivered, burned |
   | definitely failed | `402 SETTLEMENT_FAILED` (`{ code, reason }`), nothing delivered, burned |
   | indeterminate | `502 SETTLEMENT_UNKNOWN`, kept settling: resend the **same** payload |

"Indeterminate" means either of two things:

- a facilitator timeout or transport error;
- `errorReason: "transaction_failed"`. `@x402/hedera` reports every submission error that way, including the SDK's
  `"... failed precheck with status DUPLICATE_TRANSACTION ..."`.

`confirmSettlement` resolves it:

- a SUCCESS record crediting `payTo` the amount is success **only for a payment this store submitted** (a timeout on
  its own first attempt, or a retry of its own settling claim);
- records with no such success are a definite failure;
- "not found" after expiry + `mirrorLagSeconds` + `clockSkewSeconds` is a definite failure;
- on a **retry of this store's own settling claim**, every non-success answer from `/settle` goes to the network check
  first, because `/settle` re-runs `/verify`. That covers a balance preflight that fails because our first attempt
  debited the payer, and a fee payer that has since been rotated out. Only a confirmed failure, or "not found" past the
  expiry bound, burns the claim; an unknown answer stays settling (502);
- anything else stays settling.

A payload settled through another store (the default in-memory store after a restart, another instance) is refused
by the `txStatus` lookup before the handler runs. **Within the mirror node's lag (seconds) that lookup can miss, and
then the handler runs with all its side effects.** The settle that follows meets DUPLICATE, so no response body is
delivered and nothing is charged twice. But the side effects are free and permanent:

- the verifier posts a score. Because `accepted.extra` is not signed, it may even be for **another job** at the same
  price;
- the manufacturer calls `markPrinting` with a payment reference that will never settle for that job, which locks
  the job (every real payment then gets `ALREADY_PAID`).

Only **one durable store per payTo** (one process) closes this. See "Must fix before wiring".

Settling and running entries are pruned `retentionSeconds` (7 days) after their transaction expired. By then no
settlement can happen, and any that did was confirmable on the mirror node all week. The table is capped
(`maxEntries`): finished entries go first, then long-expired ones, never a payment that can still land.

`core`'s `requirePayment` (`packages/core/src/server/index.ts`) has the same gate-before-replay ordering problem: it
calls `getRequirements` before looking up a consumed reference. That is out of scope here and is item 8 of the wiring
checklist.

`x402PaymentRefOf(header)` gives the `paymentRef` the handler will see (the transaction id), decoded without
verifying anything. Code that looks at the presented payment before the middleware runs, such as the manufacturer's
`presentedRef`, should use it.

#### `settleFirst: true` (the print)

For a handler that cannot be undone (a print, an on-chain `markPrinting`), settle BEFORE running it. A fresh payload goes
`running` -> `settling` (written before `/settle`, so a crash after the facilitator submitted is confirmed on the network,
never burned) -> `paid` (settled, handler not yet successful) -> `done`. Rules:

- a definite settlement failure: the handler never ran; the payload is burned (`402 SETTLEMENT_FAILED`);
- an indeterminate one: `502 SETTLEMENT_UNKNOWN`, the handler has not run; the same payload is resent, the network is asked, and
  the handler runs once it is confirmed;
- a settled payment whose handler fails or throws stays `paid`, and the answer carries `PAYMENT-RESPONSE` (the buyer learns it
  was charged). The SAME payload runs the handler again and never settles again, so **the handler must be idempotent per
  `paymentRef`** (the manufacturer's print is: the same reference continues the same print);
- the payload's ~112 s window covers verify + settle only, not the handler;
- a handler that never succeeds leaves a payment taken for nothing: the operator refunds it (no automatic refund).

### Buyer: `X402Payments` (`src/buyer.ts`)

```ts
new X402Payments({ accountId, privateKey, maxAmountPerPayment, expectedPayTo, allowedFeePayers, onBeforePaymentCreation? })
```

`pay(req, payer)` builds the payload with `ExactHederaScheme` + `createClientHederaSigner` and returns it. It submits
nothing. Spend controls run in two independent layers, each tested alone:

1. `checkSpend`: exactly `hedera:testnet` + `0.0.0`, `amount <= maxAmountPerPayment`, `payTo === expectedPayTo(req)`
   (the caller's own lookup, never the 402), and `extra.feePayer` on `allowedFeePayers` **and neither the payer nor
   payTo**. A seller-chosen fee payer, or the buyer's own account, would let the buyer's single signature complete the
   transaction, so the seller could submit it before delivering.
2. `buildX402Client` (also usable with `wrapFetchWithPayment`): only `hedera:testnet` registered,
   `allowedAssets: [{ hedera:testnet, 0.0.0, maxAmountPerPayment }]`, and a policy that keeps only HBAR to the
   expected payee with an allowed fee payer. x402 always allows its default asset, testnet USDC.

`onBeforePaymentCreation` is the hook for the kit's budget and quote check; it can abort. `payer` must be the EVM
address of the signer's ECDSA key. Every refusal is an `X402PaymentRefused` (a 4xx `RemoteError`, so the kit's
`provablyNotPaid()` releases the reservation: nothing was paid).

### Configuration from the environment (`src/fromEnv.ts`)

Nothing is built in. Errors are `X402ConfigError` (`BAD_CONFIG`, `variable`) and never contain the key.

| Variable | |
| --- | --- |
| `PCBX_X402_FACILITATOR_URL` | seller: the facilitator base URL. Required, no default. `new HTTPFacilitatorClient()` without a URL silently uses x402.org |
| `PCBX_HEDERA_ACCOUNT_ID` | buyer: the payer's `0.0.x` account (complete, ECDSA) |
| `PCBX_HEDERA_PRIVATE_KEY` | buyer: its ECDSA private key, hex (`0x` optional) |
| `PCBX_X402_MAX_TINYBARS` | buyer: per-payment cap in tinybars |
| `PCBX_X402_FEE_PAYERS` | buyer: the facilitator fee payer accounts it accepts, comma-separated (from the facilitator's `/supported`, checked by a human). It must not contain the payer's own account |

## What `paymentRef` is under x402

On the **buyer** side, `pay()` returns `{ paymentRef }`, where `paymentRef` **is the `PAYMENT-SIGNATURE` header value**:
`base64(JSON({ x402Version: 2, resource, accepted, payload: { transaction } }))`. `transaction` is a base64 Hedera
`TransferTransaction` (payer `-amount`, payTo `+amount`). It is frozen with the facilitator's fee payer as the
transaction-id account and signed by the payer only (about 2 KB). It is a bearer instrument until it is settled or
expires, so it must never appear in error text or agent output; show `x402PaymentRefOf(ref)` instead.

On the **seller** side, `c.get("payment").paymentRef` = the transaction id `0.0.<feePayer>@<secs>.<nanos>`. It is what
HashScan shows and what `PAYMENT-RESPONSE.transaction` carries.

**The signed transaction does not bind `extra`** (`jobId`, quote data): Hedera's `exact` checks only asset, amount,
payTo, `maxTimeoutSeconds` and fee payer. A leaked, still unused payload can therefore be presented for another job
of the same seller at the same price. That is inherent to the protocol. Once a payload is used, its id is claimed, so
it cannot be redirected after that.

### What a 402 after `pay()` means for the buyer

- `402` with `SETTLEMENT_FAILED`, `PAYMENT_EXPIRING`, `PAYMENT_WINDOW` or `PAYMENT_FAILED` means **not paid** by this
  payload: release the reservation and sign a fresh payload for a fresh quote.
- `402 PAYMENT_USED` means this payload is **already spent**: settled, perhaps by an earlier delivery through another
  seller instance, or presented for different requirements. It is not a "not paid" signal. The kit must check its own
  record of that payment before signing again, because signing afresh pays again.
- `502 TX_STATUS_UNKNOWN` / `FACILITATOR_UNAVAILABLE` before the handler: not paid. Retry later; the same payload may
  be resent while it is inside its window.
- **Except** after `502 SETTLEMENT_UNKNOWN` (or a `409 PAYMENT_PENDING` on a resend). Then the payment may have
  landed. The buyer **resends the same payload** and **never signs afresh**. The seller retries or confirms the
  settlement and delivers the stored response. A later `402 SETTLEMENT_FAILED` for that same payload is definite.
- A resend outside the payload's validity window fails as `PAYMENT_EXPIRING`, unless the seller already holds it
  (settling or done). Those are resolved before any window check, so after `SETTLEMENT_UNKNOWN` the same payload is
  **always** resent, whatever its age.

## Side effects the adapter cannot protect (deliver-first)

Under x402 the buyer signs and the seller settles **after** its handler. The adapter guarantees that the handler runs
at most once per payload and that nothing is charged twice. It cannot undo what a handler already did. This is the
failure sequence:

1. The buyer signs. The payload lives about 112–117 s: Hedera's 120 s window, with `validStart` backdated 3–8 s.
2. The seller verifies (facilitator `/verify` checks neither expiry nor duplicates) and runs the handler. The verifier
   runs the pipeline and `postScore`; the manufacturer calls `markPrinting`, exports fab files and starts the print.
3. The handler outlasts the window (manufacturer export up to 120 s, verifier pipeline 180 s plus the queue), or the
   payer's balance moved in the meantime. `/settle` then fails: `TRANSACTION_EXPIRED`, insufficient balance.
4. The work is done and unpaid. The adapter answers `402 SETTLEMENT_FAILED` and burns the payload, so it cannot be
   replayed for another free run. The on-chain score or the started print stays.

`handlerBudgetSeconds` (refuse before the handler when the window is too short) narrows step 3, but only if the budget
really covers the handler. These are the options:

- **A.** The buyer signs only right after the fresh 402 and sends at once. The service sets `handlerBudgetSeconds` to
  its real worst case, which must stay under about 110 s minus facilitator latency.
- **B.** Do the slow, deterministic work **before** asking for payment, outside the paid request. The paid request
  then only returns or records the result.
- **C.** Settle first (x402 `upfront` flow; Hedera `exact` supports it, this adapter refuses it today), with a refund
  policy for failed deliveries.
- **D.** Shorten the pipeline timeouts so A holds.

Recommendations:

- **Verifier `/verify`: B + A.** The DRC run is deterministic for a given layout. Run it (or keep its cached result)
  before quoting. Then the paid request only posts the stored score, with `handlerBudgetSeconds` around 20 s. If the
  pipeline cannot move out, use D so the worst case is clearly under 80 s.
- **Manufacturer `/print`: C.** A physical print and an on-chain `markPrinting` must not start unpaid. Settle before
  `markPrinting`/`proceed` (an `upfront` mode in this adapter, a small change), and refund by policy if the print then
  fails. Until then: B for the fab export (deterministic per layout), and A for the rest.

## Must fix before wiring

These are risks the adapter cannot close by itself. Each needs a decision or a change outside this package before
`PCBX_PAYMENTS=x402` is turned on:

1. **One durable claim store per payTo, in one process.** A second store (restart with the in-memory default, a
   second instance, two routes) plus mirror lag lets an already-settled payload run the handler's side effects again,
   for free: a score posted, possibly for another job, or `markPrinting` locking a job to an unpayable reference. Use
   `openX402FileClaims` and run one seller process per payTo.
2. **Deliver-first side effects.** The handler runs before settlement. `markPrinting`, the print start and
   `postScore` happen even if settlement then fails (expiry, balance, facilitator). See "Side effects the adapter
   cannot protect": `/print` needs settle-first (an `upfront` mode) and the verifier should move its pipeline before
   the 402.
3. **The unsigned `accepted.extra`.** A leaked, unused payload can be pointed at another job of the same seller at the
   same price. The services should bind the job into something the buyer signs, or accept this as a protocol
   limitation.
4. **Mirror-node dependency.** Fresh payments fail closed (`502 TX_STATUS_UNKNOWN`) while the mirror node is down.
   Indeterminate settlements stay `502 SETTLEMENT_UNKNOWN` until it answers.
5. **Unverified live behaviour**:
   - Hedera's `INVALID_TRANSACTION_START` / `INVALID_TRANSACTION_DURATION` prechecks;
   - how a real facilitator reports a duplicate settle (`transaction_failed` + `DUPLICATE_TRANSACTION`);
   - the mirror node's response shape and lag;
   - real signatures, and the SDK's built-in node ids.

   All of these need a live smoke test.

## Wiring the live integration

The reviewer's wiring checklist, verbatim:

1. core/verifyQuote.ts QuoteExtra must allow `feePayer` (or strip it before the check and keep it for pay) or every
   x402 print quote is MALFORMED;
2. core/ports.ts add PaymentsPort.signatureHeader?(ref) and agent-kit/paid.ts deliver() sends the raw ref and reads
   `transaction` as well as `transactionId`;
3. paid.ts deliver/resume: a 402 after pay() means not paid except after SETTLEMENT_UNKNOWN, resume only inside the
   validity window else re-sign, a quote that changes only in feePayer must not be marked lost, never put the ~2 KB
   bearer payload in error text or agent output (show x402PaymentRefOf(ref));
   *(amended after re-review, for consistency with "What a 402 after `pay()` means": "else re-sign" applies only to a
   payment that was never accepted. After `502 SETTLEMENT_UNKNOWN` or `409 PAYMENT_PENDING` the kit always resends the
   same payload, even after the window, because the seller holds it as settling and resolves it.)*
4. PaymentsPort.pay(req, payer) carries no seller identity so one ctx.ports.payments cannot compute expectedPayTo:
   pass `who` or build a port per purchase;
5. manufacturer app.ts: presentedRef must use x402PaymentRefOf, quoteFor must pass network "hedera:testnet" and asset
   "0.0.0", settle BEFORE markPrinting/proceed or a failed settle locks the job to an unpayable ref (every new payment
   gets ALREADY_PAID);
6. verifier app.ts/main.ts: swap requirePayment+LedgerVerifier for the x402 seller with the same network/asset and a
   durable claim store keyed on the tx id;
7. services/api /flow: read from the mirror node or show HashScan links.
8. *(added after re-review)* core/server/index.ts requirePayment calls getRequirements BEFORE looking up a consumed
   reference, so after a paid run the service's own gate (409 ALREADY_SCORED / SCORE_CLOSED / ALREADY_PAID) hides the
   replay. requireX402Payment resolves held payloads first; core should do the same (not changed here);
9. *(added after re-review)* one durable claim store per payTo, in one process (`openX402FileClaims`). The default
   in-memory store is per middleware and forgets on restart; the `txStatus` lookup covers a miss only outside mirror lag.

Files and settings (`PCBX_PAYMENTS=x402`):

- add `"@fabswarm/adapter-x402": "workspace:*"` to `services/verifier`, `agents/manufacturer` and `packages/agent-kit`;
- the sellers use `x402SellerFromEnv(process.env)` and `openX402FileClaims(<state dir>/x402-claims.json)`. A
  `maxTimeoutSeconds` above 110 from `getRequirements` (the verifier uses 120 today) is clamped to the route's
  `maxTimeoutSeconds`;
- the kit uses `x402BuyerFromEnv(process.env, { expectedPayTo, onBeforePaymentCreation })`.

## Funded accounts (when the network is reachable)

1. Create **ECDSA** testnet accounts (`0.0.x`) at portal.hedera.com for every role: the kit's payer(s), the verifier
   and each manufacturer (payTo). Fund them from the faucet (100 HBAR per account per 24 h).
2. Accounts must be **complete**, not hollow. A hollow account must sign one self-paid transaction first. The
   facilitator's alias policy defaults to `reject`, so payTo must be a real `0.0.x`.
3. The kit's Hedera account must be the ECDSA account of **the same key as `PCBX_AGENT_KEY`** (the payer check).
4. The **fee payer** is the facilitator's (from `/supported`). Put it in `PCBX_X402_FEE_PAYERS`. It must not be anyone's
   payTo. A self-hosted facilitator needs its own funded fee payer, distinct from every payTo.
5. Publish each seller's `0.0.x` as its `eth.fabswarm.hedera-account` record.
6. Smoke test: `GET <facilitator>/supported` lists `{ x402Version: 2, scheme: "exact", network: "hedera:testnet",
   extra: { feePayer } }`.

## MOCK-tested (all offline)

The MOCK facilitator runs the **real** verification code: `@x402/core`'s `x402Facilitator` with `@x402/hedera`'s
facilitator `ExactHederaScheme`. It is served over real local HTTP. Only the network parts are MOCK:

- the payer's key: a local table, checked with the SDK's `PublicKey.verifyTransaction`;
- the balance;
- the submission: refuses duplicates and expired transactions with the SDK's precheck messages, and can "time out
  after submitting";
- a mirror-node transaction lookup that can lag.

`test/setup.ts` refuses any fetch not to `127.0.0.1`.

- `seller.test.ts`:
  - the full flow, replay, and a durable-store replay after a "restart";
  - the exact bypass inputs (extra field, padding dropped, key order changed, another job in `accepted.extra`, other
    bytes under the same id);
  - an expired payload, and one expiring inside the handler budget;
  - the `maxTimeoutSeconds` cap;
  - no settlement on handler failure or throw;
  - a definite settlement failure burns the payload;
  - timeout then retry: the handler runs once, a DUPLICATE confirmed on the mirror is success, paid once;
  - a timeout already visible on the mirror;
  - a facilitator gone after verify;
  - the claim store failing after settlement;
  - "No matching", non-deterministic `extra`, `PAYMENT_USED`, underpayment, wrong signer (also with HTTP 400);
  - the `fee_payer_not_managed` refresh, the `/supported` TTL, `PAYMENT_PENDING`, preconditions, misconfiguration;
  - round 2:
    - future `validStart` and 1e6 s duration refused (PAYMENT_WINDOW);
    - `maxTimeoutSeconds` checked once at construction and clamped per request;
    - a gate that starts refusing (`ALREADY_SCORED`) after the paid run blocks neither the settling retry nor the
      replay;
    - a fee-payer refresh does not orphan a settling payment;
    - store miss after a settled payment: refused before the handler; within mirror lag a first-try DUPLICATE is
      refused with nothing delivered;
    - a failing network lookup fails closed;
    - a running record that cannot be written means no handler;
    - a fast seller clock does not burn a landed payment.
  - round 3:
    - future `validStart` at +5 s and +10 s (the boundary) is accepted, and settles only after its start against a
      strict MOCK network; +11, +30 and +60 s get PAYMENT_WINDOW;
    - a retry of our own settling claim after the payer's balance was debited, or after the fee payer was rotated out,
      is never told "not paid": 502 while the mirror lags, then 200, one run, one transfer.
- `claims.test.ts`: state semantics (memory and file, including running/abandon/interrupted; the `paid` state is covered through the `settleFirst` seller tests), durability across
  reopen, atomic parallel writes, the temp file removed and the store unchanged after a failed write, memory unchanged
  after a failed persist, settling retention, a cap that never drops a live payment, a corrupt file refused.
- `settlement.test.ts`: the mirror check's success / failed / not_found / unknown, `mirrorNodeTxStatus`, and the id
  conversion.
- `buyer.test.ts`:
  - the payload is built offline;
  - every spend-control rule in each layer alone and through `pay()`;
  - the fee payer allow-list, and a fee payer equal to the payer or to payTo;
  - account ids compared after parsing (`0.0.01001` is the payer).
- `interop.test.ts`: `@x402/fetch` buys from `requireX402Payment`; `@x402/hono`'s `paymentMiddleware` accepts our
  payload.
- Mutation-checked (see the task report): each important rule of the seller, the claim store and both spend-control
  layers.

**Signing works offline.** `createClientHederaSigner` builds `Client.forTestnet()` only to `freezeWith` (the SDK's
built-in testnet node ids) and closes it; it never contacts a node. The fee payer becomes the transaction-id account.
There is no option to pass a node list (`nodeUrl` replaces it with node `0.0.3`).

## Unverified live

- **Facilitator behaviour** (x402.org, Blocky402):
  - its `/supported`, and whether it rotates fee payers;
  - failure HTTP statuses (both 200 and 4xx are handled);
  - whether a duplicate settle really comes back as `transaction_failed`;
  - its real mirror-node checks;
  - whether it runs the 2.32.0 logic.
- **Mirror node**: the answer shape `mirrorNodeSettlementCheck` / `mirrorNodeTxStatus` parse
  (`transactions[].result`, `transfers`), its lag (assumed under 60 s), and rate limits. The pre-handler lookup adds
  one mirror call per fresh payment.
- **Hedera prechecks** relied on: a future `validStart` gives `INVALID_TRANSACTION_START`, a duration over 180 s gives
  `INVALID_TRANSACTION_DURATION`. The MOCK models these; it is unverified against a node.
- **Real signatures**: signed and checked only by the SDK against generated keys; no consensus node has accepted one.
  Whether the SDK's built-in testnet node ids are current is also unknown.
- **The validity window in practice**: facilitator latency plus handler time inside about 112 s.
- **Fee payer and alias policy** at x402.org, fees, and rate limits.

## Where `docs/research.md` differs from the installed packages

| research.md | installed 2.32.0 |
| --- | --- |
| settlement result `{ success, transactionId, network, payer }` | `SettleResponse.transaction`. The id's account is the **fee payer**, not the payer |
| `setSpendControls({ allowedAssets: [HBAR entry] })` is enough | testnet USDC stays allowed up to `$1` regardless. A policy is needed for HBAR only. HBAR blocked by default: confirmed |
| `registerPolicy((v, reqs) => ...)` | confirmed, and **synchronous** (async lookups must happen first) |
| `onBeforePaymentCreation(... => ({ abort, reason }))` | confirmed; an abort throws `Error("Payment creation aborted: <reason>")` |
| dynamic `price`/`payTo` in `paymentMiddleware` | confirmed, but route `extra` is static, so the seller is built on `x402ResourceServer` |
| deterministic `extra` must deep-match | core fields must be deep-equal; the server's `extra` keys must be a subset of the echo. The text is exactly "No matching payment requirements" |
| (not mentioned) | payment flows `authorization` (default) and `upfront` |
| (not mentioned) | facilitator `/verify` checks the payer key and balance on the mirror node, but **not expiry or duplicates** |
| (not mentioned) | every submission error is `errorReason: "transaction_failed"` with the SDK's message (DUPLICATE included) |
| (not mentioned) | a payload expires 120 s after its `validStart`, which the SDK backdates 3–8 s |
| (not mentioned) | the signed transaction binds asset, amount, payTo and fee payer, not `extra` |
| (not mentioned) | `SettleError`/`VerifyError` are runtime exports of `@x402/core/types`, not `/server` |
| (not mentioned) | the facilitator picks a random fee payer per `/supported` call when it has several |
| (not mentioned) | `@x402/hono` pulls in ethers 6; pnpm 11 needs `allowBuilds: protobufjs: false` |
| alias policy defaults to `reject` | confirmed |
| fee payer must differ from `payTo` | not enforced by the facilitator code; the buyer enforces it now |
| `PrivateKey`, `AccountId` from `@x402/hedera` | confirmed (sdk 2.90.1, proto 2.32.0 pinned) |

## Commands

```sh
pnpm -F @fabswarm/adapter-x402 test
pnpm -F @fabswarm/adapter-x402 typecheck
```
