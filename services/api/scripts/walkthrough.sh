#!/usr/bin/env bash
# Manual walkthrough of the phase-1 market API: starts a real server on a throwaway database, then runs one
# job end to end with curl, printing each request, the answer and what you should expect.
#   bash services/api/scripts/walkthrough.sh            # run and stop
#   KEEP=1 bash services/api/scripts/walkthrough.sh     # leave the server running afterwards to poke at it
# In a second terminal, watch the live event stream:  curl -N localhost:${PORT:-8787}/events/stream
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
PORT="${PORT:-8787}"
A="http://localhost:$PORT"
DB="$(mktemp -d)/walkthrough.sqlite"
VERIFIER=0x00000000000000000000000000000000000000fe
CLIENT=0x00000000000000000000000000000000000000c1
D1=0x00000000000000000000000000000000000000d1
D2=0x00000000000000000000000000000000000000d2
MILL=0x00000000000000000000000000000000000000a1
hex() { printf '0x'; for _ in $(seq 32); do printf '%s' "$1"; done; }
L1=$(hex 11); L2=$(hex 22); S1=$(hex 01); S2=$(hex 02); DRAFT=$(hex aa); RULES=$(hex bb); REPORT=$(hex 33); PHOTO=$(hex 44)

step() { printf '\n\033[1;34m== %s\033[0m\n' "$1"; }
expect() { printf '\033[2m   expect: %s\033[0m\n' "$1"; }
post() { printf '   POST %s %s\n   → ' "$1" "$2"; curl -s -X POST "$A$1" -H 'content-type: application/json' -d "$2"; echo; }
get() { printf '   GET  %s\n   → ' "$1"; curl -s "$A$1"; echo; }
commitment() { node --input-type=module -e "import {commitment} from '$ROOT/packages/core/src/index.ts'; console.log(commitment($1,'$2','$3','$4'))"; }
wait_until() { local now; now=$(date +%s); if (( now < $1 )); then printf '   (waiting %ss for %s)\n' $(( $1 - now )) "$2"; sleep $(( $1 - now )); fi; }

step "Start the API (port $PORT, db $DB)"
(cd "$ROOT/services/api" && PORT=$PORT PCBX_DB=$DB PCBX_DEV_FAUCET=1 PCBX_VERIFIER_ADDRESS=$VERIFIER node src/main.ts) &
PID=$!
trap '[[ "${KEEP:-}" == 1 ]] || kill $PID 2>/dev/null' EXIT
for _ in $(seq 30); do curl -s "$A/health" >/dev/null && break; sleep 0.2; done
get /health
expect '{"ok":true}'

step "1. The registry was seeded (stand-in for ENS)"
get "/registry/sim.fabswarm.eth/text/agent-context"
expect "SIMULATED manufacturer …, block 1"
get "/registry/mill.fabswarm.eth/text/eth.fabswarm.pcb.ratecard"
expect 'the mill rate card {"base":50000000,…} as canonical JSON'

step "2. Fund the client (dev faucet) and store a file"
post /ledger/faucet "{\"address\":\"$CLIENT\",\"amount\":1000000000}"
expect '{"txId":"L-1"}  (10 HBAR = 1,000,000,000 tinybars)'
printf '   POST /files {"a":1}\n   → '; curl -s -X POST --data-binary '{"a":1}' "$A/files"; echo
expect "a keccak hash; GET /files/<hash> returns the same bytes"

NOW=$(date +%s); CD=$((NOW + 6)); RD=$((NOW + 12)); SD=$((NOW + 18))
step "3. Post a job with a 3 HBAR bounty (deadlines: commit +6s, reveal +12s, score +18s)"
post /jobs "{\"client\":\"$CLIENT\",\"draftHash\":\"$DRAFT\",\"rulesHash\":\"$RULES\",\"bounty\":300000000,\"commitDl\":$CD,\"revealDl\":$RD,\"scoreDl\":$SD}"
expect '{"jobId":1,…}; the bounty moved from the client into escrow:job:1'
get /ledger/balances

step "4. Two designers commit hashes of their layouts (nobody can see or copy the layouts yet)"
post /jobs/1/commit "{\"designer\":\"$D1\",\"commitment\":\"$(commitment 1 $D1 $L1 $S1)\"}"
post /jobs/1/commit "{\"designer\":\"$D2\",\"commitment\":\"$(commitment 1 $D2 $L2 $S2)\"}"
post /jobs/1/reveal "{\"designer\":\"$D1\",\"layoutHash\":\"$L1\",\"salt\":\"$S1\"}"
expect '{"code":"REVEAL_WINDOW"}: revealing before the commit deadline is refused'

wait_until $CD "the commit deadline"
step "5. Reveal: each designer shows its layout hash and salt; the board checks them against the commitment"
post /jobs/1/commit "{\"designer\":\"$MILL\",\"commitment\":\"$S1\"}"
expect '{"code":"COMMIT_CLOSED"}: too late to commit'
post /jobs/1/reveal "{\"designer\":\"$D2\",\"layoutHash\":\"$L2\",\"salt\":\"$S1\"}"
expect '{"code":"COMMIT_MISMATCH"}: wrong salt'
post /jobs/1/reveal "{\"designer\":\"$D2\",\"layoutHash\":\"$L2\",\"salt\":\"$S2\"}"
post /jobs/1/reveal "{\"designer\":\"$D1\",\"layoutHash\":\"$L1\",\"salt\":\"$S1\"}"
expect "both accepted; D2 revealed first (order 1), D1 second (order 2)"

step "6. The verifier scores both layouts with the SAME area: the earlier reveal (D2) must win the tie"
post /jobs/1/score "{\"designer\":\"$D1\",\"pass\":true,\"areaMm2\":812,\"reportHash\":\"$REPORT\",\"verifier\":\"$CLIENT\"}"
expect '{"code":"NOT_VERIFIER"}: only the configured verifier may score'
post /jobs/1/score "{\"designer\":\"$D1\",\"pass\":true,\"areaMm2\":812,\"reportHash\":\"$REPORT\",\"verifier\":\"$VERIFIER\"}"
post /jobs/1/score "{\"designer\":\"$D2\",\"pass\":true,\"areaMm2\":812,\"reportHash\":\"$REPORT\",\"verifier\":\"$VERIFIER\"}"
post /jobs/1/finalize "{\"caller\":\"$CLIENT\"}"
expect '{"code":"TOO_EARLY"}: the score deadline has not passed'

wait_until $SD "the score deadline"
step "7. Finalize: the bounty goes to the winner"
post /jobs/1/finalize "{\"caller\":\"$CLIENT\"}"
expect "winner = $D2 (equal area, earlier reveal)"
post /jobs/1/finalize "{\"caller\":\"$CLIENT\"}"
expect '{"code":"SETTLED"}: it pays exactly once'
get /ledger/balances
expect "client 700000000, D2 300000000, escrow:job:1 0"

step "8. The manufacturer marks the print started and done (simulated in phase 1)"
post /jobs/1/printing "{\"manufacturer\":\"$MILL\",\"paymentRef\":\"L-9\"}"
post /jobs/1/done "{\"manufacturer\":\"$MILL\",\"photoHash\":\"$PHOTO\"}"
get /jobs/1
expect '"state":"Done", the reveals, scores, winner and prints'

step "9. The event log: every step, in order (the website builds its timeline from this)"
printf '   → '; curl -s "$A/events?since=0" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).map(e=>e.type).join(" → ")))'
expect "Payment → Payment → JobPosted → Committed → Committed → Revealed → Revealed → Scored → Scored → Payment → Finalized → PrintStarted → PrintDone"

if [[ "${KEEP:-}" == 1 ]]; then step "Server still running at $A (pid $PID). Stop it with: kill $PID"; fi
