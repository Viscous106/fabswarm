# @fabswarm/core

The shared library every fabswarm service, agent and the website use (HLD §9, issue #1):
- **Canonical JSON and keccak hashing** (`canonicalize`, `canonicalBytes`, `hashJson`, `hashBytes`), pinned by
  `test-vectors.json` (17 inputs both sides must encode identically) and `test-vectors-reject.json` (6 inputs both
  sides must refuse). The Python pipeline also checks both files.
- **Schemas:** `Draft`, `Rules`, `Report`, `RateCard`, `Features`, and `LIBRARY_FOOTPRINTS`.
- **The formulas:** `mergeRules` (job rules), `price` (HLD §9.4) and `commitment` (commit-reveal, ABI-encoded like
  Solidity).
- **`verifyQuote`:** the client agent's quote check, HLD §6.6.
- **The 402 header codec:** `encodeHeader`, `decodeHeader`, `HEADERS`, using the x402 v2 names.
- **Ports** (types only): `JobBoardPort`, `PaymentsPort`, `PaymentVerifierPort`, `RegistryPort`, `JobView`,
  `BoardEvent`.

No chain library is imported. viem is used only for keccak256, ABI encoding and UTF-8 conversion.

## Automated tests

```
pnpm install
pnpm -F @fabswarm/core test        # vitest: 115 tests
pnpm -F @fabswarm/core typecheck   # tsc on the library, the tests and scripts/
```

## Manual check

```
node packages/core/scripts/try-core.ts
```
Node 24 runs the TypeScript directly. The script prints seven sections, and each should match these expected values:

| Section | Expect |
|---|---|
| 1. Canonical JSON | `{"base":50000000,"perCm2":2000000,"perExtraLayer":30000000,"perHole":100000,"v":1}` and hash `0x20fa9e1c…be6f`. Paste the printed `openssl` command: it must print the same hash (an independent implementation) |
| 2. Draft validation | The valid draft is accepted. The broken one is rejected with "no part Q9" and "J1.1 is in nets VCC and OOPS" |
| 3. Job rules | `minTrack 50` (the stricter manufacturer), `maxWidth 6000 / maxHeight 4000` (the draft limits) |
| 4. Price | mill **0.67640 HBAR**, sim **0.38820 HBAR**, with breakdowns |
| 5. Quote check | mill → **PAY**. sim quotes 0.54348 HBAR (cheaper than the mill) → **REFUSE AMOUNT** |
| 6. Commitment | Equals `0x36e8b463…fe64` (computed with openssl) |
| 7. 402 header | A base64 string that decodes back to amount `67640000` |

**Things to try:**
- Edit a value at the top of `scripts/try-core.ts` and run it again. For example:
  - set the sim's cheat to `1` → its quote becomes **PAY**;
  - change `perCm2` → the price moves by `ceil(812 × perCm2 / 100)`;
  - add a footprint name that isn't in `LIBRARY_FOOTPRINTS` → section 2 rejects it.
- Check any hash against OpenSSL: `printf '%s' '<canonical JSON>' | openssl dgst -keccak-256`.
