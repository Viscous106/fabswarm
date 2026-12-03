from common import *
from xl2 import PHASES
s = S()
GREEN, RED, PINK = "#2f9e44", "#e03131", "#c2255c"
def bdg(label, cx, cy, id):
    s.box(cx - 19, cy - 19, 38, 38, label, "#ffc9c9", "#e03131", size=15, shape="ellipse", id=id)
def verdict(key, x, y, w, h, label, fill, stroke, size=16):
    s.nodes[key] = s.box(x, y, w, h, label, fill, stroke, size=size, id=key)
    s.nodes[key]["strokeWidth"] = 4
def col(e, c):
    e["strokeColor"] = c
    return e

s.title("Quote Check: the Cheater Is Caught (HLD)",
        "Both manufacturers answer an unpaid POST /print with an x402 402. The client agent recomputes each price from the ENS rate card and the signed board report. "
        "Numbers are the HLD 9.4 example. Sections 6.6, 9.4.")

# client + human
s.node("client", 40, 225, 240, 735, "Client agent\nany LLM + agent kit\n(demo app:\nClaude Code, A5)\n\nget_quotes(jobId)\nunpaid POST /print\n{jobId} to each\nmanufacturer's ENS\nagent-endpoint[web]\n\nnames come from\neth.<project>\n.manufacturers", "req", 15)
s.tag("client", "ASSUMED A5")
s.node("human", 40, 1070, 240, 105, "Human\nasked when nothing\nvalid is within budget", "req", 15)
s.link("client", "human", "nothing valid\nwithin budget", route="v", lab=(172, 990, "l"))

# ---------------- lane 1: real mill ----------------
s.zone(330, 130, 1885, 310, "Real mill: mill.<project>.eth", "green")
NY, NH = 225, 190
s.node("mill", 400, NY, 240, NH, "Manufacturer:\nreal mill\nmill.<project>.eth\n\nx402 seller on\nPOST /print; price\nfrom its own ENS\nrate card", "mfr", 15)
s.tag("mill", "ASSUMED A1")
s.phase("mill", 4)
s.node("q1", 680, NY, 400, NH, "402 Payment Required\namount = 67 640 000 tinybars\n  (0.6764 HBAR, example)\npayTo = 0.0.x (the mill)\nextra (deterministic): {jobId, layoutHash,\n  reportHash, rateCardHash,\n  rateCardBlock, breakdown}", "money", 14)
s.node("r1", 1115, NY, 450, NH, "verify_quote, check 3: recompute\nmill card: base 0.50, perCm2 0.02, perHole 0.001\nboard (signed report): 812 mm², 14 holes, 1 layer\nexpected = 0.50 + 0.1624 + 0.014 + 0\n         = 0.6764 HBAR\nquoted 0.6764 = expected  ✓", "entry", 14)
verdict("ok", 1600, NY, 280, NH, "✓  ALL 5 CHECKS PASS\n\nquote = its own\nrate card × board\nwithin budget\n→ pay_and_print", "#b2f2bb", GREEN, 17)
s.node("guard", 1915, NY, 280, NH, "Kit guard before paying\nonBeforePaymentCreation\naborts if: the quote was\nnot verified this session;\nthe job is already paid;\nthe budget would be\nexceeded (per board, per day)", "entry", 14)
col(s.link("client", "mill", "POST /print\n(unpaid)", ay=300, lab=(340, 255, "c")), GREEN)
col(s.link("mill", "q1", "402", ay=320, lab=(660, 296, "c")), GREEN)
col(s.link("q1", "r1"), GREEN)
col(s.link("r1", "ok"), GREEN)
col(s.link("ok", "guard"), GREEN)
pay = s.link("guard", "mill", "② pay_and_print: POST /print + PAYMENT-SIGNATURE (x402, example 0.6764 HBAR); the facilitator settles; 200 + PAYMENT-RESPONSE; the mill calls markPrinting(jobId, txId)",
             raw=[(2055, NY), (2055, 192), (520, 192), (520, NY)], lab=(1290, 166, "c"), width=3)
col(pay, PINK)

# ---------------- middle: what the checks use ----------------
MY, MH = 500, 160
s.node("ens", 400, MY, 530, MH, "ENS v2 on Sepolia: each manufacturer's\neth.<project>.pcb.ratecard (read live)\ncard at rateCardBlock, from the resolver's TextUpdated logs,\nmust hash to rateCardHash AND be the current card\n(a card switched before or after the quote is rejected)", "rep", 14)
s.phase("ens", 3)
s.node("price", 965, MY, 520, MH, "price(rateCard, features), all in tinybars (9.4)\nprice = base + ceil(areaMm2 · perCm2 / 100)\n   + holes · perHole + (layers − 1) · perExtraLayer\nceil in integers: (areaMm2 · perCm2 + 99) / 100\nfeatures come from the winner's signed report", "core", 14)
s.node("chk", 1520, MY, 675, MH, "verify_quote(): every check must pass\n1 layoutHash, reportHash = the winner's on-chain values; re-hash the report\n2 the rate card at rateCardBlock hashes to rateCardHash and is current\n3 amount == price(rateCard, features)\n4 payTo == ENS eth.<project>.hedera-account\n5 the job rules satisfy the manufacturer's rules", "entry", 14)
s.link("ens", "q1", "rate card\n@ rateCardBlock", dashed=True, route="v", ax=800, lab=(812, 448, "l"))
s.link("price", "r1", "price()", dashed=True, route="v", ax=1300, lab=(1312, 458, "l"))
s.link("chk", "ok", "checks 1–5", dashed=True, route="v", ax=1740, lab=(1752, 458, "l"))

# ---------------- lane 2: SIMULATED cheater ----------------
s.zone(330, 720, 1885, 310, "SIMULATED: sim.<project>.eth (cheat mode)", "red")
SY = 790
s.node("sim", 400, SY, 240, NH, "Manufacturer\nsim.<project>.eth\n--simulate --cheat 1.4\n\npublishes a CHEAPER\nrate card than the\nmill, then charges\n×1.4", "mfr", 15, dashed=True)
s.tag("sim", "SIMULATED", color=RED, fill="#ffe3e3")
s.node("q2", 680, SY, 400, NH, "402 Payment Required\namount = 54 348 000 tinybars\n  (0.54348 HBAR, example)\npayTo = 0.0.x (sim)\nextra (deterministic): {jobId, layoutHash,\n  reportHash, rateCardHash,\n  rateCardBlock, breakdown}", "money", 14)
s.tag("q2", "CHEAPEST QUOTE", color=RED, fill="#ffe3e3")
s.node("r2", 1115, SY, 450, NH, "verify_quote, check 3: recompute\nsim card: base 0.30, perCm2 0.01, perHole 0.0005\nboard (signed report): 812 mm², 14 holes, 1 layer\nexpected = 0.30 + 0.0812 + 0.007 + 0\n         = 0.3882 HBAR\nquoted 0.54348 = 0.3882 × 1.4  ✗", "entry", 14)
verdict("no", 1600, SY, 280, NH, "✗  REFUSED\n\nthe CHEAPEST quote,\nbut not its own\nrate card × board.\nA pick-the-cheapest\nagent would pay it", "#ffc9c9", RED, 16)
s.node("log", 1915, SY, 280, NH, "Signed refusal log\nPOST /logs/quote\n(agent-signed, EIP-191)\n\nshown to the human\n\nno payment is made", "core", 15)
col(s.link("client", "sim", "POST /print\n(unpaid)", ay=865, lab=(340, 820, "c")), RED)
col(s.link("sim", "q2", "402", ay=885, lab=(660, 861, "c")), RED)
col(s.link("q2", "r2"), RED)
col(s.link("r2", "no"), RED)
col(s.link("no", "log"), RED)
s.link("ens", "q2", "rate card @ rateCardBlock", dashed=True, route="v", ax=800, lab=(812, 672, "l"))
s.link("price", "r2", "price()", dashed=True, route="v", ax=1300, lab=(1312, 672, "l"))
s.link("chk", "no", "check 3 fails", dashed=True, route="v", ax=1740, lab=(1752, 672, "l"))

# ---------------- badges ----------------
B = {"1": [(300, 300), (300, 865)], "2": [(680, 225), (680, SY)],
     "3": [(1115, 225), (1115, SY)], "4": [(1600, 225), (1600, SY)], "5": [(1915, 225), (1915, SY)], "6": [(40, 1070)]}
for lab, pts in B.items():
    for i, (cx, cy) in enumerate(pts):
        bdg(lab, cx, cy, f"badge{lab}{'ab'[i]}")

notes = [
 "1 get_quotes(jobId) sends an unpaid POST /print {jobId} to every manufacturer listed in ENS (agent-endpoint[web])",
 "2 Each replies 402 with amount (tinybars), payTo (0.0.x) and a deterministic extra: jobId, layoutHash, reportHash, rateCardHash, rateCardBlock, breakdown",
 "3 verify_quote runs checks 1–5. Check 3 recomputes the price from the ENS card at rateCardBlock (TextUpdated logs, must be current) and the report's features",
 "4 Mill: the quote equals its card (0.6764). SIMULATED: its card says 0.3882, it quoted 0.54348 (×1.4), so check 3 fails although it is the cheapest quote",
 "5 Mill: the kit guard passes and pay_and_print pays ② over x402. SIMULATED: the agent refuses, posts a signed refusal log and shows it to the human",
 "6 If no quote is both valid and within budget (askHumanAbove = maxPerBoard), the agent asks the human instead of paying",
]
s.rule(1215)
y = s.notes(20, 1235, notes, 16)
s.footer(y + 14, "Amounts are the HLD 9.4 example, chosen so the cheater is the cheapest; 1 HBAR = 100 000 000 tinybars; currency HBAR (ASSUMED A7) · Green = honest path, red = cheater, pink = payment · Solid = request path, dashed = reads · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: rate cards and their history come from the local registry and ② moves on the local ledger (same 402-shaped quotes, same checks); the honest manufacturer quotes and is paid the same way, only its print is simulated until PHASE 4.")
s.legend(y + 94, ["req", "mfr", "money", "entry", "core", "rep"])
finish(s, "03-quote-check-cheater-caught.excalidraw")
