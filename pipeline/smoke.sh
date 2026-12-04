#!/usr/bin/env bash
# Manual walkthrough of the whole pipeline: place -> build -> route -> verify -> export on the HLD demo board, every
# step in the pinned image under the same hardened flags the TypeScript runner uses (no network, read-only root
# filesystem, all capabilities dropped, your own uid). Prints each command's result and what to expect.
#   bash pipeline/smoke.sh              # build the image if needed, run, keep the work dir path in the output
set -euo pipefail
cd "$(dirname "$0")/.."
docker image inspect fabswarm-pipeline:dev >/dev/null 2>&1 || docker build -q -t fabswarm-pipeline:dev pipeline
W="$(mktemp -d)"; chmod 777 "$W"
px() { docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 \
         --cpus 2 --memory 2g --user "$(id -u):$(id -g)" -v "$W:/work" fabswarm-pipeline:dev "$@" 2> >(grep -v -iE "^[0-9:]+: Debug|DeprecationWarning|warnings.warn" >&2); }
step() { printf '\n\033[1;34m== %s\033[0m\n' "$1"; }
expect() { printf '\033[2m   expect: %s\033[0m\n' "$1"; }
keccak() { openssl dgst -keccak-256 "$1" | sed 's/.*= /0x/'; }

step "version"; px version; expect '{"freerouting":"2.6.0","kicad":"10.0.8"}'
step "library hash (this is Draft.library)"; LIB=$(px library-hash); echo "$LIB"; expect "a 0x… 66-character hash, the same on every run"

python3 - "$W" "$LIB" <<'PY'
import json, sys
w, lib = sys.argv[1], sys.argv[2]
dump = lambda o: json.dumps(o, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
rules = {"v": 1, "layers": 1, "minTrack": 40, "minClearance": 40, "minDrill": 80, "edgeClearance": 100, "maxWidth": 6000, "maxHeight": 4000}
draft = {"v": 1, "title": "Sensor breakout", "library": lib,
         "parts": [{"ref": "J1", "fp": "PinHeader_1x04_P2.54"}, {"ref": "R1", "fp": "R_1206"}, {"ref": "D1", "fp": "LED_1206"}],
         "nets": [{"name": "VCC", "pins": ["J1.1", "R1.1"]}, {"name": "LED_A", "pins": ["R1.2", "D1.1"]}, {"name": "GND", "pins": ["J1.4", "D1.2"]}],
         "limits": {"maxWidth": 6000, "maxHeight": 4000}}
open(f"{w}/draft.json", "wb").write(dump(draft)); open(f"{w}/rules.json", "wb").write(dump(rules))
PY

for s in naive greedy; do
  step "place --strategy $s"; px place --strategy $s --draft /work/draft.json --rules /work/rules.json -o /work/placement-$s.json
  python3 -c "import json; b=json.load(open('$W/placement-$s.json'))['board']; print('board', b['width']/100, 'x', b['height']/100, 'mm  area', b['width']*b['height']/10000, 'mm2')"
done
expect "greedy's area is clearly smaller than naive's"

step "build (greedy placement)"; px build --draft /work/draft.json --rules /work/rules.json --placement /work/placement-greedy.json -o /work/out; ls "$W/out"
expect "board.dsn board.kicad_dru board.kicad_pcb board.kicad_pro"
step "route"; px route /work/out; expect '{"routed":true,"unconnected":0,"timedOut":false}'

step "verify"; DH=$(keccak "$W/draft.json"); RH=$(keccak "$W/rules.json"); LH=$(keccak "$W/out/board.kicad_pcb")
px verify --layout /work/out/board.kicad_pcb --draft /work/draft.json --rules /work/rules.json --image fabswarm-pipeline:dev --job 1 \
  --designer 0x00000000000000000000000000000000000000d1 --layout-hash "$LH" --draft-hash "$DH" --rules-hash "$RH" | tee "$W/report.json" | python3 -m json.tool
expect '"pass": true, drcErrors 0, unconnected 0, features.layers 1, features.holes 4'
step "verify again: the report must be byte-identical"
px verify --layout /work/out/board.kicad_pcb --draft /work/draft.json --rules /work/rules.json --image fabswarm-pipeline:dev --job 1 \
  --designer 0x00000000000000000000000000000000000000d1 --layout-hash "$LH" --draft-hash "$DH" --rules-hash "$RH" | cmp - "$W/report.json" && echo identical
expect identical
step "verify with a wrong layout hash must be refused (exit 2)"
px verify --layout /work/out/board.kicad_pcb --draft /work/draft.json --rules /work/rules.json --image x --job 1 \
  --designer 0x00000000000000000000000000000000000000d1 --layout-hash 0x$(printf '00%.0s' $(seq 32)) --draft-hash "$DH" --rules-hash "$RH" || echo "exit code $?"
expect 'LAYOUT_HASH_MISMATCH and exit code 2'

step "export"; px export --layout /work/out/board.kicad_pcb -o /work/fab; ls "$W/fab"
expect "…-B_Cu.gbr, …-Edge_Cuts.gbr, a .drl drill file and manifest.json"
printf '\nWork directory kept at %s (open board.kicad_pcb in KiCad to look at the routed board)\n' "$W"
