from common import *
from xl2 import PHASES
s = S()
s.title("Chain Layer: JobBoard on Hedera Testnet (HLD 11.2, 11.7)",
        "Who calls which function, what gets emitted, and how the events reach the website. x402 payments ② ③ take a separate path and never touch JobBoard.")

# ---- callers
s.zone(20, 130, 310, 690, "Callers (ECDSA keys)", "grey")
C = [("cli", 180, 160, "Client agent\n(agent kit)", "req"),
     ("des", 360, 110, "Designer agents\nd1, d2, d3", "entry"),
     ("ver", 490, 100, "Verifier\n(verifier key)", "exe"),
     ("mfr", 610, 110, "Manufacturer agent\n(mill, after settlement)", "mfr"),
     ("own", 740, 60, "Owner\n(operator / deployer)", "core")]
for k, y, h, t, kind in C:
    s.node(k, 45, y, 260, h, t, kind, 16)

# ---- Hedera
s.zone(360, 130, 1820, 690, "Hedera testnet · chain id 296", "orange", right=True)
s.node("rpc", 380, 180, 190, 620, "Hashio\nJSON-RPC\n\ntestnet.hashio.io\n/api\n\nviem / Hardhat 3\nchain 296\n\nrate-limited;\nretry with\nbackoff\n\nvalue in\nweibars\n(18 decimals)", "ext", 15)
s.zone(620, 140, 790, 670, "JobBoard contract", "orange", "not upgradable, no pause")
G = [("g_cli", 180, 160,
      "postJob(draftHash, rulesHash, commitDl, revealDl, scoreDl)\npayable: msg.value = bounty in tinybars → ① held\nfinalize(jobId)  ≥ scoreDl, ≥1 pass: pays the best via call{value:} → ④\nrefund(jobId)  ≥ scoreDl, no pass: bounty back to the client ↺\n(anyone may call finalize)"),
     ("g_des", 360, 110,
      "commit(jobId, commitment)   < commitDl, once per designer\nreveal(jobId, layoutHash, salt)   [commitDl, revealDl), must match"),
     ("g_ver", 490, 100,
      "postScore(jobId, designer, pass, areaMm2, reportHash)\nonlyVerifier · revealed · < scoreDl · once"),
     ("g_mfr", 610, 110,
      "markPrinting(jobId, paymentTxId)   markDone(jobId, photoHash)\nopen to anyone: trusted only if msg.sender is the\naddress in the manufacturer's ENS coinType-296 record"),
     ("g_own", 740, 60, "set the verifier (owner only)")]
for (k, y, h, t), (ck, cy, ch, *_ ) in zip(G, C):
    s.node(k, 645, y, 740, h, t, "chain", 15)
    s.link(ck, "rpc", None, route="h", ay=cy + ch / 2)
    s.link("rpc", k, None, route="h", ay=cy + ch / 2)
s.tag("g_mfr", "trust = ENS address", color="#6741d9", fill="#e5dbff")
s.phase("rpc", 2)
s.phase("g_cli", 2, dy=7)   # just below the "JobBoard contract" zone title
for k in ("g_des", "g_ver", "g_own"):
    s.phase(k, 2)
s.phase("g_mfr", 2, dx=30)   # clear of badge 5
s.badge(1, 345, 160)
s.badge(5, 645, 610)

s.node("ev", 1470, 180, 330, 470,
       "Events\n\nJobPosted(jobId, client, bounty,\ndraftHash, rulesHash, deadlines)\nCommitted(jobId, designer)\nRevealed(jobId, designer,\nlayoutHash, order)\nScored(jobId, designer, pass,\nareaMm2, reportHash)\nFinalized(jobId, winner, bounty)\nRefunded(jobId)\nPrintStarted(jobId, manufacturer,\npaymentTxId)\nPrintDone(jobId, manufacturer,\nphotoHash)", "chain", 15)
s.arrow(None, s.nodes["ev"], (1410, 400), (1464, 400))
s.text(1414, 372, "emits", 14, "#495057")
s.badge(2, 1470, 180)

s.node("mirror", 1850, 180, 310, 230,
       "Mirror node REST\ntestnet.mirrornode.hedera.com\n\n/api/v1/contracts/{id}/\nresults/logs?topic0=…\n&timestamp=gte:…\n\nlags consensus by a few s", "chain", 14)
s.link("ev", "mirror", "logs", dashed=True, route="h", ay=290, lab=(1825, 266, "c"))
s.node("hs", 1850, 460, 240, 130,
       "HashScan\nhashscan.io/testnet/\ntransaction/<id or hash>\ncontract/<id>, account/<id>", "ext", 14)
s.node("states", 1470, 690, 620, 100,
       "The contract stores only deadlines and flags. States are derived:\nCommit → Reveal → Scoring → Finalized | Refunded → Printing → Done", "chain", 15)
s.phase("ev", 2, pos="tr")   # badge 2 sits top-left
s.phase("mirror", 2)
s.phase("hs", 2)
s.phase("states", 2)

# ---- off-chain readers
s.zone(900, 860, 1280, 210, "Our host (A6) + Vercel", "yellow", "the API is never trusted")
s.node("idx", 1880, 910, 280, 140, "Indexer\npolls every 3 s\ntimestamp windows ≤ 7 days\n(any topic filter needs it)", "core", 15)
s.node("db", 1590, 910, 230, 140, "SQLite\njob views =\nchain events + files", "store", 15)
s.node("api", 1260, 910, 270, 140, "API (Hono)\nGET /jobs, /jobs/:id\nGET /events (SSE)", "core", 15)
s.node("web", 920, 910, 280, 140, "Website (Vercel)\ntimeline + money flow;\nHashScan link on every tx;\nhash-checks vs chain", "core", 15)
s.link("mirror", "idx", "poll", dashed=True, route="v", ax=2130, lab=(2138, 620, "l"))
s.link("idx", "db", None, route="h")
s.link("db", "api", None, route="h")
s.link("api", "web", None, route="h")
s.badge(3, 1880, 910)

# ---- x402 path
s.zone(20, 860, 860, 210, "x402 path for ② ③ (not through JobBoard)", "red")
s.node("sell", 40, 910, 260, 140, "x402 sellers\nverifier: POST /verify ③\nmanufacturer: POST /print ②\npayer signs with the same\nECDSA key", "money", 15)
s.node("fac", 340, 910, 240, 140, "x402.org facilitator\nverify + settle\nfeePayer 0.0.9185802\n(Blocky402 = backup)", "ext", 15)
s.node("tx", 620, 910, 240, 140, "HBAR transfer\non Hedera testnet\ntransactionId\n0.0.x@secs.nanos", "money", 15)
s.phase("sell", 2, pos="tr")   # badge 4 sits top-left
s.phase("fac", 2)
s.phase("tx", 2)
s.link("sell", "fac", None, route="h")
s.link("fac", "tx", None, route="h")
s.badge(4, 40, 910)

s.rule(1100)
notes = [
    "1 Every write is a viem (or Hardhat 3) call through Hashio JSON-RPC on chain 296, signed with the caller's own ECDSA key (ED25519 accounts can't deploy). Hashio is rate-limited, so calls retry with backoff",
    "2 Units: inside the contract msg.value, .balance and call{value:} are tinybars; JSON-RPC/viem value is weibars (parseEther(\"1\") = 1 HBAR). Never scale msg.value. Payouts use call{value:}: the 2300-gas stipend can't create hollow accounts",
    "3 The indexer polls the mirror node for JobBoard logs every 3 s (default order is descending, a few seconds behind consensus), writes SQLite, and the API pushes changes to the website over SSE. Every page links its transactions to HashScan",
    "4 Paid HTTP calls settle through the x402.org facilitator as a plain HBAR transfer ({amount in tinybars, asset 0.0.0}). The mill then records that transactionId on chain with markPrinting(jobId, paymentTxId), binding the payment to the job",
    "5 markPrinting/markDone are open to anyone; readers ignore PrintStarted/PrintDone unless msg.sender matches the ENS coinType-296 address of a listed manufacturer (see diagram 05)",
]
y = s.notes(20, 1120, notes, 16)
s.footer(y + 14, "Solid arrows = writes / calls · Dashed arrows = reads of logs · ① bounty in, ④ bounty out, ↺ refund, ② ③ x402 · Mirror node: testnet.mirrornode.hedera.com · Nothing here is measured")
s.footer(y + 36, PHASES)
s.footer(y + 58, "In phase 1: the local job board has the same functions, guards, events and derived states; there is no Hashio, mirror node or HashScan, and ② ③ move on the local ledger instead of x402. Diagram 11 shows phase 1.")
s.legend(y + 94, ["chain", "req", "entry", "exe", "mfr"])
s.legend(y + 126, ["core", "store", "money", "ext"])
finish(s, "06-chain-layer.excalidraw")
