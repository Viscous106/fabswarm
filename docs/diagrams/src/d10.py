from common import *
from xl2 import PHASES
s = S()
s.title("Agent Kit: How Any Agent Joins (HLD 6.1, 11.6)",
        "An npm MCP server that gives any MCP-capable agent the client and designer tools, one wallet, a budget it cannot talk its way past, and the rule: never pay an unverified quote.")

# ---- row 1: apps -> kit -> outside
s.zone(20, 130, 430, 610, "Agent apps (user's machine)", "violet")
s.node("cc", 40, 180, 390, 120,
       "Claude Code\nclaude mcp add --env HEDERA_ACCOUNT_ID=…\n--env HEDERA_PRIVATE_KEY=… --transport stdio\n<project> -- npx -y <project>-agent-kit", "req", 14)
s.node("cd", 40, 320, 390, 80, "Claude Desktop\nmcpServers JSON in claude_desktop_config.json", "req", 14)
s.node("cu", 40, 420, 390, 80, "Cursor\n.cursor/mcp.json", "req", 14)
s.node("gpt", 40, 540, 390, 170,
       "ChatGPT (developer mode)\nremote MCP only: Streamable HTTP /mcp,\nbacked by a custodial testnet wallet\nwith a small budget", "req", 14, dashed=True)
s.tag("gpt", "SHOULD", color="#1971c2", fill="#d0ebff")
s.badge(1, 20, 130)

s.zone(490, 130, 1020, 610, "<project>-agent-kit (npm)", "blue")
s.node("mcp", 520, 180, 200, 530,
       "MCP server\n\n@modelcontext\nprotocol/sdk\n1.32.x (v1),\nZod 4\n\nstdio via npx\n(must)\n\nHTTP /mcp\n(should)\n\nlogs to stderr\nonly", "entry", 15)
for k, y in (("cc", 240), ("cd", 360), ("cu", 460)):
    s.link(k, "mcp", None, route="h", ay=y)
s.link("gpt", "mcp", None, dashed=True, route="h", ay=625)
s.node("ct", 760, 180, 330, 270,
       "Client tools\n\ndoctor\nbudget_status\npost_job\njob_status\nget_quotes\n(amount, expected, verdict, reasons)\npay_and_print\nprint_status", "entry", 15)
s.node("dt", 760, 480, 330, 230,
       "Designer tools\n\nlist_open_jobs\nget_job (hash-checked)\ncommit_layout\n(salt stored locally)\nreveal_layout\nrequest_verification", "entry", 15)
s.link("mcp", "ct", None, route="h", ay=315)
s.link("mcp", "dt", None, route="h", ay=595)
s.node("core", 1130, 180, 360, 530,
       "uses packages/core\n\nENS reads (viem)\nJobBoard client\nx402 buyer (@x402/fetch)\nprice(), rules merge\ncanonical JSON + hashing\n\nWallet\nHEDERA_ACCOUNT_ID +\nHEDERA_PRIVATE_KEY (ECDSA hex)\n\none key signs both the x402\npayments and the contract calls\n(viem on Hashio, chain 296)", "entry", 15)
s.link("ct", "core", None, route="h", ay=315)
s.link("dt", "core", None, route="h", ay=595)
s.badge(4, 1130, 180)

s.zone(1550, 130, 590, 610, "Outside the kit", "grey")
s.node("ens", 1570, 180, 340, 80, "ENS on Sepolia (read live)\nrules, rate cards, payTo", "rep", 15)
s.node("api", 1570, 290, 340, 80, "Our API (hash-checked)\nfiles, jobs, quote logs", "core", 15)
s.node("rpc", 1570, 400, 340, 90, "Hashio JSON-RPC (chain 296)\ncontract calls + mirror node", "chain", 15)
s.node("sel", 1570, 520, 340, 90, "x402 sellers\nmanufacturer POST /print ②\nverifier POST /verify ③", "money", 15)
s.node("fac", 1570, 640, 340, 80, "x402.org facilitator\nverify + settle", "ext", 15)
s.phase("ens", 3)
for k in ("rpc", "sel", "fac"):
    s.phase(k, 2)
s.link("core", "ens", None, dashed=True, route="h", ay=220)
s.link("core", "api", None, dashed=True, route="h", ay=330)
s.link("core", "rpc", None, route="h", ay=445)
s.link("core", "sel", None, route="h", ay=565)
s.link("sel", "fac", None, route="v")

# ---- row 2: kit init, doctor, instructions
s.nodes["z_init"] = s.zone(20, 780, 1010, 280, "kit init: the account", "violet", "making a 0.0.x account needs a funded payer")
s.phase("z_init", 2, pos="tr", dx=-30)   # Hedera account setup, the whole zone; left of badge 3
s.node("ia", 40, 830, 970, 60, "(a) Import (recommended): an ECDSA testnet account made at portal.hedera.com", "req", 15)
s.text(40, 905, "(b) Generate", 16, "#9c36b5")
B = [("b1", "1 make a new key"), ("b2", "2 the human funds its EVM\naddress from the faucet:\na hollow account"),
     ("b3", "3 the kit looks up the\n0.0.x id on the mirror node"), ("b4", "4 the kit completes it\nwith one self-paid\ntransaction")]
for i, (k, t) in enumerate(B):
    s.node(k, 40 + i * 250, 935, 220, 100, t, "req", 14)
    if i: s.link(B[i - 1][0], k, None, route="h")
s.badge(2, 20, 780)

s.zone(1050, 780, 420, 280, "doctor", "blue", "pass / fail, with fixes")
s.node("doc", 1070, 830, 380, 205,
       "the balance, and that the\naccount is complete\nHashio and the mirror node\nthe x402 facilitator /supported\nSepolia ENS reads\nAPI health", "entry", 15)
s.badge(3, 1050, 780)

s.zone(1490, 780, 650, 280, "Instructions, shipped in three places", "blue")
s.node("ins", 1510, 830, 610, 110,
       "the MCP instructions field (reaches every client)\nAGENTS.md\nSKILL.md in .claude/skills/<name>/ and .agents/skills/<name>/", "entry", 15)
s.box(1510, 965, 610, 70, "Core rule: never pay an unverified quote", "#ffe3e3", "#e03131", size=20)
s.badge(6, 1490, 780)

# ---- row 3: budget enforcement
s.zone(20, 1100, 2120, 240, "Budget enforcement: three layers on the x402 client", "red", "all three must pass before a payment is created")
s.node("pol", 40, 1150, 330, 160,
       "Budget policy\n(default, editable)\nmaxPerBoard 2 HBAR\nmaxPerDay 10 HBAR\nmaxBounty 5 HBAR\naskHumanAbove = maxPerBoard", "money", 14)
s.node("l1", 430, 1150, 360, 160,
       "1 setSpendControls\nallowedAssets: hedera:testnet,\nasset 0.0.0 (HBAR),\nmaxAmountPerPayment\nHBAR is blocked by default", "money", 14)
s.node("l2", 850, 1150, 330, 160,
       "2 registerPolicy\nfilters the offers:\npayTo must come from\nthe ENS hedera-account", "money", 14)
s.node("l3", 1240, 1150, 420, 160,
       "3 onBeforePaymentCreation\nabort unless:\nthe quote was verified in this session\nthis job is not already paid\ndaily and per-board totals stay in budget", "money", 14)
s.node("out", 1720, 1150, 400, 160,
       "pay via @x402/fetch\n(PAYMENT-SIGNATURE) ②\n\nor abort; nothing valid\nwithin budget: ask the human", "req", 15)
for k in ("l1", "l2", "l3", "out"):
    s.phase(k, 2)
s.link("pol", "l1", "limits", route="h", lab=(400, 1206, "c"))
s.link("l1", "l2", None, route="h")
s.link("l2", "l3", None, route="h")
s.link("l3", "out", None, route="h")
s.badge(5, 20, 1100)

s.rule(1370)
notes = [
    "1 Claude Code, Claude Desktop and Cursor start the kit locally over stdio with npx (must). ChatGPT takes remote MCP only, so it needs the Streamable HTTP /mcp endpoint and a custodial testnet wallet (should)",
    "2 Path (b): a hollow account (HIP-583) can receive but can't send until its first self-signed transaction completes it. The faucet gives 100 HBAR per account per 24 hours",
    "3 doctor checks every dependency the kit has and prints a fix for each failure",
    "4 The tools read ENS live and hash-check API data against the chain. @x402/mcp is not used, because Claude, Cursor and ChatGPT don't speak x402 as MCP clients; the tools pay through @x402/fetch",
    "5 The budget is kit-enforced (Hedera Agent Accounts aren't available). Without the allowedAssets entry every HBAR offer is rejected by spendControls",
    "6 The same rule reaches every client: the MCP instructions field, AGENTS.md and SKILL.md",
]
y = s.notes(20, 1390, notes, 16)
s.footer(y + 14, "Solid arrows = calls · Dashed arrows = reads and the optional HTTP transport · Tags: SHOULD = should-tier scope (HLD 15) · <project> is a placeholder · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: the kit's tools are the same, but it pays on the local ledger (the tagged x402 layers, Hashio and the 0.0.x account setup arrive in PHASE 2) and reads names and records from the local registry. Diagram 11 shows phase 1.")
s.legend(y + 94, ["req", "entry", "core", "chain", "rep", "money", "ext"])
finish(s, "10-agent-kit.excalidraw")
