# [Phase 2] Website: chain-mode views, explorer links, QA and hosting
Labels: area:frontend, phase:2, track:W
Assignees: shreyansh

---

**Goal:** the redesigned website works as well on the chain-backed market as on the local one, passes a real mobile
and accessibility check, and is hosted so judges can open it.

## Scope
- [ ] **Chain mode (`make demo-chain`) on every page:** transaction references link to the explorer through
      `PCBX_EXPLORER_TX_URL` (HashScan on Hedera: `https://hashscan.io/testnet/transaction/{tx}`); the money-flow page
      shows balances derived from the chain (today the section is hidden with a note in chain mode); the "indexer is
      catching up" and "another program answers on this port" states read well in the new theme.
- [ ] **QA:** every page at 390 px and 1280 px, light and dark if the theme has both; keyboard and focus order; contrast;
      no horizontal overflow; empty and error states for each page.
- [ ] **Hosting (assumption A6):** decide and set up where the site runs for judging (it needs the API URL and, for the
      control panel, a localhost-only deployment: the panel must stay OFF on a public host). Write the steps in
      `web/README.md`.
- [ ] **`/m/[name]` on ENS:** once the ENS registry issue lands, show the rate-card history from the chain with the
      Sepolia block.

## Done when
A stranger can open the hosted URL, see a finished job with proofs, and follow every transaction to an explorer.

## Depends on
The redesign merge (done); the chain-mode demo (done locally); #12 for the ENS history part.

## References
`web/README.md`, `docs/HLD.md` §16, diagram 03.
