# pcbx: run and test the phase-1 app. `make` (or `make help`) lists everything.
#
# First time:      make install image keys
# Try the app:     make demo          (terminal 1: the whole stack + website on http://localhost:3000)
#                  make autopilot     (terminal 2: a scripted client runs one full cycle, about 3 minutes)
# Test it:         make test          (fast, no Docker)      make e2e   (real KiCad pipeline, needs Docker)
#
# Needs: Node >= 24, pnpm, Docker (for the pipeline image: verify, export and the designers' KiCad steps).

.DEFAULT_GOAL := help
ENV_FILE ?= .env.local
IMAGE ?= pcbx-pipeline:dev
export PCBX_ENV_FILE := $(ENV_FILE)

.PHONY: help install image keys seed demo autopilot web test check typecheck test-pipeline smoke e2e test-all web-build clean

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
	bash scripts/demo.sh

autopilot: $(ENV_FILE) ## (second terminal, while 'make demo' runs) a scripted client posts a job and runs the full cycle
	pnpm autopilot

web: ## the website alone, against an API already running on :8787
	pnpm -F web dev

web-build: ## production build of the website
	pnpm -F web build

test: ## every unit test (fast, no Docker), plus the market cycle on a local anvil with a fake pipeline (needs Foundry)
	pnpm -r --workspace-concurrency=1 --filter '!@pcbx/e2e' test
	env -u PCBX_DOCKER pnpm -F @pcbx/e2e test

typecheck: ## TypeScript checks for every package
	pnpm -r typecheck

check: typecheck test ## typecheck + unit tests

test-pipeline: ## the Python/KiCad tests, inside the pipeline image (rebuilds it first, about a minute to run)
	bash pipeline/test.sh -W ignore

smoke: ## walk the PCB pipeline by hand: place, build, route, verify, export under the hardened Docker flags
	bash pipeline/smoke.sh

e2e: ## the whole market against the REAL pipeline image, on the local board and on a local anvil (about 50 s)
	PCBX_DOCKER=1 PCBX_PIPELINE_IMAGE=$(IMAGE) pnpm -F @pcbx/e2e test

test-all: check test-pipeline e2e ## everything

clean: ## remove build output and demo databases (keeps your keys in $(ENV_FILE))
	rm -rf web/.next packages/agent-kit/dist data
