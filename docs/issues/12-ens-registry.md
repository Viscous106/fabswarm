# [Phase 3] ENS registry: names, rules, rate cards and history from ENS v2 on Sepolia
Labels: area:ens, phase:3, track:W

---

**Goal:** `EnsRegistry implements RegistryPort`. Every name and record comes live from ENS v2 on Sepolia, with no
hard-coded values (ENS judges have asked for this before). The rate-card history comes from on-chain
`TextUpdated` logs.

## Scope
- [ ] **`scripts/ens-setup.ts`** (ensjs 5.4.0, viem 2.58.x):
  - deploy a Permissioned Resolver via `VerifiableFactory.deployProxy`;
  - register `<name>.eth`: `commitName` → wait 60 s → approve MockUSDC (`mint` is free) → `registerName` with
    `resolverAddress` set (the default is the zero address);
  - one `multicall` of `setText` / `setAddress` for every name.
- [ ] **Records:**
  - per HLD §8, under `eth.<project>.*` (ENSIP-5);
  - the Hedera address in coinType **2147483944** (= `0x80000000 | 296`, ENSIP-11);
  - `class=Agent`, `agent-context`, `agent-endpoint[web]`.
- [ ] **`EnsRegistry`:**
  - `getText` / `getAddress` through viem `sepolia` and the Universal Resolver, with every name passed through
    `normalize()`;
  - `textHistory` from the resolver's `TextUpdated(recordId, keyHash, key, value)` logs (via `Linked` → recordId);
  - `block` = the Sepolia block number.
- [ ] **Quotes:** `rateCardBlock` becomes a real Sepolia block. `verifyQuote` checks the card at that block and that
      it's still current.
- [ ] **Website:** `/m/[name]` shows the history from the chain.
- [ ] **Hackathon scope:** our operator key writes every record. Say so in the write-up; an independent manufacturer
      would need its own name and resolver.

## Done when
- The e2e test passes with `REGISTRY=ens`.
- Changing the mill's rate card on ENS shows up on `/m/mill.<name>.eth` with its block.
- A quote using the old card is rejected `CARD_STALE`.

## Depends on
Phase 1 done (#9). The project name is chosen (#15).

## References
- `docs/research.md` "ENS (Sepolia runs ENSv2)"
- `docs/HLD.md` §8
- Diagram 05
