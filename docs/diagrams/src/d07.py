from common import *
from xl2 import PHASES
s = S()
PINK, RED = "#c2255c", "#e03131"
W, H, Y = 230, 120, 250


def L(a, b, label=None, color=None, **kw):
    n = len(s.els)
    e = s.link(a, b, label, **kw)
    if color:
        for el in s.els[n:]:
            el["strokeColor"] = color
    return e


def st(k, x, label, kind="chain", y=Y, h=H, **kw):
    return s.node(k, x, y, W, h, label, kind, 16, **kw)


def fail(k, x, y, label, h=90):
    return s.node(k, x, y, W, h, label, "ext", 15)


s.title("<project>: Job States and Failure Behaviour (HLD)",
        "HLD section 6.9. The contract stores only deadlines and flags; the states are derived from them and shown on the website. The bounty ends Finalized or Refunded; a bought print adds Printing and Done.")

s.nodes["z_chain"] = s.zone(20, 130, 2000, 600, "On chain: JobBoard (Hedera testnet)", "orange", "derived states, guards from HLD 11.2")
s.phase("z_chain", 2, pos="tr")   # the whole on-chain zone; the states themselves exist in phase 1
s.node("start", 40, Y + 20, 180, 80, "postJob(...)\n+ bounty ①", "req", 16)
st("commit", 300, "Commit\ncommit() accepted,\nonce per designer")
st("reveal", 590, "Reveal\nreveal() accepted\nif it matches\nthe commitment")
st("scoring", 880, "Scoring\nlast postScore() calls\nbefore scoreDl")
st("final", 1170, "Finalized\nbounty ④ paid to the\nsmallest passing area\n(tie: earlier reveal)")
st("print", 1460, "Printing\npaid via x402 ②,\nmill is working")
st("done", 1750, "Done\nboard made,\nphoto hash on chain")
st("refund", 1170, "Refunded\nbounty ↺ back\nto the client", "money", y=470)

s.link("start", "commit", "postJob", lab=(260, Y + 22, "c"))
s.link("commit", "reveal", "now ≥\ncommitDl", lab=(560, Y - 46, "c"))
s.link("reveal", "scoring", "now ≥\nrevealDl", lab=(850, Y - 46, "c"))
s.link("scoring", "final", "now ≥ scoreDl and\nfinalize(), ≥ 1 pass", lab=(1140, Y - 46, "c"))
s.link("final", "print", "PrintStarted from an\nENS-listed manufacturer", lab=(1430, Y - 46, "c"))
s.link("print", "done", "PrintDone", lab=(1720, Y - 28, "c"))
L("scoring", "refund", "now ≥ scoreDl and\nrefund(), no pass", color=PINK,
  raw=[(1080, Y + H), (1080, 420), (1250, 420), (1250, 464)], lab=(1100, 382, "l"))

# failures attached to states (dashed red)
fail("f_commit", 300, 470, "commit after commitDl\n→ reverts")
fail("f_hash", 590, 470, "reveal hash ≠ commitment,\nor outside [commitDl,\nrevealDl) → reverts", h=100)
fail("f_norev", 590, 600, "no reveal by revealDl →\nnever scored (postScore\nneeds a reveal): ignored", h=100)
fail("f_score", 880, 470, "verifier check fails →\npostScore(pass = false):\nscored, cannot win", h=100)
fail("f_unlisted", 1460, 470, "markPrinting / markDone\nfrom an unlisted address\n→ readers ignore it", h=100)
for st_, f in [("commit", "f_commit"), ("reveal", "f_hash"), ("scoring", "f_score"), ("print", "f_unlisted")]:
    L(st_, f, None, color=RED, dashed=True, route="v", ax=s.nodes[st_]["x"] + 60)
L("reveal", "f_norev", None, color=RED, dashed=True, raw=[(600, Y + H), (600, 420), (570, 420), (570, 650), (584, 650)])

s.text(880, 610, "postScore is accepted once a designer has\nrevealed (guard: revealed, before scoreDl,\nonce), so scores can already arrive during\nReveal. finalize and refund: open to anyone.", 15, "#495057")
s.text(1460, 600, "Only events from the address in the\nmanufacturer's ENS coinType record count\n(markPrinting / markDone are open to anyone)", 15, "#495057")

# off-chain failure panel
s.zone(20, 770, 2000, 330, "Off chain: what each agent does when something fails", "red")
rows = [
 ("Designer", "Routing fails or hits the timeout (120 s): d2 widens the gaps and routes again; d3 feeds the error back to the LLM, at most 3 tries (11.4, 13)"),
 ("Client agent", "All quotes invalid, stale card or over budget: nothing is paid; the agent asks the human (6.6). A cheating quote is refused with a signed log"),
 ("Client kit", "Unverified quote, job already paid, or budget exceeded: onBeforePaymentCreation aborts the payment (6.6); one paid quote per job per client (13)"),
 ("Manufacturer", "Malicious G-code or board geometry: clamps (bed, Z floor, feed caps), a dry-run preview and the operator's armed switch (6.7, 14)"),
 ("All agents", "Hashio or mirror node errors: retry with backoff (13). The API is never trusted: every file is hash-checked against the chain (11.7)"),
 ("Verifier", "Verifier posts a wrong score: anyone can re-run the pinned image on the same inputs; there is no on-chain dispute, that is future work (10, 14)"),
 ("Trust note", "Payment settled but no PrintStarted, or a bad board: out of scope. PrintStarted is the manufacturer's own statement and the photo is a claim, not a proof (10)"),
]
y = 815
for who, what in rows:
    s.text(44, y, who, 16, RED if who == "Trust note" else "#1e1e1e")
    s.text(200, y, what, 16)
    y += 38

s.rule(1130)
y = s.notes(20, 1150, [
 "1 Deadlines commitDl < revealDl < scoreDl are fixed in postJob; each state is just 'which deadline has passed' plus the flags (paid, refunded, print events)",
 "2 The bounty ends Finalized (paid ④) or Refunded (↺, no passing layout). Printing and Done follow only if the client buys a print; a job can stay Finalized",
 "3 Failure rows cite the HLD section they come from. Nothing on this page is a new mechanism",
], 16)
s.footer(y + 14, "Solid = state transition with its condition · Red dashed = failure branch · Pink = money (④ ↺) · Grey boxes = failure outcomes (not external systems) · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: the local job board derives the same states with the same guards and deadlines; ② ④ ↺ move on the local ledger, and 'ENS-listed' means listed in the local registry. Diagram 11 shows phase 1.")
s.legend(y + 94, ["req", "chain", "money"])
finish(s, "07-job-states-and-failures.excalidraw")
