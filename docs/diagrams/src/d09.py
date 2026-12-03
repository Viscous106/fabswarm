from common import *
from xl2 import PHASES
s = S()
PINK, RED, GREY = "#c2255c", "#e03131", "#495057"


def L(a, b, label=None, color=None, **kw):
    n = len(s.els)
    e = s.link(a, b, label, **kw)
    if color:
        for el in s.els[n:]:
            el["strokeColor"] = color
    return e


def wire(pts, to, label=None, lab=None, dashed=False, color=None):
    """Arrow that starts at a zone edge (unbound) and ends on node `to`."""
    B = s.nodes[to]
    x0, y0 = pts[0]
    rel = [[px - x0, py - y0] for px, py in pts]
    e = s._base("arrow", x0, y0, max(abs(r[0]) for r in rel), max(abs(r[1]) for r in rel), points=rel,
                lastCommittedPoint=None, startBinding=None,
                endBinding={"elementId": B["id"], "focus": 0, "gap": 6}, startArrowhead=None, endArrowhead="arrow",
                elbowed=False, strokeStyle="dashed" if dashed else "solid", strokeWidth=2, roundness=None,
                strokeColor=color or "#1e1e1e")
    B["boundElements"].append({"id": e["id"], "type": "arrow"})
    if label:
        x, y = lab
        s.text(x, y, label, 14, color or GREY)
    return e


s.title("<project>: Deployment (HLD)",
        "HLD section 12. Where each part runs, and who talks to whom over which protocol. Hosts are assumptions A1, A2, A5 and A6 (HLD 2.3); everything is testnet.")

# ---------------- top band: user machine, Vercel, external
s.zone(20, 130, 880, 200, "User machine", "violet", "anyone's laptop")
s.node("app", 50, 185, 330, 110, "Agent app\nClaude Code / Desktop /\nCursor (demo: Claude Code)", "req", 16)
s.tag("app", "ASSUMED A5")
s.node("kit", 480, 185, 390, 110, "agent kit\nnpx -y <project>-agent-kit\nMCP over stdio · key in env\nsigns x402 + contract calls", "entry", 16)
s.zone(940, 130, 340, 200, "Vercel", "grey")
s.node("web", 970, 185, 280, 110, "web · Next.js\nboard · timeline · money\nflow · /m/[name] · /kit", "core", 16)
s.zone(1320, 130, 760, 200, "External", "grey")
s.node("llm", 1350, 185, 330, 110, "LLM endpoint\nOpenAI-compatible (e.g.\nOpenRouter), model via env", "ext", 16)
s.tag("llm", "ASSUMED A5")

# ---------------- middle band: Docker host, machine PC
s.zone(20, 380, 1280, 480, "Docker host (one x86 laptop or VM)", "yellow", "may be the same machine as the machine PC")
s.node("cf1", 50, 425, 1220, 50, "Cloudflare Tunnel · public HTTPS URL for the API, verifier and SIMULATED manufacturer", "ext", 16)
s.tag("cf1", "ASSUMED A6")
s.node("api", 50, 520, 280, 120, "services/api\nHono + SQLite: files,\nindexer, signed logs,\nSSE, /health", "core", 16)
s.node("ver", 370, 520, 280, 120, "services/verifier\nx402 POST /verify\n→ runs the pipeline\n→ postScore", "exe", 16)
s.node("sim", 980, 520, 290, 120, "agents/manufacturer\n--simulate --cheat 1.4\n(x402 POST /print)", "mfr", 16)
s.tag("sim", "SIMULATED", color=RED, fill="#ffe3e3")
s.node("pipe", 370, 690, 280, 140, "pipeline image\nkicad/kicad:10.0.8 +\nfreerouting-cli 2.6.0\n--network none,\nCPU/mem/time caps", "exe", 16)
s.node("des", 700, 690, 260, 140, "agents/designers ×3\nd1 naive · d2 greedy\n· d3 llm\n(call the pipeline\ncontainer)", "entry", 16)

s.zone(1340, 380, 740, 480, "Machine PC (x86, Docker, next to the mill)", "green")
s.node("cf2", 1370, 425, 680, 50, "Cloudflare Tunnel · public URL for POST /print", "ext", 16)
s.tag("cf2", "ASSUMED A2")
s.node("mill", 1370, 520, 330, 120, "agents/manufacturer\nx402 POST /print · queue\n· clamps · armed switch\n· GRBL serial driver", "mfr", 16)
s.node("exp", 1750, 520, 300, 120, "pipeline image: export\nGerbers + Excellon drill\n(amd64 only)", "exe", 16)
s.node("p2g", 1750, 700, 300, 110, "pcb2gcode\n(A1 parameters)", "mfr", 16)
s.node("cnc", 1370, 700, 330, 110, "Desktop CNC mill\nGRBL over USB serial", "mfr", 16)
s.tag("cnc", "ASSUMED A1", pos="tl")
for k in ("cf2", "mill", "exp", "p2g"):
    s.phase(k, 4)
s.phase("cnc", 4, dx=95)   # right of the ASSUMED A1 tag, left of the mill → cnc arrow

# ---------------- chains
s.zone(20, 960, 1240, 230, "Hedera testnet (chain 296)", "orange")
s.node("mirror", 40, 1010, 260, 120, "Mirror node\nREST: JobBoard logs,\naccount lookups", "chain", 16)
s.node("jb", 340, 1010, 260, 120, "JobBoard contract\n(deployed by\nscripts/deploy.ts)", "chain", 16)
s.node("hashio", 640, 1010, 260, 120, "Hashio JSON-RPC\n(viem, chain 296)\ncontract calls", "chain", 16)
s.node("fac", 960, 1010, 280, 120, "x402.org facilitator\nverify + settle HBAR\n(external)", "ext", 16)
s.zone(1300, 960, 780, 230, "Sepolia", "violet")
s.node("ens", 1340, 1010, 480, 120, "ENS v2 · Permissioned Resolver\n<project>.eth + subnames, records set\nby one multicall (scripts/ens-setup.ts)", "rep", 16)
for k, p in (("mirror", 2), ("jb", 2), ("hashio", 2), ("ens", 3)):
    s.phase(k, p)
s.phase("fac", 2, dx=56)   # clear of the verifier settle ③ wire at x=990

# ---------------- wires: top band to services
s.link("app", "kit", "MCP\nstdio", route="h", lab=(430, 205, "c"))
s.link("kit", "cf1", "HTTPS: /files, /jobs, /logs ·\nx402 quote from SIM", route="v", ax=560, lab=(570, 345, "l"))
s.link("kit", "cf2", "x402: quote + pay ② on POST /print",
       raw=[(840, 301), (840, 352), (1850, 352), (1850, 419)], lab=(1400, 333, "l"))
s.link("web", "cf1", "HTTPS + SSE", route="v", ax=1050, lab=(1060, 393, "l"))
for k, x in [("api", 190), ("ver", 510), ("sim", 1125)]:
    s.link("cf1", k, None, route="v", ax=x)
s.link("cf2", "mill", None, route="v", ax=1535)

# inside the Docker host
L("des", "ver", "③ x402", color=PINK, route="vh", ax=730, by=600, lab=(740, 655, "l"))
s.link("ver", "pipe", "docker run\nverify", route="v", lab=(520, 648, "l"))
s.link("des", "pipe", None, route="h", ay=760)
s.link("des", "llm", "HTTPS (d3)", raw=[(960, 740), (1310, 740), (1310, 240), (1344, 240)], lab=(1180, 717, "c"))
s.link("ver", "api", "store report", route="h", ay=600, lab=(350, 645, "c"))

# inside the machine PC
s.link("mill", "exp", "export", route="h", lab=(1725, 555, "c"))
s.link("exp", "p2g", "Gerbers", route="v", dashed=True, lab=(1910, 655, "l"))
s.link("p2g", "cnc", "G-code", route="h", lab=(1725, 722, "c"))
s.link("mill", "cnc", "stream when\narmed (ok/ack)", route="v", lab=(1545, 655, "l"))

# wires down to the chains (start at the zone edge: "something in this zone")
wire([(170, 860), (170, 1004)], "mirror", "api indexer:\nREST every 3 s", (180, 880), dashed=True)
wire([(770, 860), (770, 1004)], "hashio", "JSON-RPC: verifier\npostScore · designers\ncommit, reveal", (780, 872))
wire([(990, 860), (990, 1004)], "fac", "verifier: settle ③", (1000, 880), color=PINK)
wire([(1230, 860), (1230, 945), (1420, 945), (1420, 1004)], "ens", "ENS reads,\nTextUpdated logs", (1240, 866), dashed=True)
wire([(1700, 860), (1700, 1004)], "ens", "mill: own rate card,\nrules, account", (1710, 880), dashed=True)
wire([(1390, 860), (1390, 920), (1210, 920), (1210, 1004)], "fac", "mill: settle ②", (1400, 874), color=PINK)
wire([(2050, 860), (2050, 1220), (800, 1220), (800, 1136)], "hashio", "mill: markPrinting, markDone (JSON-RPC)", (1300, 1225))
s.link("hashio", "jb", "txs", route="h", lab=(620, 1030, "c"))
s.link("jb", "mirror", "logs", route="h", dashed=True, lab=(320, 1030, "c"))

notes = [
 "User machine (agent kit) talks to: the API and SIMULATED manufacturer through tunnel 1 (HTTPS, x402); the mill through tunnel 2 (x402); Hashio (JSON-RPC: postJob, finalize);",
 "      the mirror node (REST: account id lookup at kit init; doctor check); the facilitator (/supported, from doctor); Sepolia ENS (manufacturer list, rules, rate cards, accounts)",
 "Website (Vercel) reads the API (HTTPS + SSE) and ENS live, and hash-checks API data against the chain. Wires that start at a zone edge mean 'components in this zone'",
 "Accounts (all ECDSA, testnet): operator/deployer · verifier · mill · sim · d1, d2, d3 · demo client · an ENS owner on Sepolia. Keys only in git-ignored .env files, one key per role",
 "Availability: everything stays up through judging (to ~10 Dec), with an uptime check on /health for both tunnels. The pipeline image is amd64 only, hence x86 on both hosts",
]
s.rule(1265)
y = s.notes(20, 1285, notes, 16)
s.footer(y + 14, "Solid = call / transaction · Dashed = reads, logs · Pink = money (② ③) · ASSUMED A# = HLD §2.3 assumption · SIMULATED = our demo cheater, labelled everywhere · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: no chain hosts; the local job board, local ledger and local registry replace the tagged chain boxes, and the machine PC only matters from PHASE 4 (until then the honest manufacturer's print is simulated). Diagram 11 shows phase 1.")
s.legend(y + 94, ["req", "entry", "core", "exe", "mfr"])
s.legend(y + 126, ["chain", "rep", "ext"])
finish(s, "09-deployment.excalidraw")
