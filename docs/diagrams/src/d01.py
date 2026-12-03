from common import *
from xl2 import PHASES
from xl2 import KIND
s = S()
PINK, RED = "#c2255c", "#e03131"
X0, PITCH, NW = 200, 240, 220      # column grid
LH, NH = 130, 104                  # lane height, node height


def L(a, b, label=None, color=None, **kw):
    n = len(s.els)
    e = s.link(a, b, label, **kw)
    if color:
        for el in s.els[n:]:
            el["strokeColor"] = color
    return e


def colx(c):
    return X0 + (c - 1) * PITCH


class Tier:
    def __init__(self, top, title, lanes, phases):
        self.top, self.lanes = top, lanes
        s.text(20, top, title, 24)
        ztop = top + 44
        self.y0 = ztop + 44
        bottom = self.y0 + LH * len(lanes)
        for (name, a, b, color) in phases:
            s.zone(colx(a) - 8, ztop, (b - a) * PITCH + NW + 16, bottom - ztop + 8, name, color)
        for i, (name, kind) in enumerate(lanes):
            y = self.y0 + i * LH
            s.text(24, y + LH / 2 - 22, name, 17, KIND[kind][1])
            if i:
                s.line((20, y), (colx(8) + NW + 10, y), "#dee2e6")
        self.bottom = bottom + 8

    def node(self, key, lane, col, text, kind, step=None, span=1, dashed=False, size=14):
        x = colx(col)
        y = self.y0 + lane * LH + (LH - NH) / 2
        n = s.node(key, x, y, NW + (span - 1) * PITCH, NH, text, kind, size, dashed=dashed)
        if step is not None:
            s.badge(step, x - 2, y + 2)
        return n


s.title("<project>: One Job, End to End (HLD)",
        "The full cycle in order, HLD sections 6.2 to 6.7. Lanes are actors, columns are steps; red circles are step numbers. HBAR amounts are the HLD 9.4 example, not measured.")

# ======================= Part A: post, design, verify, award
A = Tier(120, "Part A: post the job, design, verify, award the bounty",
         [("ENS (Sepolia)", "rep"), ("Client agent", "req"), ("JobBoard\n(Hedera)", "chain"),
          ("Designer\nagents d1–d3", "entry"), ("Verifier", "exe")],
         [("Post", 1, 2, "violet"), ("Design", 3, 5, "blue"), ("Verify", 6, 7, "green"), ("Award", 8, 8, "orange")])
A.node("a_ens1", 0, 1, "<project>.eth: list of\nmanufacturers + each\nname's rules", "rep")
A.node("a_cl1", 1, 1, "Draft from the need\n(pinned footprint library)\njob rules = strictest of\nmfr rules + draft limits", "req", 1)
A.node("a_cl2", 1, 2, "POST /files (draft, rules)\npostJob(draftHash,\nrulesHash, commitDl,\nrevealDl, scoreDl)", "req", 2)
A.node("a_jb2", 2, 2, "JobPosted\nholds the bounty ①\nstate: Commit", "chain")
A.node("a_d3", 3, 3, "list_open_jobs · fetch\ndraft + rules, check hashes\nplace → build → route →\nverify locally (free)", "entry", 3)
A.node("a_d4", 3, 4, "commit(hash(jobId,\ndesigner, layoutHash,\nsalt)) before commitDl", "entry", 4)
A.node("a_jb4", 2, 4, "Committed\nonce per designer", "chain")
A.node("a_d5", 3, 5, "after commitDl:\nPOST /files (layout)\nreveal(layoutHash, salt)\nbefore revealDl", "entry", 5)
A.node("a_jb5", 2, 5, "Revealed\nmust match the commit\nstate: Reveal", "chain")
A.node("a_ens6", 0, 6, "verifier.<project>.eth:\npipeline image digest", "rep")
A.node("a_v6", 4, 6, "check inputs vs chain ·\nneutralise the upload ·\nparts, geometry, nets,\nDRC, outline, layers", "exe", 6)
A.node("a_v7", 4, 7, "measure features ·\ncanonical report ·\nsign · store at\n/reports/<hash>", "exe", 7)
A.node("a_jb7", 2, 7, "postScore(pass,\nareaMm2, reportHash)\nbefore scoreDl\nstate: Scoring", "chain", 8)
A.node("a_jb8", 2, 8, "after scoreDl: finalize()\nsmallest passing area\nwins (tie: earlier reveal)\nstate: Finalized", "chain", 9)
A.node("a_d8", 3, 8, "Winning designer\nreceives the bounty ④", "money")
A.node("a_cl8", 1, 8, "↺ refund() to the\nclient if nothing\npassed (Refunded)", "money", dashed=True)
for k, p in (("a_ens1", 3), ("a_jb2", 2), ("a_jb4", 2), ("a_jb5", 2), ("a_ens6", 3), ("a_jb7", 2), ("a_jb8", 2)):
    s.phase(k, p, dx=28)   # right of the step badge that sits on the top-left corner

s.link("a_ens1", "a_cl1", "read live", dashed=True, route="v")
s.link("a_cl1", "a_cl2")
L("a_cl2", "a_jb2", "① bounty", color=PINK, width=3, route="v")
s.link("a_jb2", "a_d3", "open job", dashed=True, route="hv", lab=(colx(3) + 30, A.y0 + 2 * LH + LH / 2 - 24, "c"))
s.link("a_d3", "a_d4", None)
s.link("a_d4", "a_jb4", "commit", route="v")
s.link("a_d4", "a_d5", None)
s.link("a_d5", "a_jb5", "reveal", route="v")
L("a_d5", "a_v6", "③ x402 fee\nPOST /verify", color=PINK, width=3, route="vh", ax=colx(5) + 110,
  lab=(colx(5) + 120, A.y0 + 4 * LH + 8, "l"))
s.link("a_ens6", "a_v6", "image digest", dashed=True, route="v", ax=colx(6) + 160, lab=(colx(6) + 40, A.y0 + 2 * LH + 50, "l"))
s.link("a_v6", "a_v7", None)
s.link("a_v7", "a_jb7", "postScore", route="v", lab=(colx(7) + 120, A.y0 + 3 * LH + 52, "l"))
s.link("a_jb7", "a_jb8", None)
L("a_jb8", "a_d8", "④ bounty", color=PINK, width=3, route="v")
L("a_jb8", "a_cl8", "↺ no pass", color=PINK, dashed=True, route="v")

# ======================= Part B: buy and make
B = Tier(A.bottom + 40, "Part B: buy the print (quote, check, refuse or pay) and make the board",
         [("ENS (Sepolia)", "rep"), ("Client agent", "req"), ("SIMULATED\nmanufacturer", "mfr"),
          ("Real mill\nmanufacturer", "mfr"), ("JobBoard\n(Hedera)", "chain")],
         [("Buy", 1, 5, "red"), ("Make (machine PC, ASSUMED A1/A2)", 6, 8, "green")])
B.node("b_cl1", 1, 1, "get_quotes(jobId): unpaid POST /print\nto each listed manufacturer's\nagent-endpoint[web]", "req", 10, span=2)
B.node("b_s1", 2, 1, "402 · amount 0.54348\nHBAR (example):\nthe cheapest on offer", "mfr")
s.tag("b_s1", "SIMULATED", color=RED, fill="#ffe3e3")
B.node("b_m2", 3, 2, "402 · amount 0.6764\nHBAR (example) · payTo\nextra: hashes, rateCard\nBlock, breakdown", "mfr")
B.node("b_ens3", 0, 3, "rate card at\nrateCardBlock (TextUpdated\nlogs) + current card ·\nhedera-account", "rep")
B.node("b_cl3", 1, 3, "verify_quote: hashes =\nwinner on chain · card is\ncurrent · amount == price\n(card, features) · payTo", "req", 11)
B.node("b_cl4", 1, 4, "SIM: expected 0.3882\n≠ 0.54348 → ✗ REFUSE\nsigned log to the API,\nshown to the human", "req", 12)
B.node("b_s4", 2, 4, "✗ refused, not paid", "mfr")
s.tag("b_s4", "SIMULATED", color=RED, fill="#ffe3e3")
B.node("b_cl5", 1, 5, "MILL: expected 0.6764\n= quote ✓, within budget\n→ pay_and_print ②", "req", 13)
B.node("b_m5", 3, 5, "POST /print + payment\nsignature · facilitator\nverify + settle →\ntransactionId", "mfr")
B.node("b_m6", 3, 6, "markPrinting(jobId,\npaymentTxId)", "mfr", 14)
B.node("b_jb6", 4, 6, "PrintStarted\nstate: Printing", "chain")
B.node("b_m7", 3, 7, "Gerbers → pcb2gcode →\nclamps (bed, Z floor,\nfeed caps, dry run) →\narmed → mill (GRBL)", "mfr", 15)
B.node("b_m8", 3, 8, "webcam photo, stored\nby hash · markDone\n(jobId, photoHash)", "mfr", 16)
B.node("b_jb8", 4, 8, "PrintDone\nstate: Done", "chain")
for k, p in (("b_ens3", 3), ("b_m5", 2), ("b_jb6", 2), ("b_m7", 4), ("b_jb8", 2)):
    s.phase(k, p, dx=28)

s.link("b_cl1", "b_s1", None, route="v", ax=colx(1) + 110)
s.link("b_cl1", "b_m2", None, route="v", ax=colx(2) + 110)
s.link("b_s1", "b_cl3", "402 quote", dashed=True, route="hv", bx=colx(3) + 60,
       lab=(colx(2) + 190, B.y0 + 2 * LH + LH / 2 - 24, "c"))
s.link("b_m2", "b_cl3", "402 quote", dashed=True, route="hv", bx=colx(3) + 160,
       lab=(colx(3) + 30, B.y0 + 3 * LH + LH / 2 - 24, "c"))
s.link("b_ens3", "b_cl3", "read", dashed=True, route="v")
s.link("b_cl3", "b_cl4", None)
s.link("b_cl4", "b_cl5", None)
L("b_cl4", "b_s4", "✗", color=RED, dashed=True, route="v")
L("b_cl5", "b_m5", "② x402", color=PINK, width=3, route="v", lab=(colx(5) + 120, B.y0 + 2 * LH + 30, "l"))
s.link("b_m5", "b_m6", None)
s.link("b_m6", "b_jb6", None, route="v")
s.link("b_m6", "b_m7", None)
s.link("b_m7", "b_m8", None)
s.link("b_m8", "b_jb8", None, route="v")

notes = [
 "1–2 Post (6.2): job rules are the strictest of every listed manufacturer's rules plus the draft limits; they are the only rules the verifier uses. ① the bounty goes into JobBoard with postJob",
 "3–5 Design (6.3): designers iterate locally for free with the same image as the verifier, commit before commitDl, then upload and reveal between commitDl and revealDl",
 "6–8 Verify (6.4): ③ is paid per official check over x402. The verifier ignores designer-supplied settings, rebuilds them from rules.json, and posts pass + area + report hash",
 "9 Award (6.5): anyone calls finalize after scoreDl; ④ pays the smallest passing area. With no pass, refund() returns the bounty to the client",
 "10–13 Buy (6.6): each 402 quote is recomputed from the ENS rate card and the report features. The SIMULATED quote is the cheapest but 1.4× its own card, so it is refused.",
 "      ② is paid only for a verified quote; the kit's onBeforePaymentCreation also blocks double payment and over-budget payments. Nothing valid within budget → the agent asks the human",
 "14–16 Make (6.7): markPrinting after settlement; the job starts only while the operator's armed switch is on; markDone with the photo hash",
]
y = B.bottom + 30
s.rule(y)
y = s.notes(20, y + 20, notes, 16)
s.footer(y + 14, "Solid = control / call · Dashed = reads, events, replies · Pink = money (① ② ③ ④ ↺) · Red dashed = refusal · Deadlines commitDl < revealDl < scoreDl are set per job · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: the JobBoard lane is the local job board, ① ② ③ ④ ↺ move on the local ledger (no x402 facilitator), the ENS lane is the local registry, and step 15 is a simulated print until the real mill (PHASE 4). Diagram 11 shows phase 1.")
s.legend(y + 94, ["req", "entry", "exe", "chain", "money", "rep", "mfr"])
finish(s, "01-job-cycle.excalidraw")
