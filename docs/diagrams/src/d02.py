from common import *
from xl2 import PHASES
s = S()
def bdg(label, cx, cy):
    s.box(cx - 19, cy - 19, 38, 38, label, "#ffc9c9", "#e03131", size=14 if len(label) > 1 else 15, shape="ellipse", id=f"badge{label}")

s.title("Design Contest and Verifier (HLD)",
        "Designers iterate for free with the same pinned image the verifier uses, commit before commitDl, reveal after it, then pay x402 fee ③ for the official check. "
        "Sections 6.3, 6.4, 11.3, 11.4.")

# ---------------- designer side ----------------
s.zone(20, 130, 1090, 840, "Designer agents d1, d2, d3 (host A6; anyone can join with the kit)", "blue")
s.text(260, 178, "placement strategy, one per agent (11.4)", 14, "#1971c2")
s.node("find", 40, 260, 190, 150, "Find work\nlist_open_jobs,\nget_job: draft +\nrules; both hashes\nchecked vs chain", "entry", 15)
s.node("d1", 260, 205, 260, 90, "d1 naive\ngrid with wide pitch\nalways routes; big area", "entry", 14)
s.node("d2", 260, 315, 260, 95, "d2 greedy\nsort by footprint size, pack,\nwiden gaps until it routes\nmedium area", "entry", 14)
s.node("d3", 260, 430, 260, 115, "d3 llm\nproposes positions + rotations\nfrom sizes + connection graph;\nerror fed back, max 3 tries\noften the smallest", "entry", 14)
s.tag("d3", "ASSUMED A5")
s.node("build", 565, 315, 240, 95, "build\nlibrary footprints at the\nplaced spots, nets, Edge.Cuts,\n.kicad_dru from rules", "exe", 14)
s.node("route", 565, 440, 240, 85, "route (Freerouting)\nDSN → freerouting-cli → SES\nunder a timeout", "exe", 14)
s.node("lver", 565, 560, 240, 95, "verify locally: FREE\nsame image, same checks\nas the official verifier", "exe", 15)
s.node("commit", 835, 560, 255, 120, "Commit, before commitDl\ncommit(jobId, keccak256(\n abi.encode(jobId, designer,\n layoutHash, salt)))\nsalt kept locally", "entry", 14)
s.node("reveal", 835, 705, 255, 105, "Reveal\ncommitDl ≤ now < revealDl\nPOST /files (layout)\nreveal(jobId, layoutHash, salt)", "entry", 14)
s.node("offc", 835, 835, 255, 105, "Official check\nPOST /verify\n{jobId, designer}\npays the x402 fee ③", "money", 15)

s.link("find", "d2", ay=360)
s.link("d2", "build", ay=362)
s.link("build", "route", route="v")
s.link("route", "lver", route="v")
e = s.link("lver", "d3", "iterate: shrink the area", dashed=True, raw=[(565, 630), (390, 630), (390, 545)], lab=(320, 640, "l"))
s.link("lver", "commit", ay=600)
s.link("commit", "reveal", "after commitDl", route="v", lab=(975, 683, "l"))
s.link("reveal", "offc", route="v")

# ---------------- JobBoard (between) ----------------
s.node("jb", 1165, 560, 180, 250, "JobBoard\n(Hedera testnet)\n\ncommit: < commitDl,\nonce per designer\nreveal: must match\nthe commitment\npostScore:\nonlyVerifier, once,\n< scoreDl", "chain", 14)
s.phase("jb", 2)
s.link("commit", "jb", "commit tx", ay=615, lab=(1127, 590, "c"))
s.link("reveal", "jb", "reveal tx", ay=757, lab=(1127, 732, "c"))

# ---------------- ENS (top right) ----------------
s.node("ens", 1420, 160, 560, 125, "verifier.<project>.eth  (ENS v2, Sepolia, read live)\neth.<project>.verifier.image = ghcr.io/…@sha256:…\neth.<project>.verifier.price  (the fee ③)\ncoinType 2147483944 = the signer's address", "rep", 15)
s.phase("ens", 3)

# ---------------- verifier ----------------
s.zone(1405, 330, 890, 640, "Verifier (services/verifier, pinned image)", "green")
TOP, TH = 395, 290
s.node("v5", 1425, TOP, 280, TH, "Report and score\ncanonical report (9.3),\nno dates, image digest\npassed as --image <digest>\n\nreportHash =\n keccak256(report bytes)\nsign it; store /reports/<hash>\npostScore(jobId, designer,\n pass, areaMm2, reportHash)", "exe", 14)
s.node("v4", 1730, TOP, 220, TH, "Measure features\n\nareaMm2\nwidth, height\nholes\nlayers", "exe", 15)
s.node("v3", 1975, TOP, 300, TH, "Checks (all must pass)\nparts: refs + footprint names\n = draft\nfootprint geometry: pads\n (shape, size, drill, position)\n = pinned library\nnets: every pad's net = draft,\n no extra connections\nDRC: 0 errors, 0 unconnected\n (gated on JSON, not exit code)\noutline: valid, fits maxW/maxH\nlayers: copper with tracks\n ≤ rules.layers", "exe", 14)
BOT, BH = 825, 125
s.node("recv", 1425, BOT, 280, BH, "Verifier service\nx402 POST /verify, fee ③\nruns `verify` in the\npipeline image (V2–V5)", "exe", 15)
s.node("v1", 1730, BOT, 220, BH, "Input checks\nlayoutHash = on-chain\nreveal; draft + rules\nhashes = the job's;\nrevealed, not yet scored", "exe", 14)
s.node("v2", 1975, BOT, 300, BH, "Neutralise the upload\ncopy only the .kicad_pcb into\na clean directory; settings +\n.kicad_dru rebuilt from rules.json;\nanything the designer sent: ignored", "exe", 14)

s.link("offc", "recv", "③  POST /verify {jobId, designer}\n+ x402 payment", ay=888, lab=(1258, 838, "c"), width=3)
s.link("recv", "v1"); s.link("v1", "v2")
s.link("v2", "v3", "only the rebuilt\nfiles go in", route="v", ax=2125, lab=(2137, 715, "l"))
s.link("v3", "v4"); s.link("v4", "v5")
s.link("v5", "jb", "postScore", ay=620, lab=(1385, 588, "c"))
s.link("ens", "v5", "image digest", dashed=True, route="v", ax=1565, lab=(1577, 300, "l"))

# ---------------- shared: image + reproduce ----------------
s.zone(20, 1000, 2275, 225, "Shared by both sides: one pinned image", "grey")
s.node("api", 40, 1060, 460, 130, "API file store (content-addressed, never trusted)\nPOST /files: draft, rules, layout\nGET /files/:hash · GET /reports/<hash>\nevery hash is checked against the chain", "store", 15)
s.node("img", 545, 1060, 1060, 130, "Pipeline image (pipeline/, Python, deterministic), pinned by digest\nFROM kicad/kicad:10.0.8 + freerouting-cli 2.6.0 + pinned footprint library\ncommands: build · route · verify · export\nsame image + same inputs → byte-identical report (CI check)", "exe", 16)
s.tag("img", "SAME IMAGE → SAME RESULT", color="#2f9e44", fill="#d3f9d8", pos="tl")
s.node("redo", 1665, 1060, 610, 130, "Verify it yourself (anyone)\ndocker run <digest> verify --layout x.kicad_pcb\n  --draft d.json --rules r.json --image sha256:…\n→ same bytes; keccak256 = the reportHash on chain", "ext", 15)
s.link("lver", "img", "local run,\nno fee", route="v", ax=760, lab=(672, 840, "l"))
s.link("recv", "img", "--network none\nCPU, memory and\ntime limits", route="v", ax=1480, lab=(1496, 982, "l"))
s.link("redo", "img", "same\nimage", ay=1125, lab=(1635, 1078, "c"))

# ---------------- badges ----------------
for lab, (cx, cy) in {"D1": (40, 260), "D2": (565, 315), "D3": (835, 560), "D4": (835, 705), "D5": (835, 835),
                      "V1": (1730, 825), "V2": (1975, 825), "V3": (1975, 395), "V4": (1730, 395), "V5": (1425, 395)}.items():
    bdg(lab, cx, cy)

notes = [
 "D1 A designer finds a job in the commit phase and checks the draft and rules hashes against the chain",
 "D2 Lay out: pick a placement (d1 naive, d2 greedy, d3 llm), build, route with Freerouting, verify locally for free; repeat to shrink the area",
 "D3 Commit before commitDl: only keccak256(abi.encode(jobId, designer, layoutHash, salt)) goes on chain, so nobody can copy",
 "D4 Between commitDl and revealDl: upload the layout (POST /files), then reveal(jobId, layoutHash, salt); it must match the commit",
 "D5 Official check: POST /verify {jobId, designer} over x402; fee ③ goes from the designer to the verifier (and stops spam)",
 "V1 Inputs: the layout hash equals the on-chain reveal, draft and rules hashes equal the job's, and the designer is not scored yet",
 "V2 Neutralise: only the .kicad_pcb is copied; settings and .kicad_dru are rebuilt from rules.json (edited rules are ignored)",
 "V3 Checks: parts, pad geometry vs the pinned library, nets, DRC from the JSON report, outline size, copper layers",
 "V4 Features: areaMm2, width, height, holes, layers (layers = copper layers carrying tracks; confirm on KiCad 10)",
 "V5 Canonical report with the ENS image digest, reportHash = keccak256(bytes), signed, stored, then postScore on JobBoard",
]
s.rule(1260)
y = s.notes(20, 1280, notes, 15, cols=2, colw=1140)
s.footer(y + 14, "Solid = request / control path · Dashed = reads and feedback · The fee amount is the ENS record eth.<project>.verifier.price (not fixed in the HLD) · The verifier still posts the scores; on-chain dispute is future work · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: JobBoard is the local job board (same commit, reveal and postScore rules), fee ③ moves on the local ledger, and the verifier records come from the local registry. Diagram 11 shows phase 1.")
s.legend(y + 94, ["entry", "exe", "chain", "rep", "money", "store", "ext"])
finish(s, "02-design-contest-and-verifier.excalidraw")
