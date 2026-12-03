#!/usr/bin/env bash
# Create the labels and one GitHub issue per docs/issues/NN-*.md file. Run it yourself, once, from anywhere.
# Each file holds: line 1 "# <title>", a line "Labels: a, b", a line "---", then the issue body.
#
# Order matters. The bodies refer to each other as #1..#14 (files 01..14) and #15 (file 00), so this
# script stops if the repo already has any issue or PR, because those numbers would shift.
# Already-created titles are skipped, so a rerun after a partial failure is safe.
set -euo pipefail

repo="${1:-Viscous106/agentic-markets}"
dir="$(cd "$(dirname "$0")" && pwd)"

existing_titles="$(gh issue list --repo "$repo" --state all --limit 200 --json title -q '.[].title')"
taken="$(gh api "repos/$repo/issues?state=all&per_page=1" -q 'length')"   # issues and PRs share numbering
if [ "$taken" != "0" ] && [ -z "$existing_titles" ]; then
  echo "The repo already has PRs or issues, so the #N references in the bodies would be wrong. Aborting." >&2
  exit 1
fi

labels=(
  "phase:0|bfdadc|Before kickoff"
  "phase:1|0e8a16|Phase 1: basic app, no chain"
  "phase:2|e8590c|Phase 2: Hedera (contract + x402)"
  "phase:3|6741d9|Phase 3: ENS v2 on Sepolia"
  "phase:4|099268|Phase 4: real machine"
  "track:H|fbca04|Track H: hardware, Python pipeline, designers, machine"
  "track:W|1d76db|Track W: TypeScript core, backend, kit, web, contracts"
  "area:admin|c5def5|Staking, team, rules, setup"
  "area:core|d4c5f9|packages/core"
  "area:backend|f9d0c4|services/api, services/verifier"
  "area:pipeline|c2e0c6|KiCad + Freerouting image"
  "area:agents|bfd4f2|Designer and manufacturer agents"
  "area:agent-kit|0052cc|MCP agent kit"
  "area:frontend|fef2c0|Website"
  "area:demo|ededed|End-to-end, seed, demo stack"
  "area:contracts|e99695|Solidity JobBoard"
  "area:payments|f7c6c7|x402 payments"
  "area:ens|d0bfff|ENS names and records"
  "area:hardware|c3fae8|The mill"
  "area:submission|5319e7|Video, write-ups, form"
)
for l in "${labels[@]}"; do
  IFS='|' read -r name color desc <<<"$l"
  gh label create "$name" --repo "$repo" --color "$color" --description "$desc" --force >/dev/null
done
echo "labels ok"

files=()
for n in $(seq -w 1 14); do files+=("$dir/$n-"*.md); done
files+=("$dir/00-"*.md)                                   # becomes #15

for f in "${files[@]}"; do
  title="$(sed -n '1s/^# //p' "$f")"
  if grep -Fxq -- "$title" <<<"$existing_titles"; then echo "skip (exists): $title"; continue; fi
  labs="$(sed -n 's/^Labels: //p' "$f" | head -1 | tr -d ' ')"
  body="$(mktemp)"
  sed '1,/^---$/d' "$f" > "$body"
  url="$(gh issue create --repo "$repo" --title "$title" --label "$labs" --body-file "$body")"
  rm -f "$body"
  echo "$url  $title"
done
