from common import *
from xl2 import PHASES
s = S()
PINK, RED = "#c2255c", "#e03131"


def L(a, b, label=None, color=None, **kw):
    """s.link, optionally recolouring the arrow and its label."""
    n = len(s.els)
    e = s.link(a, b, label, **kw)
    if color:
        for el in s.els[n:]:
            el["strokeColor"] = color
    return e


def sim(key):
    s.tag(key, "SIMULATED", color=RED, fill="#ffe3e3")


s.title("<project>: System Overview (HLD)",
        "Every component on one page: who pays whom, who writes to the chain, who reads ENS. Source: HLD sections 4, 5, 7 and 12. Detail is in diagrams 01 to 09.")

# ---------------- top band: user side, SIMULATED manufacturer, machine site
s.zone(20, 130, 620, 220, "User side", "violet", "user's machine")
s.node("human", 40, 185, 170, 120, "Human\nstates the need;\nfunds the agent\nonce", "req", 17)
s.node("client", 290, 170, 330, 150, "Client agent + agent kit\nany MCP app (demo: Claude\nCode) · kit over stdio (npx)\nHedera ECDSA account\nbudget policy in the kit", "req", 16)
s.tag("client", "ASSUMED A5")

s.zone(680, 130, 460, 220, "Agents", "blue", "our host")
s.node("sim", 710, 170, 330, 105, "Manufacturer: SIMULATED\nsim.<project>.eth\n--simulate --cheat 1.4", "mfr", 17)
sim("sim")

s.zone(1180, 130, 880, 220, "Machine site", "green", "machine PC next to the mill")
s.node("mill", 1300, 170, 320, 150, "Manufacturer: real mill\nmill.<project>.eth\nx402 seller on POST /print\nexport → pcb2gcode →\nclamps → armed switch", "mfr", 16)
s.tag("mill", "ASSUMED A2")
s.phase("mill", 4)
s.node("cnc", 1720, 180, 300, 130, "Desktop CNC mill\nGRBL, G-code over USB\nisolation routing,\nsingle-sided B.Cu", "mfr", 16)
s.tag("cnc", "ASSUMED A1")
s.phase("cnc", 4)

# ---------------- chains
s.zone(20, 440, 2040, 250, "Chains: Hedera testnet and Sepolia (ENS v2)", "orange", right=True)
s.node("jb", 40, 490, 620, 170, "JobBoard contract · Hedera testnet\nholds the bounty ①, pays ④ to the smallest\npassing board, or refunds ↺\ncommit · reveal · postScore · finalize\nmarkPrinting · markDone", "chain", 17)
s.node("mirror", 720, 510, 240, 130, "Hedera mirror node\nREST: JobBoard logs,\naccounts", "chain", 16)
s.node("ens", 1020, 480, 420, 190, "ENS v2 · Sepolia\n<project>.eth: manufacturer and\ndesigner lists · mill / sim: rules,\nrate card (history in logs), endpoint,\nhedera-account · verifier: image\ndigest, price · d1–d3: strategy", "rep", 16)
s.node("fac", 1500, 510, 260, 130, "x402 facilitator\nx402.org (external)\nverify + settle HBAR", "ext", 16)
s.phase("jb", 2)
s.phase("mirror", 2)
s.phase("ens", 3, dx=50)   # clear of the dashed read arrow leaving the top at x=1050
s.phase("fac", 2, dx=-12)  # clear of the settle ② arrow entering at x=1560

# ---------------- bottom band: designers, market services
s.zone(20, 770, 300, 230, "Agents", "blue")
s.node("des", 40, 820, 260, 150, "Designer agents ×3\n(anyone can join)\nd1 naive · d2 greedy ·\nd3 llm · place → build\n→ route → verify locally", "entry", 16)
s.zone(350, 770, 1710, 230, "Market services (our host)", "yellow", right=True)
s.node("ver", 460, 820, 290, 150, "Verifier + pipeline image\nverifier.<project>.eth\nx402 seller on /verify\nkicad 10.0.8 + freerouting\npinned digest, no network", "exe", 16)
s.node("api", 800, 830, 260, 130, "API + indexer\nHono + SQLite · job\nviews, signed logs, SSE\n(never trusted)", "core", 16)
s.node("files", 1110, 830, 230, 130, "File store\n/files, /reports\ncontent-addressed\n(≤ 2 MB uploads)", "store", 16)
s.node("web", 1390, 830, 280, 130, "Website (Vercel)\njob board · timeline ·\nmoney flow · rate-card\nhistory · /kit", "core", 16)

# ---------------- arrows: top band
s.link("human", "client", "need +\nbudget", lab=(250, 205, "c"))
L("client", "sim", "✗ REFUSED", color=RED, dashed=True, route="h", ay=215, lab=(665, 190, "c"))
L("client", "mill", "② x402: quote → verify → pay", color=PINK, width=3, route="h", ay=300, lab=(960, 306, "c"))
s.link("mill", "cnc", "G-code\n(armed)", route="h", ay=245, lab=(1670, 200, "c"))

# client <-> JobBoard
L("client", "jb", "① postJob\n+ bounty", color=PINK, width=3, route="v", ax=330, lab=(340, 343, "l"))
L("jb", "client", "↺ refund\nif no pass", color=PINK, dashed=True, route="v", ax=470, lab=(480, 343, "l"))

# mill -> JobBoard and facilitator
s.link("mill", "jb", "markPrinting / markDone", raw=[(1330, 320), (1330, 375), (630, 375), (630, 484)], lab=(1190, 381, "c"))
L("mill", "fac", "settle ②", color=PINK, route="v", ax=1560, lab=(1570, 395, "l"))

# ENS reads (dashed)
s.link("ens", "client", "read lists, rules, rate cards", dashed=True, raw=[(1050, 474), (1050, 410), (590, 410), (590, 326)], lab=(700, 414, "l"))
s.link("ens", "mill", "read own\nrate card", dashed=True, route="v", ax=1400, lab=(1410, 395, "l"))
s.link("ens", "web", "read live", dashed=True, route="v", ax=1410, lab=(1420, 712, "l"))
s.link("ens", "ver", None, dashed=True, raw=[(1060, 676), (1060, 735), (720, 735), (720, 814)])
s.link("ens", "des", "image digest,\nagent records", dashed=True, raw=[(1060, 676), (1060, 735), (280, 735), (280, 814)], lab=(1070, 742, "l"))

# designers, verifier <-> JobBoard
s.link("des", "jb", "commit /\nreveal", route="v", ax=120, lab=(130, 698, "l"))
L("jb", "des", "④ bounty", color=PINK, width=3, route="v", ax=200, lab=(160, 742, "l"))
s.link("ver", "jb", "postScore", route="v", ax=520, lab=(530, 698, "l"))
L("des", "ver", "③ x402\nfee", color=PINK, width=3, route="h", ay=870, lab=(405, 828, "c"))
L("ver", "fac", "settle ③", color=PINK, raw=[(600, 976), (600, 1025), (1720, 1025), (1720, 646)], lab=(1140, 1030, "c"))

# indexer path
s.link("jb", "mirror", "events", dashed=True, route="h", ay=575)
s.link("mirror", "api", "polled every 3 s", dashed=True, route="v", ax=880, lab=(890, 700, "l"))
s.link("ver", "api", "signed\nreport", route="h", ay=900, lab=(775, 858, "c"))
s.link("api", "files", None, double=True, route="h", ay=895)
s.link("api", "web", "SSE", raw=[(1000, 966), (1000, 988), (1520, 988), (1520, 966)], lab=(1200, 967, "c"))

notes = [
 "① Client agent → JobBoard: postJob is payable; the bounty is held by the contract. ↺ If nothing passes by scoreDl, refund() returns it to the client",
 "③ Designer → verifier: x402 fee on POST /verify for each official check (local checks are free). The verifier posts the score on chain and stores the signed report",
 "④ JobBoard → winning designer: after scoreDl, finalize() pays the smallest passing board (ties: earlier reveal)",
 "② Client → real mill: x402 on POST /print, paid only after the quote equals the mill's ENS rate card × the report features. The mill then calls markPrinting and markDone",
 "✗ The SIMULATED manufacturer quotes the cheapest price but 1.4× its own published rate card, so the client agent refuses it and logs a signed refusal",
 "ENS is read live by everyone (nothing hard-coded). Agents also upload and fetch files through the API (not drawn); the API is never trusted: every hash is checked against the chain",
]
s.rule(1065)
y = s.notes(20, 1085, notes, 16)
s.footer(y + 14, "Solid = request / control path · Dashed = reads, events · Pink = money (①②③④↺) · Red dashed = refusal · ASSUMED A# = HLD §2.3 assumption · SIMULATED = our demo cheater, labelled everywhere · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: JobBoard = local job board, x402 ② ③ = local ledger (no facilitator, no mirror node), ENS = local registry; the honest manufacturer already quotes and gets paid, but its print is simulated until PHASE 4. Diagram 11 shows phase 1.")
s.legend(y + 94, ["req", "entry", "core", "exe", "store"])
s.legend(y + 126, ["chain", "rep", "mfr", "ext"])
finish(s, "00-system-overview.excalidraw")
