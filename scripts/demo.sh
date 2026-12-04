#!/usr/bin/env bash
# The whole phase-1 stack on your machine: API, verifier, two manufacturers (the honest mill and the cheating sim), three
# designer agents and the website. Needs Docker with the pcbx-pipeline:dev image (bash pipeline/test.sh builds it),
# Node 24 and `pnpm install`. Everything stops on Ctrl-C.
#
#   pnpm keys                  once: writes .env.local (git-ignored) with a key per agent
#   pnpm demo                  starts the stack, seeds it, then waits
#   pnpm autopilot             in a second terminal: a scripted client posts a job and runs the whole cycle
#   then open http://localhost:3000
#
# Options (environment): DEMO_NO_WEB=1 skips the website; DEMO_DB=path keeps the database between runs (default: a
# fresh temporary one); LLM_BASE_URL + LLM_MODEL (+ LLM_API_KEY) make the third designer use a language model,
# otherwise it uses the greedy strategy; PCBX_API_PORT (8787); logs are written to $LOG_DIR (default: a new temp dir).
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE="$(realpath -m "${PCBX_ENV_FILE:-.env.local}")"
[ -f "$ENV_FILE" ] || { echo "no $ENV_FILE: run 'pnpm keys' first" >&2; exit 1; }
docker image inspect "${PCBX_PIPELINE_IMAGE:-pcbx-pipeline:dev}" >/dev/null 2>&1 || { echo "the pipeline image is missing: run 'bash pipeline/test.sh' (it builds pcbx-pipeline:dev)" >&2; exit 1; }
# Sourced WITHOUT export: each process below is handed only its own key, never the whole set.
. "$ENV_FILE"
export PCBX_ENV_FILE="$ENV_FILE"

API_PORT="${PCBX_API_PORT:-8787}"
export PCBX_API_URL="http://localhost:$API_PORT"
LOG_DIR="${LOG_DIR:-$(mktemp -d)}"; mkdir -p "$LOG_DIR"
DB="${DEMO_DB:-$LOG_DIR/api.sqlite}"
PIDS=()
set -m  # every background job gets its own process group, so `pnpm`/`next dev` children are stopped with it
cleanup() {
  echo; echo "stopping..."
  for p in "${PIDS[@]}"; do kill -- "-$p" 2>/dev/null || kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
  docker ps -q --filter "name=^pcbx-" 2>/dev/null | xargs -r docker kill >/dev/null 2>&1 || true  # pipeline containers a killed agent left behind
}
trap cleanup EXIT INT TERM

addr_of() { node -e 'import("./scripts/src/keys.ts").then(async k=>{const env=k.parseEnv((await import("node:fs")).readFileSync(process.env.PCBX_ENV_FILE,"utf8"));console.log(k.parseActors(env,"pcbx.eth").find(x=>x.id===process.argv[1]).address)})' "$1"; }
start() { # name, then NAME=value assignments and the command; the child's environment is its own assignments plus PATH/HOME
  local name="$1"; shift
  ( exec env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" PCBX_API_URL="$PCBX_API_URL" ${PCBX_PIPELINE_IMAGE:+PCBX_PIPELINE_IMAGE="$PCBX_PIPELINE_IMAGE"} ${LLM_BASE_URL:+LLM_BASE_URL="$LLM_BASE_URL"} ${LLM_MODEL:+LLM_MODEL="$LLM_MODEL"} ${LLM_API_KEY:+LLM_API_KEY="$LLM_API_KEY"} "$@" ) >"$LOG_DIR/$name.log" 2>&1 &
  PIDS+=("$!"); echo "  started $name (log: $LOG_DIR/$name.log)"
}
wait_for() { for _ in $(seq 1 80); do curl -sf "$1" >/dev/null 2>&1 && return 0; sleep 0.25; done; echo "timed out waiting for $1 (see $LOG_DIR)" >&2; return 1; }

echo "logs: $LOG_DIR"
start api PORT="$API_PORT" PCBX_DB="$DB" PCBX_DEV_FAUCET=1 PCBX_OPERATOR_TOKEN="$PCBX_OPERATOR_TOKEN" PCBX_VERIFIER_ADDRESS="$(addr_of verifier)" node services/api/src/main.ts
wait_for "$PCBX_API_URL/health"
PCBX_API_URL="$PCBX_API_URL" node scripts/src/seed.ts

start verifier PCBX_AGENT_KEY="$PCBX_KEY_VERIFIER" PORT=8788 node services/verifier/src/main.ts
start mill PCBX_AGENT_KEY="$PCBX_KEY_MILL" node agents/manufacturer/src/main.ts --name mill.pcbx.eth --simulate --port 8791
start sim PCBX_AGENT_KEY="$PCBX_KEY_SIM" node agents/manufacturer/src/main.ts --name sim.pcbx.eth --simulate --cheat --port 8792
wait_for http://localhost:8788/health; wait_for http://localhost:8791/health; wait_for http://localhost:8792/health

HOMES="$LOG_DIR/kit-homes"
start d1-naive PCBX_AGENT_KEY="$PCBX_KEY_D1" PCBX_KIT_HOME="$HOMES/d1" node agents/designers/src/main.ts --strategy naive
start d2-greedy PCBX_AGENT_KEY="$PCBX_KEY_D2" PCBX_KIT_HOME="$HOMES/d2" node agents/designers/src/main.ts --strategy greedy
if [ -n "${LLM_BASE_URL:-}" ] && [ -n "${LLM_MODEL:-}" ]; then
  start d3-llm PCBX_AGENT_KEY="$PCBX_KEY_D3" PCBX_KIT_HOME="$HOMES/d3" node agents/designers/src/main.ts --strategy llm
else
  echo "  (LLM_BASE_URL/LLM_MODEL not set: the third designer uses the greedy strategy)"
  start d3-greedy PCBX_AGENT_KEY="$PCBX_KEY_D3" PCBX_KIT_HOME="$HOMES/d3" node agents/designers/src/main.ts --strategy greedy
fi

if [ -z "${DEMO_NO_WEB:-}" ]; then
  # The website gets the control panel switched on (it drives the client agent from the browser, localhost only) and the
  # path of the keys file: it reads only the client's key, server-side, and never sends it to the page.
  start web PORT=3000 PCBX_WEB_CONTROLS=1 PCBX_ENV_FILE="$ENV_FILE" PCBX_KIT_HOME="$HOMES/web" pnpm -F web dev:local
  wait_for http://localhost:3000/ || true
fi

echo
echo "stack is up: API $PCBX_API_URL, website http://localhost:3000  (control panel: http://localhost:3000/control)"
echo "open http://localhost:3000/control and click, or run in another terminal:  pnpm autopilot"
echo "Ctrl-C stops everything."
wait
