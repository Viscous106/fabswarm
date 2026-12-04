# Pre-kickoff blockers: stake, team, track rules, machine, accounts
Labels: area:admin, phase:0

---

**Goal:** remove everything that could stop us before hacking starts on Thu 3 Dec, 10:30pm IST.

## Checklist
- [ ] **Stakes.** Yash stakes 0.0025 ETH at https://ethglobal.com/events/agenticmarkets/apply?role=hacker (deadline to
      apply: Wed 2 Dec, 10:30pm IST). The teammate is accepted and stakes too.
- [ ] **ETHGlobal team.** Join Discord, add the teammate on the Team page.
- [ ] **Classic-track question.** Our planning docs (`docs/`) predate kickoff. Ask the organisers in Discord whether
      disclosed planning docs are OK in Classic. Otherwise choose: keep `docs/` out of the submission repo until
      kickoff, or enter the Continuity track (`context.md` §0).
- [ ] **Machine measured (A1):**
  - process;
  - min trace and spacing, min drill;
  - max board size;
  - layers;
  - which copper side it cuts;
  - minutes per board;
  - job input (USB serial, SD card or OctoPrint).
- [ ] **Machine PC (A2):** x86 or ARM, and whether it can stay online behind a Cloudflare Tunnel until about 10 Dec.
- [ ] **Remaining choices:** the project name (replaces `fabswarm` and `<project>`), hosting (A6), and the LLM for the
      `d3` designer (A5).
- [ ] **Tools ready:**
  - `docker pull kicad/kicad:10.0.8` (big download, do it early);
  - pnpm 11 and Node 24 (already installed);
  - a Hedera testnet ECDSA account from portal.hedera.com plus faucet HBAR (for phase 2);
  - Sepolia ETH (for phase 3).
- [ ] **Track owners decided:** who owns **Track H** (pipeline, designers, machine) and who owns **Track W** (core,
      backend, kit, web, contracts).

## Done when
Every box is ticked, or has a written decision in `context.md` §0.

## References
`context.md` §0 and §5; `docs/HLD.md` §2.3 (assumptions A1–A7).
