# [Phase 2] Contracts: JobBoard on Hedera testnet + `HederaJobBoard` adapter (`contracts/`)
Labels: area:contracts, phase:2, track:W

---

**Goal:** move the job board on-chain. The Solidity `JobBoard` keeps **the same functions, events and error names as
`LocalJobBoard`**. `HederaJobBoard` implements `JobBoardPort`, so nothing above the port changes.

## Scope
- [ ] **Hardhat 3 project in `contracts/`.** Network `hedera_testnet`:
      `{ type: "http", url: "https://testnet.hashio.io/api", chainId: 296, accounts: [ECDSA hex keys] }`.
      ED25519 accounts can't deploy.
- [ ] **`JobBoard.sol` per HLD §11.2:**
  - `postJob` (payable), `commit`, `reveal`, `postScore` (verifier only), `finalize`, `refund`;
  - `markPrinting` / `markDone` are open to anyone, and readers trust only the ENS- or registry-listed sender;
  - the owner can set the verifier.
- [ ] **Custom errors named exactly as `BoardError`:** `COMMIT_CLOSED`, `ALREADY_COMMITTED`, `REVEAL_WINDOW`,
      `COMMIT_MISMATCH`, `NOT_VERIFIER`, `NOT_REVEALED`, `ALREADY_SCORED`, `SCORE_CLOSED`, `TOO_EARLY`, `NO_PASS`,
      `HAS_PASS`, `SETTLED`, `BAD_DEADLINES`.
- [ ] **Commitment:** `keccak256(abi.encode(uint256 jobId, address designer, bytes32 layoutHash, bytes32 salt))`.
      Test it against the core `commitment()` vector.
- [ ] **Best score tracked as scores arrive** (smallest area; a tie goes to the earlier reveal), so `finalize` has no
      loop.
- [ ] **Units:** `msg.value` is in **tinybars**, never scaled; tools send weibars (`parseEther("1")` = 1 HBAR). Pay
      out with **`call{value:}`**, never `transfer`/`send`.
- [ ] **Contract tests** that mirror the plan's W5 behaviour list case for case.
- [ ] **Deploy script**, Sourcify verification on chain 296, and the address recorded in `docs/` and env.
- [ ] **`HederaJobBoard implements JobBoardPort`:**
  - writes go through viem on Hashio;
  - events come from the mirror node,
    `GET https://testnet.mirrornode.hedera.com/api/v1/contracts/{id}/results/logs` (topic filters need windows of
    7 days or less; data lags a few seconds).
- [ ] **The API indexer** switches its event source from local to the mirror node behind a flag (`JOBBOARD=hedera`).

## Done when
- The contract tests pass on a local Hardhat network.
- The W5 behaviour suite passes against `HederaJobBoard` on testnet.
- The e2e test passes with `JOBBOARD=hedera`.
- The website shows HashScan links (`https://hashscan.io/testnet/transaction/<id>`).

## Depends on
Phase 1 done (#9).

## References
- `docs/HLD.md` §11.2
- `docs/research.md` "Hedera EVM", "Mirror node", "Accounts"
- Diagrams 06, 07
