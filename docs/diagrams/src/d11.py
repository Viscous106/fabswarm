from common import *
s = S()
PINK, RED = "#c2255c", "#e03131"
PH = {2: ("#e8590c", "#fff4e6"), 3: ("#6741d9", "#f3f0ff"), 4: ("#099268", "#e6fcf5")}


def L(a, b, label=None, color=None, **kw):
    """s.link, optionally recolouring the arrow and its label."""
    n = len(s.els)
    e = s.link(a, b, label, **kw)
    if color:
        for el in s.els[n:]:
            el["strokeColor"] = color
    return e


def phase(key, n, text=None, pos="tr"):
    s.tag(key, text or f"PHASE {n}", color=PH[n][0], fill=PH[n][1], pos=pos)


s.title("Phase 1: the Basic App, No Chain",
        "The whole cycle runs off-chain: local job board, local ledger, local registry, all in one API process. Sources: HLD §1.1 (build phases) and the phase 1 plan (2026-12-01).")

# ---------------- row 1: client side, manufacturers, 402 flow
s.zone(20, 130, 800, 420, "Client side", "violet", "user's machine")
s.node("client", 40, 180, 240, 160, "Client agent\nClaude Code\n(any MCP app)\nasked by the kit\nabove the budget", "req", 16)
s.node("kit", 330, 180, 470, 350,
       "Agent kit · @fabswarm/agent-kit\nMCP server over stdio · local adapters\n\nBudgetGuard: per board · per day ·\nalready paid · bounty\n\n"
       "client: postJob · getQuotes · payAndPrint ·\njobStatus · printStatus · doctor · budgetStatus\n\n"
       "designer: list_open_jobs · get_job ·\ncommit_layout · reveal_layout ·\nrequest_verification\n\n\"Never pay an unverified quote.\"", "entry", 15)
s.link("client", "kit", "MCP\nstdio", route="h", ay=260, lab=(305, 214, "c"))

s.zone(940, 130, 390, 420, "Manufacturers", "green")
s.node("sim", 960, 180, 350, 160, "sim.fabswarm.eth · :8792\ncheat 1.4: a cheaper card,\nthen charges ×1.4\nPOST /print → 402 quote\nidempotent paid print\nexport gerbers", "mfr", 15, dashed=True)
s.tag("sim", "SIMULATED", color=RED, fill="#ffe3e3")
s.node("mill", 960, 370, 350, 160, "mill.fabswarm.eth · :8791\nhonest (cheat 1)\nsimulate in phase 1\nPOST /print → 402 quote\nidempotent paid print\nexport gerbers → markDone", "mfr", 15)
phase("mill", 4, "real machine: PHASE 4")

L("kit", "sim", "✗ REFUSED\nAMOUNT", color=RED, dashed=True, route="h", ay=260, lab=(880, 214, "c"))
L("kit", "mill", "② pay\n(ledger tx)", color=PINK, width=3, route="h", ay=450, lab=(880, 404, "c"))

s.node("p402", 1370, 180, 1010, 350,
       "402 flow · same header names as x402 v2 · core requirePayment(), used by POST /print and POST /verify\n\n"
       "1  unpaid request → 402 + PAYMENT-REQUIRED: base64 JSON { x402Version: 2, accepts: [QuoteRequirements], resource: { url } }\n"
       "2  pay on the local ledger, retry with PAYMENT-SIGNATURE: base64 JSON { paymentRef }\n"
       "3  valid → 200 + PAYMENT-RESPONSE: base64 JSON { success, transactionId } · invalid → a fresh 402\n\n"
       "QuoteRequirements: scheme \"exact\" · network \"local\" · asset \"HBAR\" · amount (tinybars) · payTo · extra\n"
       "extra: jobId, layoutHash, reportHash, rateCardHash, rateCardBlock, breakdown (no time, no randomness)\n\n"
       "payAndPrint: always a fresh 402 → verifyQuote → BudgetGuard.check → pay → retry → record\n"
       "card changed before the paid retry → fresh 402 · same paymentRef → same 200\n"
       "a different second payment → 409 ALREADY_PAID · job not finalized → 409 JOB_NOT_FINALIZED", "money", 15)

# ---------------- row 2: API service, packages/core, swaps later
s.zone(20, 600, 1250, 440, "API :8787 · Hono + node:sqlite", "yellow")
s.node("logs", 40, 650, 380, 170, "POST /logs/quote\nsigned refusal / acceptance log\nsignature = signMessage(hashJson(body))\nverifyMessage, else 401 BAD_SIGNATURE\n→ a QuoteLog event", "core", 15)
s.node("ledger", 460, 650, 360, 170, "LocalLedger\naccounts: tinybar balances\nescrow account escrow:job:<id>\ntransfer → txId \"L-<n>\"\n+ a Payment event\nPOST /ledger/transfer", "money", 15)
phase("ledger", 2, "swap: PHASE 2")
s.node("reg", 860, 650, 390, 170, "LocalRegistry · versioned history\nseeded from registry.seed.json\nsame keys as ENS:\neth.fabswarm.manufacturers · eth.fabswarm.pcb.rules\neth.fabswarm.pcb.ratecard\neth.fabswarm.hedera-account\nagent-endpoint[web] · eth.fabswarm.verifier.price", "core", 14)
phase("reg", 3, "swap: PHASE 3", pos="tl")
s.node("files", 40, 850, 380, 150, "File store · /files\ncontent-addressed (hashBytes)\n≤ 2,000,000 bytes, else 413\ndrafts, rules, layouts,\nreports, fab files", "store", 15)
s.node("jb", 460, 850, 360, 150, "LocalJobBoard\npostJob · commit · reveal · postScore\nfinalize · refund · markPrinting\nmarkDone · state from now() + flags\nBoardError → 409 {code}", "core", 14)
phase("jb", 2, "swap: PHASE 2")
s.node("ev", 860, 850, 390, 150, "events (seq) + SSE\nJobPosted · Committed · Revealed · Scored\nFinalized · Refunded · PrintStarted\nPrintDone · Payment · QuoteLog\nGET /events · GET /events/stream", "core", 14)

s.node("core", 1310, 600, 440, 440,
       "packages/core · @fabswarm/core\nlinked into every service and the kit\n\ncanonical JSON + keccak256\n(hashJson, hashBytes)\n"
       "schemas: Draft · Rules · Report · RateCard\nprice() · mergeRules() · verifyQuote()\ncommitment(): ABI-encoded, keccak256\n402 codec: HEADERS, encode/decodeHeader\n\n"
       "ports (app code depends only on these):\nJobBoardPort\nPaymentsPort / PaymentVerifierPort\nRegistryPort\n\n"
       "local adapters:\nHttpJobBoard · HttpRegistry\nLedgerPayments · LedgerVerifier", "core", 15)

s.zone(1790, 600, 590, 440, "Swaps later", "grey", "same ports")
SW = [("sw2a", 2, "JobBoardPort → Hedera JobBoard contract\nHederaJobBoard · same functions and error names", "chain"),
      ("sw2b", 2, "PaymentsPort → x402 on Hedera\nX402Payments / X402Verifier (@x402/hedera)", "chain"),
      ("sw3", 3, "RegistryPort → ENS v2 on Sepolia\nEnsRegistry · block = Sepolia block of TextUpdated", "rep"),
      ("sw4", 4, "Manufacturer fabrication driver → real mill\npcb2gcode + GRBL", "mfr")]
for i, (k, n, t, kind) in enumerate(SW):
    y = 652 + i * 95
    s.node(k, 1810, y, 550, 72, t, kind, 15)
    phase(k, n)
    if n != 4:
        s.link("core", k, None, dashed=True, route="h", ay=y + 36)

# kit and manufacturers -> API
L("kit", "ledger", "① postJob: bounty\nclient → escrow:job:<id>", color=PINK, width=3, route="v", ax=620, lab=(630, 556, "l"))
s.link("kit", "logs", "signed\nQuoteLog", route="v", ax=395, lab=(405, 556, "l"))
s.link("mill", "reg", "reads its current\nrate card + block", dashed=True, route="v", ax=1210, lab=(1220, 556, "l"))
s.link("mill", "jb", "markPrinting / markDone", raw=[(980, 536), (980, 590), (840, 590), (840, 925), (826, 925)], lab=(990, 562, "l"))

# ---------------- row 3: designers, verifier, pipeline, website
s.zone(20, 1100, 740, 340, "Designer agents", "blue")
s.node("d1", 40, 1150, 190, 120, "d1.fabswarm.eth\nnaive\ngrid placement", "entry", 15)
s.node("d2", 250, 1150, 190, 120, "d2.fabswarm.eth\ngreedy\nshelf-pack, gap\ngrows until routed", "entry", 15)
s.node("d3", 460, 1150, 190, 120, "d3.fabswarm.eth\nllm\nplacement JSON\nfrom the model", "entry", 15)
s.node("run", 40, 1295, 420, 125, "Designer runners (@fabswarm/designers)\npoll listOpenJobs every 5 s · designOnce\n→ commit before commitDl → reveal\n→ request_verification\n(the kit's designer functions)", "entry", 14)
s.node("llm", 480, 1295, 260, 125, "LLM endpoint\nOpenAI-compatible\n/chat/completions\nexternal · d3 only", "ext", 15)
s.link("d3", "llm", None, route="v", ax=565)

s.zone(780, 1100, 490, 340, "Verifier service", "green")
s.node("ver", 800, 1150, 450, 240, "Verifier · :8788 · verifier.fabswarm.eth\npaid POST /verify {jobId, designer}\n402 flow, price = eth.fabswarm.verifier.price\nloads the reveal (else 409 NOT_REVEALED)\nfetches layout, draft, rules by hash\nruns pipeline verify\nstores the report via POST /files\npostScore(pass, areaMm2, reportHash)", "exe", 15)

s.zone(1290, 1100, 480, 340, "Pipeline image", "green")
s.node("pipe", 1310, 1150, 440, 240, "fabswarm-pipeline:dev\nkicad/kicad:10.0.8\n+ freerouting-cli 2.6.0\n\npython3 -m pcbpipe\nplace · build · route · verify · export\n\nrun with --network none\n(--cpus 2 --memory 2g)", "exe", 16)

s.zone(1790, 1100, 590, 340, "Website", "yellow")
s.node("web", 1810, 1150, 550, 240, "Website · Next.js · :3000\n\n/  job board\n/jobs/[id]  timeline, each step with its proof\n/flow  Payment rows + red \"REFUSED, no payment\"\n/m/[name]  rules, rate card, rate-card history\n/kit\n\nSIMULATED badge from agent-context", "core", 15)

# row 3 -> API
s.link("d1", "files", "upload\nlayout", route="v", ax=215, lab=(225, 1048, "l"))
L("jb", "d3", "④ finalize:\nescrow → winner", color=PINK, width=3, route="v", ax=530, lab=(400, 1048, "l"))
s.link("d3", "jb", "commit /\nreveal", route="v", ax=620, lab=(630, 1048, "l"))
s.link("ver", "jb", "postScore", raw=[(1000, 1144), (1000, 1070), (780, 1070), (780, 1006)], lab=(800, 1046, "l"))
s.link("ev", "web", "SSE + GET /jobs, /ledger, /registry, /files", dashed=True,
       raw=[(1200, 1006), (1200, 1075), (2085, 1075), (2085, 1144)], lab=(1340, 1052, "l"))
L("d3", "ver", "③ fee\n(ledger tx)", color=PINK, width=3, route="h", ay=1210, lab=(705, 1162, "c"))
s.link("ver", "pipe", None, route="h", ay=1270)
s.link("run", "pipe", "designers: runPipeline place · build · route · verify (local), --network none", dashed=True,
       raw=[(250, 1426), (250, 1470), (1530, 1470), (1530, 1396)], lab=(270, 1474, "l"))

notes = [
 "1 Everything in phase 1 is off-chain. One API process (:8787, Hono + node:sqlite) runs the local job board, the local ledger, the local registry, the file store and the event log.",
 "2 Same data shapes as the final build: canonical JSON + keccak256 hashes, ABI-encoded commitments, tinybar integers, ENS-style record keys, 402-shaped quotes, versioned rate-card history.",
 "   So phases 2 (Hedera) and 3 (ENS) are adapter swaps, not rewrites (right panel).",
 "3 App code depends only on the ports in packages/core. Only adapter files may import chain libraries; none are imported in phase 1 (viem only for keccak256, encodeAbiParameters, privateKeyToAccount).",
 "4 Money ①–④ are LocalLedger transfers (txId \"L-<n>\" + a Payment event): ① bounty client → escrow:job:<id> at postJob · ② client → mill after verifyQuote passes ·",
 "   ③ designer → verifier for each POST /verify · ④ escrow → the smallest passing board at finalize (equal area: the earlier reveal wins).",
 "5 ✗ The sim quotes 1.4 × its own rate card, so verifyQuote fails AMOUNT: the kit makes no transfer and posts a signed QuoteLog to POST /logs/quote. /flow shows the refusal.",
 "6 Milestone M1 (W1–W5, H1–H3): a job can be posted, committed, revealed and scored by hand with curl, and the pipeline builds and routes a 3-part board.",
 "7 Milestone M2 (all tasks): the e2e test passes, and the website shows a full cycle with the refusal.",
]
s.rule(1520)
y = s.notes(20, 1540, notes, 16)
s.footer(y + 14, "Solid = calls · Dashed = reads, events, pipeline runs, later swaps · Pink = money on the local ledger (①②③④) · Red dashed = refusal · Ports are set by env · PHASE n = HLD §1.1 build phase · SIMULATED = our demo cheater")
s.legend(y + 50, ["req", "entry", "core", "exe", "store"])
s.legend(y + 82, ["money", "mfr", "chain", "rep", "ext"])
finish(s, "11-phase1-basic-app.excalidraw")
