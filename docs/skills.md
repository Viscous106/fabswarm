# Skills for this build

**Project skills** live in `.claude/skills/` (Claude Code). They were installed with the open skills CLI and pinned in
`skills-lock.json`, so a teammate gets the same versions:
```
npx skills experimental_install        # restore exactly what skills-lock.json pins
npx skills find <query>                # search the catalogue (needs network access to skills.sh)
npx skills add <owner/repo> -s <skill> -a claude-code -y
```
- `.claude/skills/` and `skills-lock.json` are committed.
- Claude Code may need a restart to pick up newly added skills.
- **Searching from Claude Code's Bash sandbox returns "No skills found" for everything, because it blocks skills.sh.**
  The search must run outside the sandbox.

## Which skill for which issue

| Issue | Skill | Where it comes from | Why |
|---|---|---|---|
| all | `superpowers:test-driven-development`, `superpowers:executing-plans`, `superpowers:requesting-code-review`, `superpowers:systematic-debugging` | Global plugin | How every task is built and reviewed |
| #3 pipeline, #13 machine | `kicad` | aklofas/kicad-happy (1.4K installs) | Analyse boards, Gerbers, DRC and DFM. Its `lifecycle_engine.py` calls the DigiKey/Mouser APIs only if their keys are set |
| #7 agent kit | `mcp-builder` | anthropics/skills (official, 150K) | Building the MCP server and its tools well |
| #8 website | `frontend-design` | Anthropic (already vendored) | The look. Pages and content are fixed by HLD §11.8 |
| #8 website | `vercel-react-best-practices`, `nextjs-app-router-patterns` | vercel-labs (947K), wshobson/agents (35K) | React and Next.js App Router patterns |
| #9 e2e, manual testing | `playwright-cli` | microsoft/playwright-cli (official, 233K) | Driving the browser and Playwright tests |
| #9 e2e, manual testing | `manual-tester` | Global user skill (claude-skills repo) | Test the site like a user and keep an issue tracker |
| #10 contracts (phase 2) | `solidity-security`, `web3-testing` | wshobson/agents (16K, 11.6K) | JobBoard security patterns, Hardhat/Foundry tests |
| #11 payments (phase 2) | `x402-payments` | hedera-dev/hedera-skills (official Hedera) | x402 on Hedera: ExactHederaScheme, facilitator, PAYMENT-REQUIRED → PAYMENT-SIGNATURE |
| #14 submission | `Hedera Hackathon Submission Validator` | hedera-dev/hedera-skills (official) | Score the submission before sending |
| #14 submission | `hackathon-demo-video`, `number-one-web3-developer` | Global user skills | Video pipeline and the hackathon playbook. **This event bans TTS and sped-up video, so don't use the Piper voice or fast-forward parts** |

## Considered and skipped
- **coinbase/agentic-wallet-skills@x402:** deprecated; it redirects to Coinbase's wallet MCP.
- **yusukebe/hono-skill:** the repo has no valid `SKILL.md` that the CLI can install.
- **ENS skills:** none credible (the results were off-topic or had fewer than 20 installs). Use `docs/research.md`
  instead.
- **Generic TypeScript, Node, Docker and SQLite skills:** they add little over the plan and `research.md`.
