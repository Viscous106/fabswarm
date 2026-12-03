from common import *
from xl2 import PHASES
s = S()
s.title("Trust Boundaries and Keys (HLD 10, 12, 14)",
        "Where each part runs, which key acts for which role, what a stranger can recompute and what still rests on trust. Testnet only; nothing here is mainnet or real money.")

# ---- zones
ZY, ZH = 130, 400
s.zone(20, ZY, 280, ZH, "User machine", "violet")
s.node("cli", 40, 190, 240, 110, "Client agent\nClaude Code / Desktop /\nCursor", "req", 16)
s.node("kit", 40, 330, 240, 110, "Agent kit (MCP)\nbudget policy,\nverify_quote", "entry", 16)
s.link("cli", "kit", None, route="v", double=True)

s.zone(320, ZY, 500, ZH, "Our host (A6) + Vercel", "yellow", "Cloudflare Tunnel")
s.node("api", 340, 190, 220, 100, "API + indexer\nnever trusted", "core", 16)
s.node("web", 580, 190, 220, 100, "Website (Vercel)\nhash-checks\nagainst the chain", "core", 16)
s.node("ver", 340, 310, 220, 100, "Verifier\nsigned reports", "exe", 16)
s.node("des", 580, 310, 220, 100, "Designers d1–d3\nuploads are\nuntrusted input", "entry", 16)
s.node("sim", 580, 430, 220, 80, "Simulated mfr\n--cheat 1.4", "mfr", 16)
s.tag("sim", "SIMULATED", color="#e03131", fill="#ffe3e3")
s.node("pipe", 340, 430, 220, 80, "Pipeline sandbox\nno network, limits", "exe", 15)
s.link("ver", "pipe", None, route="v")

s.zone(840, ZY, 280, ZH, "Machine site (A2)", "cyan", None)
s.node("mill", 860, 190, 240, 110, "Real manufacturer\nmill agent\n(Cloudflare Tunnel)", "mfr", 16)
s.node("cnc", 860, 330, 240, 110, "GRBL CNC via USB\nclamps, dry run,\narmed switch", "mfr", 16)
s.link("mill", "cnc", "G-code", route="v", lab=(990, 306, "l"))
s.phase("mill", 4)
s.phase("cnc", 4)

s.zone(1140, ZY, 300, ZH, "Hedera testnet", "orange")
s.node("jb", 1160, 190, 260, 140, "JobBoard\ndraftHash, rulesHash,\ncommitments, scores,\nbounty", "chain", 16)
s.node("mn", 1160, 360, 260, 80, "Mirror node\n(read path)", "chain", 16)
s.phase("jb", 2)
s.phase("mn", 2)

s.zone(1460, ZY, 280, ZH, "Sepolia", "violet")
s.node("ens", 1480, 190, 240, 140, "ENS names + records\nrules, rate cards,\npayTo, verifier\nimage digest", "rep", 16)
s.phase("ens", 3)

s.zone(1760, ZY, 280, ZH, "External", "grey")
s.node("fac", 1780, 190, 240, 110, "x402.org facilitator\nverify + settle\n(testnet, no key)", "ext", 16)
s.node("hs", 1780, 330, 240, 80, "HashScan\n(anyone can look)", "ext", 16)
s.phase("fac", 2)
s.phase("hs", 2)

for i, (x, w) in enumerate([(20, 280), (320, 500), (840, 280), (1140, 300), (1460, 280), (1760, 280)], 1):
    s.badge(i, x + w - 4, ZY + 4)

# ---- keys
s.text(20, 560, "Keys, by role: all ECDSA, testnet only, a separate key per role, kept in git-ignored .env files", 22)
keys = [
    ("k_op", "Operator / deployer\ndeploys JobBoard; owner\nsets the verifier;\nfunds the agent accounts", "core"),
    ("k_ver", "Verifier key\npostScore (onlyVerifier);\nsigns reports; earns ③", "exe"),
    ("k_mill", "Mill key\npayTo for ②;\nmarkPrinting, markDone", "mfr"),
    ("k_sim", "Sim key\nSIMULATED manufacturer;\nits quote is refused", "mfr"),
    ("k_d", "d1 / d2 / d3 keys\ncommit, reveal;\npay ③, earn ④", "entry"),
    ("k_cli", "Demo client key\npostJob ①, pays ②; same\nkey for x402 and\ncontract calls", "req"),
    ("k_ens", "ENS owner (Sepolia)\nwrites every record on\nthe one resolver", "rep"),
]
for i, (k, t, kind) in enumerate(keys):
    s.node(k, 20 + i * 290, 605, 270, 115, t, kind, 15)
s.phase("k_ens", 3)

# ---- proven vs trusted
s.text(20, 760, "What is proven, and what is still trusted (HLD 10)", 22)
def panel(x, y, w, h, title, lines, stroke, fill):
    s._base("rectangle", x, y, w, h, strokeColor=stroke, backgroundColor=fill, strokeWidth=2, roundness={"type": 3})
    s.text(x + 18, y + 12, title, 18, stroke)
    s.text(x + 18, y + 44, "\n".join(lines), 15)
panel(20, 800, 1000, 165, "Proven: a stranger can recompute it", [
    "• the draft hasn't changed: draftHash on chain",
    "• the bounty is real and paid automatically: the contract",
    "• no copying: commit-reveal",
    "• layout validity and area: signed report, hash on chain; docker run <digest> verify … reproduces it",
    "• the quote is fair: ENS rate card (with history) × report features = amount",
    "• the payment belongs to this job: PrintStarted from the ENS-listed address + the x402 transaction id",
], "#2f9e44", "#ebfbee")
panel(1040, 800, 1000, 165, "Still trusted", [
    "• the verifier posts the scores; there is no on-chain dispute (future work)",
    "• a manufacturer can change its card, but only publicly and dated; a stale card is rejected",
    "• PrintStarted is the manufacturer's own statement",
    "• print quality is out of scope: the photo hash is a claim, not a proof",
    "• the budget is kit-enforced, plus the payment history (Hedera Agent Accounts aren't available)",
], "#e8590c", "#fff4e6")

# ---- threats
s.text(20, 1005, "Threats and mitigations (HLD 14)", 22)
T = [
    ("Edited layout file\n(shrunken pads, loose rules)", "The verifier rebuilds the rules from rules.json\nand checks pad geometry against the pinned library"),
    ("Copying another layout", "Commit-reveal"),
    ("Spam submissions", "x402 verification fee ③"),
    ("Verifier lies about a score", "Reproducible image and signed reports; anyone can\nre-run (dispute is future work)"),
    ("Overcharging manufacturer", "The quote must equal the ENS rate card × features;\nrefused otherwise"),
    ("Rate card switched around\na quote", "rateCardBlock + history from TextUpdated logs;\nstale cards rejected"),
    ("Double payment, or paying\nfor the wrong job", "The kit pays only a verified quote bound to\njobId / layoutHash, once per job"),
    ("Fake manufacturer", "Only names in eth.<project>.manufacturers;\npayTo must match ENS"),
    ("API tampering", "Everything is content-addressed and checked\nagainst on-chain hashes"),
    ("Malicious G-code or\nboard geometry", "Clamps, a dry run and the operator's armed switch"),
    ("Key leakage", "Testnet only, a separate key per role, git-ignored .env"),
]
for i, (th, mi) in enumerate(T):
    col, row = divmod(i, 6)
    x, y = 20 + col * 1020, 1050 + row * 62
    s.box(x, y, 300, 50, th, "#ffe3e3", "#e03131", size=14)
    s.text(x + 300 + 12, y + 25 - s.measure(mi, 15)[1] / 2, "→ " + mi.replace("\n", "\n   "), 15)

s.rule(1440)
notes = [
    "1 User machine: the human funds the client account once and trusts the agent kit, which enforces the budget and never pays an unverified quote",
    "2 Our host: the API is never trusted (content-addressed, hash-checked against the chain). Designer uploads are untrusted: the verifier keeps only the .kicad_pcb and runs the pipeline with --network none and resource limits",
    "3 Machine site: PrintStarted / PrintDone are the manufacturer's own statements, trusted only from its ENS coinType-296 address. G-code runs only after clamps, a dry run and the armed switch",
    "4 Hedera: the source of truth for hashes, commitments, scores and the bounty. JobBoard is not upgradable and has no pause; the owner can only set the verifier",
    "5 Sepolia: ENS holds the rules, rate cards, payTo and the verifier image digest. Every change is public and dated in the resolver's TextUpdated logs",
    "6 External: the x402.org facilitator settles payments ② ③; the mill records the settlement transaction id on chain with markPrinting",
]
y = s.notes(20, 1460, notes, 16)
s.footer(y + 14, "Where the operator/deployer and ENS-owner keys are kept is not fixed by the HLD · Availability: up through judging (~10 Dec), /health checks on both tunnels · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: the Hedera and Sepolia parts are the local job board, local ledger and local registry (no facilitator, mirror node or HashScan), and the machine site is a simulated print until PHASE 4. Diagram 11 shows phase 1.")
s.legend(y + 94, ["req", "entry", "core", "exe", "mfr"])
s.legend(y + 126, ["chain", "rep", "ext"])
finish(s, "08-trust-boundaries-and-keys.excalidraw")
