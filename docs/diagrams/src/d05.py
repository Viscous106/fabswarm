from common import *
from xl2 import PHASES
s = S()
s.title("ENS Naming Layer (HLD section 8)",
        "One parent name with one Permissioned Resolver on Sepolia (ENSv2). Subnames are records on that resolver, found by wildcard resolution. Every value is read live; nothing is hard-coded.")

# ---- readers
s.zone(20, 130, 300, 640, "Readers", "grey", None)
s.text(34, 158, "viem getEnsText / getEnsAddress", 14, "#868e96")
R = [("cli", "Client agent\n(agent kit)", "req"), ("des", "Designer agents\nd1, d2, d3", "entry"),
     ("ver", "Verifier", "exe"), ("mfr", "Manufacturer agents\nmill + sim", "mfr"), ("web", "Website + API indexer", "core")]
for i, (k, t, kind) in enumerate(R):
    s.node(k, 50, 200 + i * 115, 240, 80, t, kind, 17)
s.tag("mfr", "sim = SIMULATED", color="#e03131", fill="#ffe3e3")

# ---- Sepolia
s.zone(640, 130, 1460, 640, "Sepolia · ENSv2", "violet", "public beta since 2026-08-12; mainnet still runs v1")
s.node("ur", 670, 200, 200, 540, "Universal\nResolver\n\n0xeEeE…EeEe\n\nset by viem's\nsepolia chain;\nno resolver\naddress is\nhard-coded", "rep", 16)
s.node("res", 1010, 250, 230, 470, "Permissioned\nResolver\n(we own it)\n\nsetText(name,\n  key, value)\nsetAddress(name,\n  coinType, addr)\nmulticall(bytes[])\n\nname = DNS-encoded,\nnot a namehash\n\nemits TextUpdated", "rep", 15)
s.phase("ur", 3)
s.phase("res", 3)
s.link("ur", "res", "wildcard:\nsubname has no\nresolver of its\nown, so the\nparent's answers", route="h", ay=420, lab=(940, 330, "c"))

reads = [
    ("cli", "eth.<project>.manufacturers, then each\nname's pcb.rules, pcb.ratecard,\nhedera-account, agent-endpoint[web]"),
    ("des", "verifier.image (same image for the\nfree local verify), verifier\nagent-endpoint[web], verifier.price"),
    ("ver", "eth.<project>.verifier.image\n(digest written into every report)"),
    ("mfr", "its own pcb.ratecard (current block)\nand hedera-account: 402 price, payTo"),
    ("web", "every record for /m/[name];\naddresses for the timeline"),
]
for i, (k, t) in enumerate(reads):
    y = 240 + i * 115
    s.link(k, "ur", t, dashed=True, route="h", ay=y, lab=(480, y - 24, "c"))
s.badge(2, 330, 160)

# ---- name cards
s.zone(1270, 160, 820, 590, "Records on the parent's resolver (no subregistry)", "violet")
s.node("parent", 1290, 200, 780, 140,
       "<project>.eth   (parent)\nurl · description\neth.<project>.manufacturers = [\"mill.<project>.eth\",\"sim.<project>.eth\"]\neth.<project>.designers = [\"d1…\",\"d2…\",\"d3…\"]\nagent-endpoint[mcp]  (only if the HTTP MCP endpoint is built)", "rep", 15)
s.node("mill", 1290, 365, 380, 180,
       "mill.<project>.eth  (real mill)\nclass=Agent · agent-context\nagent-endpoint[web] = print URL\neth.<project>.pcb.rules\neth.<project>.pcb.ratecard\neth.<project>.hedera-account = 0.0.x\ncoinType 2147483944 = EVM address", "rep", 14)
s.node("sim", 1690, 365, 380, 180,
       "sim.<project>.eth\nthe same keys as mill\nagent-context begins with\n\"SIMULATED manufacturer (demo)\"\nits rate card is cheaper than the\nmill's; it quotes ×1.4", "rep", 14)
s.tag("sim", "SIMULATED", color="#e03131", fill="#ffe3e3")
s.phase("parent", 3, pos="tr")   # top-left would touch the zone title
s.phase("mill", 3)
s.phase("sim", 3)
s.node("vcard", 1290, 565, 380, 165,
       "verifier.<project>.eth\nclass=Agent · agent-endpoint[web]\neth.<project>.verifier.image =\nghcr.io/…@sha256:…\neth.<project>.verifier.price\ncoinType 2147483944 = signer", "rep", 14)
s.node("dcard", 1690, 565, 380, 165,
       "d1 / d2 / d3.<project>.eth\nclass=Agent\nagent-context (strategy:\nnaive / greedy / llm)\ncoinType 2147483944 = EVM address", "rep", 14)
s.phase("vcard", 3)
s.phase("dcard", 3)
s.link("res", "parent", None, route="h", ay=280, width=1)
s.link("res", "mill", None, route="h", ay=455, width=1)
s.link("res", "vcard", None, route="h", ay=650, width=1)

# ---- bottom: address -> name, optional
s.zone(20, 800, 500, 330, "Address → name, optional", "grey")
s.node("addr", 40, 845, 460, 135,
       "Address → name: resolve the listed names\nforward (coinType 2147483944) and match\nthe addresses. Unknown = \"unlisted\".\nPrintStarted counts only from a listed\nmanufacturer's coinType-296 address", "core", 15)
s.node("erc", 40, 1000, 460, 110,
       "ERC-8004 registration on Hedera testnet\n+ ENSIP-25 record\nagent-registration[<registry>][<agentId>] = \"1\"", "ext", 15, dashed=True)
s.tag("erc", "COULD", color="#868e96", fill="#f1f3f5")
s.badge(5, 520, 850)

# ---- bottom: writes and rate-card history
s.zone(540, 800, 1560, 330, "Writes and rate-card history", "violet")
s.node("writer", 570, 850, 400, 140,
       "ENS owner key (operator)\nscripts/ens-setup.ts: one multicall\nwrites every name and record (once)\nlater card change: setText(…pcb.ratecard),\npublic and dated", "core", 14)
s.phase("writer", 3, dx=28)   # right of badge 1
s.link("writer", "res", "setText /\nsetAddress", raw=[(970, 890), (1060, 890), (1060, 720)], lab=(1070, 770, "l"))
s.node("logs", 1300, 850, 330, 140,
       "TextUpdated(recordId, keyHash,\nkey, value)\ncarries the full value;\nLinked(recordId, node, name)\nmaps a name to its recordId", "rep", 14)
s.phase("logs", 3, dx=28)   # right of badge 3; top-right would touch the "client agent" label
s.link("res", "logs", "getLogs", dashed=True, raw=[(1180, 720), (1180, 940), (1300, 940)], lab=(1190, 812, "l"))
s.node("check", 1700, 840, 380, 120,
       "verify_quote check 2: the card at the\nquote's rateCardBlock hashes to\nrateCardHash AND is the current card.\nStale card → quote rejected", "req", 14)
s.node("hist", 1700, 990, 380, 110,
       "Indexer → SQLite → /m/[name]\nrate-card history page", "core", 15)
s.tag("hist", "SHOULD", color="#1971c2", fill="#d0ebff")
s.link("logs", "check", "client agent", dashed=True, route="h", ay=890, lab=(1665, 864, "c"))
s.link("logs", "hist", "indexer", dashed=True, raw=[(1630, 960), (1660, 960), (1660, 1045), (1700, 1045)], lab=(1592, 990, "l"))
s.badge(1, 570, 850)
s.badge(3, 1300, 850)
s.badge(4, 1700, 840)

s.rule(1160)
notes = [
    "1 Operators run scripts/ens-setup.ts once: one multicall on the resolver writes every name's records. Custom keys are namespaced under eth.<project>.* (ENSIP-5). The Hedera testnet coinType is 0x80000000 | 296 = 2147483944 (ENSIP-11), set explicitly",
    "2 Every reader goes through the Universal Resolver with viem (getEnsText, getEnsAddress with toCoinType(296)). Manufacturers are found only through eth.<project>.manufacturers; payTo must equal hedera-account",
    "3 The resolver's TextUpdated logs carry the full value, so the whole rate-card history is readable with getLogs. The ENS subgraph covers v1 only, so it is not used",
    "4 A manufacturer can change its card, but only publicly and dated. The client accepts a quote only if the card at rateCardBlock is the card the quote names and is still the current one",
    "5 Address → name: resolve the listed names forward and match the addresses; anything else shows as 'unlisted'. Readers trust markPrinting/markDone only from the manufacturer's coinType-296 address",
]
y = s.notes(20, 1180, notes, 16)
s.footer(y + 14, "Solid arrows = writes · Dashed arrows = live reads and log reads · Agent records follow ENSIP-26/27 (drafts): class, agent-context, agent-endpoint[...] · Name <project> is a placeholder · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: every name and record here comes from the local registry, which keeps the same record keys (eth.<project>.*) and a versioned rate-card history, so check 2 and the history page work without ENS. Diagram 11 shows phase 1.")
s.legend(y + 94, ["rep", "req", "entry", "exe", "mfr", "core", "ext"])
finish(s, "05-ens-naming-layer.excalidraw")
