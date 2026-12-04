#!/usr/bin/env bash
# Build the pipeline image and run its tests inside it. Needs Docker. Usage:
#   bash pipeline/test.sh            # build, then run every test
#   bash pipeline/test.sh -k verify  # extra pytest arguments
# pcbpipe/ and tests/ are mounted over the image's copies, so edits need no rebuild once the image exists
# (set NO_BUILD=1 to skip the build). library/fabswarm.pretty stays the one baked into the image.
set -euo pipefail
cd "$(dirname "$0")/.."
[ "${NO_BUILD:-}" = 1 ] || docker build -q -t fabswarm-pipeline:dev pipeline
exec docker run --rm --entrypoint python3 \
  -v "$PWD/pipeline/pcbpipe:/pipeline/pcbpipe:ro" -v "$PWD/pipeline/tests:/pipeline/tests:ro" \
  -v "$PWD/packages/core/test-vectors.json:/vectors.json:ro" -v "$PWD/packages/core/test-vectors-reject.json:/vectors-reject.json:ro" \
  -v "$PWD/services/api/registry.seed.json:/registry.seed.json:ro" \
  fabswarm-pipeline:dev -m pytest -q /pipeline/tests "$@"
