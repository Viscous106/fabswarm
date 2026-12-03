from common import *
from xl2 import PHASES
s = S()
PINK, RED, GREY = "#c2255c", "#e03131", "#868e96"
def bdg(label, cx, cy, id):
    s.box(cx - 19, cy - 19, 38, 38, label, "#ffc9c9", "#e03131", size=16, shape="ellipse", id=id)
def money(e, c=PINK):
    e["strokeColor"] = c
    return e

s.title("Money Flow (HLD)",
        "Every HBAR that moves in one job: who pays whom, by which mechanism, and what triggers it. This is what the website's /flow panel shows (section 7). "
        "No token of our own.")

s.zone(20, 130, 2180, 1120, "All amounts in HBAR on Hedera testnet; nothing is mainnet or real money", "grey")

# left: human, budget, client
s.node("human", 40, 190, 260, 110, "Human\nfunds the client agent\nonce (testnet faucet)", "req", 16)
s.node("budget", 360, 170, 300, 160, "Budget policy (kit default,\neditable, section 6.1)\nmaxPerBoard: 2 HBAR\nmaxPerDay: 10 HBAR\nmaxBounty: 5 HBAR\naskHumanAbove: maxPerBoard", "entry", 15)
s.node("client", 40, 390, 280, 810, "Client agent\nany LLM + agent kit\nHedera ECDSA account\n(0.0.x + EVM alias)\n\npays ① the bounty\nand ② the print\n\nnever pays an\nunverified quote\n\nrefuses ✗ the\nSIMULATED quote", "req", 17)
money(s.link("human", "client", "funds once", route="v", ax=170, lab=(182, 330, "l"), width=3))
s.link("budget", "client", "the kit checks it\nbefore every payment", dashed=True, route="vh", ax=510, by=405, lab=(522, 350, "l"))

# row B: JobBoard, designers, verifier
RY, RH = 450, 200
s.node("jb", 700, RY, 320, RH, "JobBoard contract\n(Hedera testnet)\n\nholds ① until scoreDl,\nthen pays ④ or refunds ↺", "chain", 17)
s.phase("jb", 2)
s.node("des", 1330, RY, 280, RH, "Designer agents\nd1, d2, d3\n\npay ③ per official check;\nthe winner earns ④", "entry", 16)
s.node("ver", 1900, RY, 280, RH, "Verifier\nverifier.<project>.eth\n\nearns ③\nprice: ENS record\neth.<project>.verifier.price", "exe", 15)
money(s.link("client", "jb", "postJob(draftHash, rulesHash, deadlines)\npayable, msg.value = bounty (tinybars)\ntrigger: job posted", ay=490, lab=(510, 465, "c"), width=3))
money(s.link("jb", "client", "refund(jobId)\ntrigger: no passing layout\nat scoreDl", ay=610, lab=(510, 585, "c"), width=3, dashed=True))
money(s.link("jb", "des", "finalize(jobId) → call{value:}\nto the smallest passing area\ntrigger: scoreDl passed", ay=520, lab=(1175, 500, "c"), width=3))
money(s.link("des", "ver", "x402 POST /verify\ntrigger: each\nofficial check", ay=520, lab=(1755, 500, "c"), width=3))

# row C: mill + facilitator
CY, CH = 820, 150
s.node("mill", 700, CY, 320, CH, "Real manufacturer\nmill.<project>.eth\nearns ②", "mfr", 17)
s.node("fac", 1330, CY, 280, CH, "x402 facilitator\nx402.org (testnet only,\nno key); verifies and\nsettles ② and ③", "ext", 16)
s.phase("mill", 4)
s.phase("fac", 2)
money(s.link("client", "mill", "x402 POST /print\ntrigger: quote verified\n(example 0.6764 HBAR)", ay=880, lab=(510, 862, "c"), width=3))
s.link("mill", "fac", "verify + settle\n→ transactionId", dashed=True, double=True, ay=895, lab=(1175, 877, "c"))
s.link("ver", "fac", "verify + settle", dashed=True, double=True, route="vh", ax=2040, by=895, lab=(2052, 760, "l"))

# row D: simulated
DY, DH = 1040, 150
s.node("sim", 700, DY, 320, DH, "SIMULATED manufacturer\nsim.<project>.eth\nreceives nothing", "mfr", 17, dashed=True)
s.tag("sim", "SIMULATED", color=RED, fill="#ffe3e3")
money(s.link("client", "sim", "no payment: quote ≠ rate card\nsigned refusal log instead\n(example: quoted 0.54348)", ay=1115, lab=(510, 1097, "c"), width=3, dashed=True), RED)

s.node("units", 1330, 1030, 850, 180, "Currency: HBAR, so no token association (A7)\n1 HBAR = 100 000 000 tinybars\ntinybars: contract msg.value, .balance, call{value:}, and x402 amount (asset \"0.0.0\")\nweibars (18 decimals): JSON-RPC and viem / ethers value, so parseEther(\"1\") = 1 HBAR\nnever scale msg.value; pay out with call{value:}, not transfer / send", "money", 15)
s.tag("units", "ASSUMED A7")

# badges on the flows
for lab, (cx, cy), bid in [("1", (345, 490), "badge1"), ("↺", (345, 610), "badgeR"), ("4", (1045, 520), "badge4"),
                           ("3", (1635, 520), "badge3"), ("2", (345, 880), "badge2"), ("✗", (345, 1115), "badgeX")]:
    bdg(lab, cx, cy, bid)

notes = [
 "1 (\u2460) The client agent posts the job; the bounty goes into JobBoard as msg.value in tinybars",
 "3 (\u2462) Each designer pays the verifier over x402 for every official check; the fee also stops spam",
 "4 (\u2463) After scoreDl anyone calls finalize; JobBoard pays the smallest passing layout with call{value:}",
 "2 (\u2461) After verify_quote passes and the kit guard allows it, the client pays the mill over x402 (diagram 03)",
 "\u2717 The SIMULATED manufacturer's quote does not match its rate card, so it is refused and nothing is paid",
 "\u21ba If no layout passed, refund returns the bounty to the client",
 "The facilitator verifies and settles both x402 payments; the mill puts the transactionId in markPrinting",
 "The kit enforces the budget (no Hedera Agent Accounts); operators fund the agent accounts once (fund-agents.ts)",
]
s.rule(1290)
y = s.notes(20, 1310, notes, 16, cols=2, colw=1100)
s.footer(y + 14, "Pink = money, dashed pink = refund (only when nothing passed), dashed red = refused, dashed grey = settlement via the facilitator · Amounts are the HLD 9.4 example; bounty and fee amounts are not fixed in the HLD · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: every amount moves on the local ledger (same tinybar amounts), JobBoard is the local job board and there is no facilitator; the honest manufacturer is paid ② the same way, but its print is simulated until PHASE 4.")
s.legend(y + 94, ["req", "entry", "chain", "exe", "mfr", "money", "ext"])
finish(s, "04-money-flow.excalidraw")
