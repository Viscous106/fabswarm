# fabswarm: run and test the phase-1 app. `make` (or `make help`) lists everything.
#
# First time:      make install image keys
# Try the app:     make demo          (terminal 1: the whole stack + website on http://localhost:3000)
#                  make autopilot     (terminal 2: a scripted client runs one full cycle, about 3 minutes)
# Test it:         make test          (fast, no Docker)      make e2e   (real KiCad pipeline, needs Docker)
#
# Needs: Node >= 24, pnpm, Docker (for the pipeline image: verify, export and the designers' KiCad steps).

.DEFAULT_GOAL := help
ENV_FILE ?= .env.local
IMAGE ?= fabswarm-pipeline:dev
export PCBX_ENV_FILE := $(ENV_FILE)
# The API listens on 8790, not 8787: other tools commonly hold 8787 (the website once crashed answering to one). Every make
# target below agrees on this port; override with `PCBX_API_PORT=9000 make demo` (the URL follows) or set PCBX_API_URL yourself.
PCBX_API_PORT ?= 8790
export PCBX_API_PORT
export PCBX_API_URL ?= http://localhost:$(PCBX_API_PORT)

# The phase-1 targets (demo, autopilot, web) must not follow chain settings that happen to be exported in the shell: an exported
# PCBX_CHAIN_RPC_URL would make `make autopilot` post on that chain with the client key, and `make demo` hand it to the seed (which then
# skips the faucet). They run under this prefix instead. The chain targets (demo-chain, demo-external) keep the shell's settings on
# purpose; autopilot-chain starts clean and takes exactly what .env.chain says.
NOCHAIN := env -u PCBX_CHAIN -u PCBX_CHAIN_EXTERNAL -u PCBX_CHAIN_RPC_URL -u PCBX_JOBBOARD_ADDRESS -u PCBX_CHAIN_ID -u PCBX_CHAIN_UNITS -u PCBX_CHAIN_START_BLOCK -u PCBX_CHAIN_POLL_MS -u PCBX_CHAIN_MAX_LAG -u PCBX_CHAIN_CONFIRMATIONS -u PCBX_CHAIN_JOBS_CACHE_MS -u PCBX_CHAIN_INDEX_WAIT_SECONDS -u PCBX_CHAIN_PORT -u PCBX_ALLOW_MAINNET -u PCBX_EXPLORER_TX_URL

.PHONY: help install image keys seed demo demo-chain demo-external autopilot autopilot-chain web test check typecheck test-pipeline smoke e2e test-all web-build clean

help: ## show this list
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z_-]+:.*## / {printf "  \033[1mmake %-14s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## install the JavaScript dependencies
	pnpm install

image: ## build the KiCad + Freerouting pipeline image (first build downloads ~2 GB, then it is cached)
	docker build -t $(IMAGE) pipeline

$(ENV_FILE):
	pnpm keys

keys: $(ENV_FILE) ## create $(ENV_FILE) with a throwaway key per agent (never overwrites an existing one)

demo: $(ENV_FILE) ## start the whole stack: API, verifier, two manufacturers, three designers, website. Ctrl-C stops it
	@docker image inspect $(IMAGE) >/dev/null 2>&1 || { echo "pipeline image missing: run 'make image' first"; exit 1; }
	$(NOCHAIN) bash scripts/demo.sh

demo-chain: $(ENV_FILE) ## like 'make demo', but the job board is a contract and payments are transactions on a local anvil (needs Foundry)
	@docker image inspect $(IMAGE) >/dev/null 2>&1 || { echo "pipeline image missing: run 'make image' first"; exit 1; }
	PCBX_CHAIN=1 bash scripts/demo.sh

demo-external: $(ENV_FILE) ## like 'make demo-chain' on a chain that already exists (Hedera testnet): deploys and funds nothing, checks it all first (docs/HEDERA-RUNBOOK.md)
	@docker image inspect $(IMAGE) >/dev/null 2>&1 || { echo "pipeline image missing: run 'make image' first"; exit 1; }
	PCBX_CHAIN_EXTERNAL=1 bash scripts/demo.sh

autopilot-chain: $(ENV_FILE) ## (second terminal, while 'make demo-chain' or 'make demo-external' runs) the same scripted client, signing on that chain
	@test -f .env.chain || { echo "no .env.chain: start 'make demo-chain' (or 'make demo-external') first"; exit 1; }
	$(NOCHAIN) bash -c 'set -a; . ./.env.chain; set +a; pnpm autopilot'

autopilot: $(ENV_FILE) ## (second terminal, while 'make demo' runs) a scripted client posts a job and runs the full cycle
	$(NOCHAIN) pnpm autopilot

web: ## the website alone, against a running API (default http://localhost:8790, the port 'make demo' uses)
	$(NOCHAIN) pnpm -F web dev

web-build: ## production build of the website
	pnpm -F web build

test: ## every unit test (fast, no Docker), plus the market cycle on a local anvil with a fake pipeline (needs Foundry)
	pnpm -r --workspace-concurrency=1 --filter '!@fabswarm/e2e' test
	env -u PCBX_DOCKER pnpm -F @fabswarm/e2e test

typecheck: ## TypeScript checks for every package
	pnpm -r typecheck

check: typecheck test ## typecheck + unit tests

test-pipeline: ## the Python/KiCad tests, inside the pipeline image (rebuilds it first, about a minute to run)
	bash pipeline/test.sh -W ignore

smoke: ## walk the PCB pipeline by hand: place, build, route, verify, export under the hardened Docker flags
	bash pipeline/smoke.sh

e2e: ## the whole market against the REAL pipeline image, on the local board and on a local anvil (about 50 s)
	PCBX_DOCKER=1 PCBX_PIPELINE_IMAGE=$(IMAGE) pnpm -F @fabswarm/e2e test

test-all: check test-pipeline e2e ## everything

clean: ## remove build output and demo databases (keeps your keys in $(ENV_FILE))
	rm -rf web/.next packages/agent-kit/dist data
