#!/usr/bin/env bash
# The whole stack on your machine: API, verifier, two manufacturers (the honest mill and the cheating sim), three
# designer agents and the website. Needs Docker with the fabswarm-pipeline:dev image (bash pipeline/test.sh builds it),
# Node 24 and `pnpm install`. Everything stops on Ctrl-C.
#
#   pnpm keys                  once: writes .env.local (git-ignored) with a key per agent
#   pnpm demo                  starts the stack, seeds it, then waits
#   pnpm autopilot             in a second terminal: a scripted client posts a job and runs the whole cycle
#   then open http://localhost:3000
#
# Options (environment): DEMO_NO_WEB=1 skips the website; DEMO_DB=path keeps the database between runs (default: a
# fresh temporary one, except in external mode, see below); PCBX_VERIFIER_STATE_FILE=path is the verifier's state file (consumed
# fee references and run counts; default: verifier-state.json under $LOG_DIR, or next to the database in external mode, so a restart
# there remembers them); LLM_BASE_URL + LLM_MODEL (+ LLM_API_KEY) make the third designer use a language model,
# otherwise it uses the greedy strategy; PCBX_API_PORT (8787 when run directly; the Makefile sets 8790); logs are written to $LOG_DIR (default: a new temp dir).
#
# PCBX_CHAIN=1 (`make demo-chain`) is chain mode: it first starts a local anvil (a free port, a block every second so block
# times track the wall clock), builds and deploys the JobBoard with the verifier's address, funds the actors from anvil's dev
# account, and then starts the same services pointed at it (PCBX_CHAIN_RPC_URL, PCBX_JOBBOARD_ADDRESS, PCBX_CHAIN_START_BLOCK = the
# deployment block, read after deploying and handed to every process and .env.chain; PCBX_CHAIN_UNITS=scaled: one port unit is 10^10 wei, tinybar-sized, so the website's HBAR amounts read right). There is no faucet and no
# explorer (PCBX_EXPLORER_TX_URL stays unset). The values the autopilot needs go to .env.chain: `make autopilot-chain`.
# Chain mode also needs Foundry (anvil, forge) and solc on PATH. PCBX_CHAIN_PORT picks anvil's port.
#
# PCBX_MILL_MACHINE=marlin|grbl starts the honest mill on a REAL machine instead of --simulate (docs/MILL-RUNBOOK.md): it needs
# PCBX_MACHINE_CONFIG (the machine's JSON config; see packages/machine/examples/ender3-marlin.json) and optionally PCBX_ARMED_FILE. The
# serial port is opened only when a paid print starts, and nothing moves until the operator arms it. The cheating sim stays simulated.
# PCBX_MILL_MACHINE=manual: an OPERATOR makes the board (agents/manufacturer/src/manual.ts). A paid print writes its fab files to
# $PCBX_MANUAL_DIR/job-<id>/ (default data/manual) and waits for photo.jpg or photo.png of the finished board there; that photo's
# hash is the PrintDone on chain. This program drives no machine in this mode.
# PCBX_CHAIN_EXTERNAL=1 (`make demo-external`, or `PCBX_CHAIN_EXTERNAL=1 make demo-chain`) is chain mode on a chain that ALREADY exists
# (Hedera testnet on the day): it spawns no anvil, builds and deploys nothing and funds nobody. It reads PCBX_CHAIN_RPC_URL,
# PCBX_JOBBOARD_ADDRESS, PCBX_CHAIN_UNITS (native|hedera; scaled only on anvil), PCBX_CHAIN_START_BLOCK (required unless chain 31337)
# and optionally PCBX_CHAIN_ID, PCBX_MIN_BALANCE, PCBX_EXPLORER_TX_URL and the indexer's PCBX_CHAIN_POLL_MS / _MAX_LAG / _CONFIRMATIONS, from the shell
# or a file loaded into the shell on purpose (never from the keys file: that is refused). scripts/src/external-check.ts then checks the chain id, the units, that the contract has code
# and that its verifier() is the verifier actor, and prints a table of every actor's balance: an empty actor stops the run with the
# address to fund (read-only: it never signs). PCBX_CHAIN_START_BLOCK is handed to EVERY chain-mode process (API, verifier, manufacturers,
# designers, website) and written to .env.chain: a reader without it would scan the chain from block 0. The API database is a PERSISTENT
# file per chain and contract (data/api-chain-<chainId>-<contract>.sqlite; override with DEMO_DB), so a restart resumes where the indexer
# stopped. The first catch-up on a live chain can take many minutes: the wait for /health keeps going while the indexer makes progress
# (it prints indexedBlock/head) and gives up only after PCBX_WAIT_STALL_SECONDS (default 300) without progress. The registry is seeded
# BEFORE that wait (the indexer labels payments by the registered payees when it reads them). PCBX_ALLOW_MAINNET=1 (chain 295 only,
# real HBAR) is passed on when set. See docs/HEDERA-RUNBOOK.md.
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE="$(realpath -m "${PCBX_ENV_FILE:-.env.local}")"
[ -f "$ENV_FILE" ] || { echo "no $ENV_FILE: run 'pnpm keys' first" >&2; exit 1; }
# The keys file holds keys only. A chain setting in it would send later runs (the autopilot, the seed) to that chain unasked:
# refused here, in every mode. The chain settings come from the shell (or a file loaded into it on purpose: set -a; . ./.env.hedera; set +a).
node scripts/src/chain-env.ts || exit 1
# Sourced WITHOUT export: each process below is handed only its own key, never the whole set.
. "$ENV_FILE"
export PCBX_ENV_FILE="$ENV_FILE"
EXTERNAL=""; [ -z "${PCBX_CHAIN_EXTERNAL:-}" ] || [ "$PCBX_CHAIN_EXTERNAL" = 0 ] || EXTERNAL=1
# x402 settles on Hedera testnet through a facilitator: it needs a real chain, never the local ledger or an anvil.
[ "${PCBX_PAYMENTS:-}" != x402 ] || [ -n "$EXTERNAL" ] || { echo "PCBX_PAYMENTS=x402 needs 'make demo-external' (Hedera testnet): the facilitator cannot settle on a local ledger or anvil" >&2; exit 1; }
if [ -n "$EXTERNAL" ]; then
  PCBX_CHAIN=1
  # first of all, before Docker or anything else is touched: is the chain configured? (no network here)
  node scripts/src/external-check.ts --config-only || exit 1
fi
docker image inspect "${PCBX_PIPELINE_IMAGE:-fabswarm-pipeline:dev}" >/dev/null 2>&1 || { echo "the pipeline image is missing: run 'bash pipeline/test.sh' (it builds fabswarm-pipeline:dev)" >&2; exit 1; }

API_PORT="${PCBX_API_PORT:-8787}"
export PCBX_API_URL="http://localhost:$API_PORT"
# DEMO_REMOTE_API=<https url>: only the AGENTS (verifier, mill, sim, designers) run here, against an API that already runs somewhere else (the public
# one on the Hetzner box, through its tunnel): no API of its own, no seed, no website. That API is read-only to strangers; its write token
# (PCBX_API_TOKEN here, PCBX_WRITE_TOKEN there) is what lets these agents store their files and signed quote verdicts on it. docs/HOSTING.md.
REMOTE_API="${DEMO_REMOTE_API:-}"
if [ -n "$REMOTE_API" ]; then
  [ -n "$EXTERNAL" ] || { echo "DEMO_REMOTE_API only works on the external chain: run it as 'DEMO_REMOTE_API=<url> make demo-external'" >&2; exit 1; }
  case "$REMOTE_API" in https://*|http://localhost|http://localhost:*|http://localhost/*|http://127.0.0.1|http://127.0.0.1:*|http://127.0.0.1/*) ;; *) echo "DEMO_REMOTE_API must be an https:// URL (the tunnel of the public API), got '$REMOTE_API'" >&2; exit 1 ;; esac
  [ -n "${PCBX_API_TOKEN:-}" ] || { echo "DEMO_REMOTE_API needs PCBX_API_TOKEN in the shell: the public API's write token (without it the agents cannot store a file there)" >&2; exit 1; }
  export PCBX_API_URL="${REMOTE_API%/}"
fi
LOG_DIR="${LOG_DIR:-$(mktemp -d)}"; mkdir -p "$LOG_DIR"
DB="${DEMO_DB:-$LOG_DIR/api.sqlite}"
VERIFIER_STATE="${PCBX_VERIFIER_STATE_FILE:-$LOG_DIR/verifier-state.json}"
PIDS=()
LAST_PID=""
WROTE_ENV_CHAIN=""
X402_MILL=(); X402_SIM=()
CHAIN_ENV=()  # chain-mode variables, handed to every service that talks to the chain (empty in phase 1)
set -m  # every background job gets its own process group, so `pnpm`/`next dev` children are stopped with it
cleanup() {
  echo; echo "stopping..."
  for p in "${PIDS[@]}"; do kill -- "-$p" 2>/dev/null || kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
  docker ps -q --filter "name=^fabswarm-" 2>/dev/null | xargs -r docker kill >/dev/null 2>&1 || true  # pipeline containers a killed agent left behind
  [ -z "$WROTE_ENV_CHAIN" ] || rm -f .env.chain  # only the file THIS run wrote: another run's stack may be using the one on disk
}
trap cleanup EXIT INT TERM

addr_of() { node -e 'import("./scripts/src/keys.ts").then(async k=>{const env=k.parseEnv((await import("node:fs")).readFileSync(process.env.PCBX_ENV_FILE,"utf8"));console.log(k.parseActors(env,"fabswarm.eth").find(x=>x.id===process.argv[1]).address)})' "$1"; }
start() { # name, then NAME=value assignments and the command; the child's environment is its own assignments plus PATH/HOME
  local name="$1"; shift
  ( exec env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" PCBX_API_URL="$PCBX_API_URL" ${PCBX_PIPELINE_IMAGE:+PCBX_PIPELINE_IMAGE="$PCBX_PIPELINE_IMAGE"} ${LLM_BASE_URL:+LLM_BASE_URL="$LLM_BASE_URL"} ${LLM_MODEL:+LLM_MODEL="$LLM_MODEL"} ${LLM_API_KEY:+LLM_API_KEY="$LLM_API_KEY"} ${REMOTE_API:+${PCBX_API_TOKEN:+PCBX_API_TOKEN="$PCBX_API_TOKEN"}} ${CHAIN_ENV[@]+"${CHAIN_ENV[@]}"} "$@" ) >"$LOG_DIR/$name.log" 2>&1 &
  LAST_PID="$!"; PIDS+=("$LAST_PID"); echo "  started $name (log: $LOG_DIR/$name.log)"
}
free_port() { node -e 'const s=require("node:net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
# `.env.chain` for `make autopilot-chain` in a second terminal: NAME=value arguments, no keys. (%q: the file is sourced by the shell,
# and a URL may hold & or $.) Only the file THIS run wrote is removed on exit.
write_env_chain() { ( umask 077; : >.env.chain; for kv in "$@"; do printf '%s=%q\n' "${kv%%=*}" "${kv#*=}" >>.env.chain; done ); WROTE_ENV_CHAIN=1; }
# Any HTTP answer at all (404 and 503 included: no -f) means the server is listening. Fails early when the process is gone.
wait_for_any() { for _ in $(seq 1 "${2:-80}"); do curl -s -o /dev/null -m 2 "$1" 2>/dev/null && return 0; if [ -n "${3:-}" ] && ! kill -0 "$3" 2>/dev/null; then break; fi; sleep 0.25; done; echo "nothing answered at $1 (see $LOG_DIR)" >&2; return 1; }
# 200 from /health in chain mode = the indexer has caught up: waits while it makes progress, prints indexedBlock/head, gives up after
# PCBX_WAIT_STALL_SECONDS (argument 2, in seconds, is the default) without progress.
# On Windows (Git Bash) $LAST_PID is the shell's own process id, which node cannot see: pass the Windows id (/proc/<pid>/winpid).
wait_indexed() {
  local pid="$LAST_PID"; [ -r "/proc/$pid/winpid" ] && pid="$(cat "/proc/$pid/winpid")"
  PCBX_WAIT_STALL_SECONDS="${PCBX_WAIT_STALL_SECONDS:-$2}" node scripts/src/wait-health.ts "$1" --pid "$pid" || { echo "(see $LOG_DIR/api.log)" >&2; return 1; }
}
wait_for() { for _ in $(seq 1 "${2:-80}"); do curl -sf "$1" >/dev/null 2>&1 && return 0; sleep 0.25; done; echo "timed out waiting for $1 (see $LOG_DIR)" >&2; return 1; }

echo "logs: $LOG_DIR"
# The API's port must be free. If anything answers there (another program, or an API left from an earlier run), the API
# started below cannot bind it, and the agents and the website would read that other thing instead.
if [ -z "$REMOTE_API" ] && curl -s -o /dev/null -m 2 "$PCBX_API_URL/health"; then
  echo "port $API_PORT is already in use: something answers at $PCBX_API_URL. Stop it, or run the same command again with a free port in front of it: PCBX_API_PORT=$(free_port)" >&2; exit 1
fi
if [ -n "$EXTERNAL" ]; then
  # An existing chain: no anvil, no build, no deployment, no funding. The check below only reads (and never prints a key).
  node scripts/src/external-check.ts --chain-id-file "$LOG_DIR/chain-id" || { echo "not starting: fix what is listed above (docs/HEDERA-RUNBOOK.md), then run again" >&2; exit 1; }
  CHAIN_ID="$(tr -dc '0-9' <"$LOG_DIR/chain-id" 2>/dev/null || true)"
  [ -n "$CHAIN_ID" ] || { echo "the check did not report the chain id (see above)" >&2; exit 1; }
  CHAIN_RPC="$PCBX_CHAIN_RPC_URL"; CHAIN_ADDRESS="$(tr 'A-F' 'a-f' <<<"${PCBX_JOBBOARD_ADDRESS#0x}")"; CHAIN_ADDRESS="0x$CHAIN_ADDRESS"
  # The deployment block goes to EVERY chain-mode process: a reader without it would scan the chain from block 0. Only chain 31337
  # may leave it unset (external-check allowed that); then 0 is passed explicitly.
  CHAIN_START="${PCBX_CHAIN_START_BLOCK:-0}"
  CHAIN_ENV=(PCBX_CHAIN_RPC_URL="$CHAIN_RPC" PCBX_JOBBOARD_ADDRESS="$CHAIN_ADDRESS" PCBX_CHAIN_UNITS="$PCBX_CHAIN_UNITS" PCBX_CHAIN_START_BLOCK="$CHAIN_START")
  ENV_CHAIN_VARS=("${CHAIN_ENV[@]}" PCBX_API_URL="$PCBX_API_URL")
  # ENS registry (PCBX_REGISTRY=ens): every service and the autopilot read names, rules and rate cards from ENS themselves.
  if [ "${PCBX_REGISTRY:-}" = ens ]; then
    for v in PCBX_REGISTRY PCBX_ENS_ROOT PCBX_ENS_FROM_BLOCK PCBX_ENS_RPC_URL; do
      [ -z "${!v:-}" ] || { CHAIN_ENV+=("$v=${!v}"); ENV_CHAIN_VARS+=("$v=${!v}"); }
    done
  fi
  # x402 (PCBX_PAYMENTS=x402): the verifier fee and the print are signed Hedera transfers settled by the facilitator. No secret in
  # these (the keys stay in each process's own PCBX_AGENT_KEY). PCBX_X402_FEE_PAYERS is the facilitator's fee payer from its
  # /supported, checked by a human (the buyer refuses any other); there is no default on purpose.
  X402_MILL=(); X402_SIM=()
  if [ "${PCBX_PAYMENTS:-}" = x402 ]; then
    [ -n "${PCBX_X402_FEE_PAYERS:-}" ] || { echo "PCBX_PAYMENTS=x402 needs PCBX_X402_FEE_PAYERS (the facilitator's fee payer accounts, e.g. 0.0.9185802 from https://x402.org/facilitator/supported)" >&2; exit 1; }
    X402_VARS=(PCBX_PAYMENTS=x402 PCBX_X402_FACILITATOR_URL="${PCBX_X402_FACILITATOR_URL:-https://x402.org/facilitator}" PCBX_X402_FEE_PAYERS="$PCBX_X402_FEE_PAYERS" PCBX_X402_MAX_TINYBARS="${PCBX_X402_MAX_TINYBARS:-500000000}")
    [ -z "${PCBX_MIRROR_URL:-}" ] || X402_VARS+=(PCBX_MIRROR_URL="$PCBX_MIRROR_URL")
    CHAIN_ENV+=("${X402_VARS[@]}"); ENV_CHAIN_VARS+=("${X402_VARS[@]}")
  fi
  # PrintEscrow and Ratings next to the board (scripts/src/escrow-deploy.ts, ratings-deploy.ts): every chain-mode process and the
  # autopilot get them, so the manufacturer's PrintDone marks the lock delivered, the API reads locks, and the client reads ratings.
  # An escrow only holds native-HBAR prints: with PCBX_PAYMENTS=x402 the print bypasses it.
  for v in PCBX_ESCROW_ADDRESS PCBX_RATINGS_ADDRESS; do
    [ -z "${!v:-}" ] || { CHAIN_ENV+=("$v=${!v}"); ENV_CHAIN_VARS+=("$v=${!v}"); }
  done
  [ -z "${PCBX_ESCROW_ADDRESS:-}" ] || [ "${PCBX_PAYMENTS:-}" != x402 ] || echo "  note: PCBX_PAYMENTS=x402 pays the print directly; PCBX_ESCROW_ADDRESS is not used for it" >&2
  API_EXTRA=()  # settings only the API reads
  [ -z "${PCBX_CHAIN_ID:-}" ] || { CHAIN_ENV+=(PCBX_CHAIN_ID="$PCBX_CHAIN_ID"); ENV_CHAIN_VARS+=(PCBX_CHAIN_ID="$PCBX_CHAIN_ID"); }
  [ "${PCBX_ALLOW_MAINNET:-}" != 1 ] || { CHAIN_ENV+=(PCBX_ALLOW_MAINNET=1); ENV_CHAIN_VARS+=(PCBX_ALLOW_MAINNET=1); }  # chain 295 only: refused everywhere without it
  [ -z "${PCBX_CHAIN_POLL_MS:-}" ] || API_EXTRA+=(PCBX_CHAIN_POLL_MS="$PCBX_CHAIN_POLL_MS")
  [ -z "${PCBX_CHAIN_MAX_LAG:-}" ] || API_EXTRA+=(PCBX_CHAIN_MAX_LAG="$PCBX_CHAIN_MAX_LAG")
  [ -z "${PCBX_CHAIN_CONFIRMATIONS:-}" ] || API_EXTRA+=(PCBX_CHAIN_CONFIRMATIONS="$PCBX_CHAIN_CONFIRMATIONS")
  # A persistent database per chain and contract (an indexer that restarted from the start block on every run would never catch up on a
  # live chain), and the verifier's state file next to it. DEMO_DB / PCBX_VERIFIER_STATE_FILE override. The API refuses a database
  # that was indexed for another contract.
  [ -n "${DEMO_DB:-}" ] || DB="data/api-chain-$CHAIN_ID-$CHAIN_ADDRESS.sqlite"
  [ -n "${PCBX_VERIFIER_STATE_FILE:-}" ] || VERIFIER_STATE="${DB%.sqlite}.verifier-state.json"
  mkdir -p "$(dirname "$DB")"
  # The x402 claim stores (spent payments) live next to the database and survive restarts: one per payee, never shared.
  if [ "${PCBX_PAYMENTS:-}" = x402 ]; then
    X402_MILL=(PCBX_X402_CLAIMS_FILE="${DB%.sqlite}.mill.x402-claims.json"); X402_SIM=(PCBX_X402_CLAIMS_FILE="${DB%.sqlite}.sim.x402-claims.json")
  fi
  echo "  external chain $CHAIN_ID: JobBoard $CHAIN_ADDRESS from block $CHAIN_START, units $PCBX_CHAIN_UNITS (nothing deployed, nobody funded)"
  echo "  database $DB, verifier state $VERIFIER_STATE (kept between runs)"
  # for `make autopilot-chain` in a second terminal (an RPC URL, a contract address, the start block and the units: no keys)
  write_env_chain "${ENV_CHAIN_VARS[@]}"
  if [ -n "$REMOTE_API" ]; then
    echo "  the API is REMOTE ($PCBX_API_URL): no API, seed or website here; the agents store their files on it with PCBX_API_TOKEN"
    # A real 2xx (wait_for is curl -sf: a Cloudflare error page for a dead tunnel is not "up"), the contract this run uses, and one test upload with the token.
    wait_for "$PCBX_API_URL/ledger/balances" 40 || exit 1
    REMOTE_CONTRACT="$(curl -s -m 20 "$PCBX_API_URL/health" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(String(JSON.parse(s).contract||"").toLowerCase())}catch{console.log("")}})')"
    [ "$REMOTE_CONTRACT" = "$CHAIN_ADDRESS" ] || { echo "the remote API at $PCBX_API_URL serves contract '${REMOTE_CONTRACT:-none}', not $CHAIN_ADDRESS: wrong URL, or a different chain in this shell" >&2; exit 1; }
    UPLOAD_CODE="$(printf 'fabswarm-remote-check' | curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/octet-stream' -H "Authorization: Bearer $PCBX_API_TOKEN" --data-binary @- "$PCBX_API_URL/files")"
    [ "$UPLOAD_CODE" = 200 ] || { echo "the remote API refused the write token (HTTP ${UPLOAD_CODE:-none} for a test upload): is PCBX_API_TOKEN the box's PCBX_WRITE_TOKEN?" >&2; exit 1; }
  else
  start api PORT="$API_PORT" PCBX_DB="$DB" PCBX_OPERATOR_TOKEN="$PCBX_OPERATOR_TOKEN" ${API_EXTRA[@]+"${API_EXTRA[@]}"} node services/api/src/main.ts
  # The registry must be populated BEFORE the indexer has read the payments (it labels each one by the registered payees as it reads it):
  # wait until the API answers anything (it answers 503 while the indexer catches up), seed, and only then wait for the 200.
  wait_for_any "$PCBX_API_URL/health" 480 "$LAST_PID"
  PCBX_API_URL="$PCBX_API_URL" PCBX_CHAIN_RPC_URL="$CHAIN_RPC" node scripts/src/seed.ts
  # A first catch-up on a live chain can take many minutes: wait while the indexer makes progress, not for a fixed time.
  wait_indexed "$PCBX_API_URL/health" 300
  fi
elif [ -n "${PCBX_CHAIN:-}" ]; then
  command -v anvil >/dev/null && command -v forge >/dev/null && command -v solc >/dev/null || { echo "chain mode needs Foundry (anvil, forge) and solc on PATH" >&2; exit 1; }
  CHAIN_PORT="${PCBX_CHAIN_PORT:-$(free_port)}"
  CHAIN_RPC="http://127.0.0.1:$CHAIN_PORT"
  start anvil anvil --port "$CHAIN_PORT" --host 127.0.0.1 --chain-id 31337 --block-time 1 --silent
  ANVIL_UP=""
  for _ in $(seq 1 80); do curl -sf -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' "$CHAIN_RPC" >/dev/null 2>&1 && { ANVIL_UP=1; break; }; sleep 0.25; done
  [ -n "$ANVIL_UP" ] || { echo "anvil did not start on port $CHAIN_PORT (is PCBX_CHAIN_PORT taken? see $LOG_DIR/anvil.log)" >&2; exit 1; }
  echo "building the JobBoard contract..."
  # FOUNDRY_SOLC wins when the shell already sets it. Otherwise the solc on PATH; on Windows (Git Bash) `command -v` drops the
  # .exe, and native forge cannot find the file without it.
  SOLC="${FOUNDRY_SOLC:-$(command -v solc)}"
  case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) case "$SOLC" in *.exe) ;; *) [ -f "$SOLC.exe" ] && SOLC="$SOLC.exe" ;; esac ;; esac
  ( cd contracts && FOUNDRY_SOLC="$SOLC" forge build >"$LOG_DIR/forge.log" 2>&1 ) || { echo "forge build failed (see $LOG_DIR/forge.log)" >&2; exit 1; }
  SETUP="$(PCBX_ENV_FILE="$ENV_FILE" PCBX_CHAIN_RPC_URL="$CHAIN_RPC" PCBX_CHAIN_UNITS=scaled node scripts/src/chain-setup.ts 2>"$LOG_DIR/chain-setup.log")" || { cat "$LOG_DIR/chain-setup.log" >&2; exit 1; }
  CHAIN_ADDRESS="$(sed -n 's/^PCBX_JOBBOARD_ADDRESS=//p' <<<"$SETUP")"; CHAIN_START="$(sed -n 's/^PCBX_CHAIN_START_BLOCK=//p' <<<"$SETUP")"
  [ -n "$CHAIN_ADDRESS" ] && [ -n "$CHAIN_START" ] || { echo "chain-setup printed no contract (see $LOG_DIR/chain-setup.log)" >&2; exit 1; }
  echo "  JobBoard $CHAIN_ADDRESS (block $CHAIN_START) on $CHAIN_RPC, actors funded (log: $LOG_DIR/chain-setup.log)"
  # the deployment block, read from the deployment itself, goes to every chain-mode process (and to .env.chain)
  CHAIN_ENV=(PCBX_CHAIN_RPC_URL="$CHAIN_RPC" PCBX_JOBBOARD_ADDRESS="$CHAIN_ADDRESS" PCBX_CHAIN_UNITS=scaled PCBX_CHAIN_START_BLOCK="$CHAIN_START")
  # for `make autopilot-chain` in a second terminal (a local RPC URL, a contract address and the start block: no secrets)
  write_env_chain "${CHAIN_ENV[@]}" PCBX_API_URL="$PCBX_API_URL"
  start api PORT="$API_PORT" PCBX_DB="$DB" PCBX_OPERATOR_TOKEN="$PCBX_OPERATOR_TOKEN" node services/api/src/main.ts
  # seed BEFORE the indexer has caught up (see above), then wait for the 200 (a minute without progress is a failure here)
  wait_for_any "$PCBX_API_URL/health" 240 "$LAST_PID"
  PCBX_API_URL="$PCBX_API_URL" PCBX_CHAIN_RPC_URL="$CHAIN_RPC" node scripts/src/seed.ts
  wait_indexed "$PCBX_API_URL/health" 60
else
  start api PORT="$API_PORT" PCBX_DB="$DB" PCBX_DEV_FAUCET=1 PCBX_OPERATOR_TOKEN="$PCBX_OPERATOR_TOKEN" PCBX_VERIFIER_ADDRESS="$(addr_of verifier)" node services/api/src/main.ts
  wait_for "$PCBX_API_URL/health"
  PCBX_API_URL="$PCBX_API_URL" node scripts/src/seed.ts
fi

MILL_ARGS=(--simulate); MILL_ENV=()
if [ -n "${PCBX_MILL_MACHINE:-}" ]; then
  case "$PCBX_MILL_MACHINE" in marlin|grbl|manual) ;; *) echo "PCBX_MILL_MACHINE must be marlin, grbl or manual, got '$PCBX_MILL_MACHINE'" >&2; exit 1;; esac
fi
if [ "${PCBX_MILL_MACHINE:-}" = manual ]; then
  MANUAL_DIR="${PCBX_MANUAL_DIR:-$PWD/data/manual}"
  MILL_ARGS=(--machine manual); MILL_ENV=(PCBX_MANUAL_DIR="$MANUAL_DIR" PCBX_DATA_DIR="${PCBX_DATA_DIR:-$PWD/data}")
  echo "  the honest mill is MANUAL: a paid print's fab files go to $MANUAL_DIR/job-<id>/, and PrintDone waits for the operator's photo of the finished board there; the sim stays simulated"
elif [ -n "${PCBX_MILL_MACHINE:-}" ]; then
  { [ -n "${PCBX_MACHINE_CONFIG:-}" ] && [ -f "$PCBX_MACHINE_CONFIG" ]; } || { echo "PCBX_MILL_MACHINE=$PCBX_MILL_MACHINE needs PCBX_MACHINE_CONFIG: the path of the machine's JSON config (packages/machine/examples/ender3-marlin.json is the template)" >&2; exit 1; }
  MILL_ARGS=(--machine "$PCBX_MILL_MACHINE"); MILL_ENV=(PCBX_MACHINE_CONFIG="$PCBX_MACHINE_CONFIG")
  [ -z "${PCBX_ARMED_FILE:-}" ] || MILL_ENV+=(PCBX_ARMED_FILE="$PCBX_ARMED_FILE")
  echo "  the honest mill is a REAL $PCBX_MILL_MACHINE machine (config $PCBX_MACHINE_CONFIG): a paid print waits for the operator to arm it; the sim stays simulated"
fi
start verifier PCBX_AGENT_KEY="$PCBX_KEY_VERIFIER" PORT=8788 PCBX_VERIFIER_STATE_FILE="$VERIFIER_STATE" node services/verifier/src/main.ts
VERIFIER_PID="$LAST_PID"
start mill PCBX_AGENT_KEY="$PCBX_KEY_MILL" ${X402_MILL[@]+"${X402_MILL[@]}"} ${MILL_ENV[@]+"${MILL_ENV[@]}"} node agents/manufacturer/src/main.ts --name mill.fabswarm.eth "${MILL_ARGS[@]}" --port 8791
MILL_PID="$LAST_PID"
start sim PCBX_AGENT_KEY="$PCBX_KEY_SIM" ${X402_SIM[@]+"${X402_SIM[@]}"} node agents/manufacturer/src/main.ts --name sim.fabswarm.eth --simulate --cheat --port 8792
SIM_PID="$LAST_PID"
# A manufacturer reads the whole board before it listens (resume), and on a live chain its first read fetches every log since the
# deployment block, 1,000 blocks per request: 35 s for a 3-day-old contract on Hedera (6 Dec), longer each day. Wait while the
# process lives (up to about 10 minutes), not a fixed 20 s.
wait_for_any http://localhost:8788/health 2400 "$VERIFIER_PID"; wait_for_any http://localhost:8791/health 2400 "$MILL_PID"; wait_for_any http://localhost:8792/health 2400 "$SIM_PID"

HOMES="$LOG_DIR/kit-homes"
start d1-naive PCBX_AGENT_KEY="$PCBX_KEY_D1" PCBX_KIT_HOME="$HOMES/d1" node agents/designers/src/main.ts --strategy naive
start d2-greedy PCBX_AGENT_KEY="$PCBX_KEY_D2" PCBX_KIT_HOME="$HOMES/d2" node agents/designers/src/main.ts --strategy greedy
if [ -n "${LLM_BASE_URL:-}" ] && [ -n "${LLM_MODEL:-}" ]; then
  start d3-llm PCBX_AGENT_KEY="$PCBX_KEY_D3" PCBX_KIT_HOME="$HOMES/d3" node agents/designers/src/main.ts --strategy llm
else
  echo "  (LLM_BASE_URL/LLM_MODEL not set: the third designer uses the greedy strategy)"
  start d3-greedy PCBX_AGENT_KEY="$PCBX_KEY_D3" PCBX_KIT_HOME="$HOMES/d3" node agents/designers/src/main.ts --strategy greedy
fi

if [ -z "${DEMO_NO_WEB:-}" ] && [ -z "$REMOTE_API" ]; then
  # The website gets the control panel switched on (it drives the client agent from the browser, localhost only) and the
  # path of the keys file: it reads only the client's key, server-side, and never sends it to the page.
  start web PORT=3000 PCBX_WEB_CONTROLS=1 PCBX_ENV_FILE="$ENV_FILE" PCBX_KIT_HOME="$HOMES/web" ${EXTERNAL:+${PCBX_EXPLORER_TX_URL:+PCBX_EXPLORER_TX_URL="$PCBX_EXPLORER_TX_URL"}} pnpm -F web dev:local
  wait_for http://localhost:3000/ || true
fi

echo
if [ -n "$REMOTE_API" ]; then
  echo "agents are up against the REMOTE API $PCBX_API_URL (contract $CHAIN_ADDRESS): verifier, mill, sim and the designers wait for jobs; post one from the public site's control panel"
elif [ -n "$EXTERNAL" ]; then
  echo "stack is up in CHAIN MODE on an EXISTING chain (contract $CHAIN_ADDRESS): API $PCBX_API_URL, website http://localhost:3000  (control panel: http://localhost:3000/control)"
  echo "open http://localhost:3000/control and click, or run in another terminal:  make autopilot-chain"
elif [ -n "${PCBX_CHAIN:-}" ]; then
  echo "stack is up in CHAIN MODE (anvil $CHAIN_RPC, contract $CHAIN_ADDRESS): API $PCBX_API_URL, website http://localhost:3000  (control panel: http://localhost:3000/control)"
  echo "open http://localhost:3000/control and click, or run in another terminal:  make autopilot-chain"
else
  echo "stack is up: API $PCBX_API_URL, website http://localhost:3000  (control panel: http://localhost:3000/control)"
  echo "open http://localhost:3000/control and click, or run in another terminal:  pnpm autopilot"
fi
echo "Ctrl-C stops everything."
wait
