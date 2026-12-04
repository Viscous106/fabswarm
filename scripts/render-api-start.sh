#!/usr/bin/env bash
# Start command for the API in the Hetzner Docker image (deploy/hetzner; docs/HOSTING.md; it was written for a Render disk first). The
# API's database lives in a persistent volume (DATA_DIR, /data in the image, /var/data on Render) as live.sqlite. To start from the laptop's data, copy a snapshot to $DATA_DIR/snapshot.sqlite and restart:
# this script then replaces live.sqlite with it ONCE (marker file), before the API opens the file. Never run it while the API runs.
#   DATA_DIR  where the files live (default /var/data)
#   API_CMD   what starts the API (default: node services/api/src/main.ts; the tests replace it)
set -euo pipefail

DATA_DIR="${DATA_DIR:-/var/data}"
API_CMD="${API_CMD:-exec node services/api/src/main.ts}"
live="$DATA_DIR/live.sqlite"
snapshot="$DATA_DIR/snapshot.sqlite"
marker="$DATA_DIR/.snapshot-restored"

# A snapshot is only restored if it opens, passes SQLite's quick_check and has a chain cursor row (a chain-mode API database). A
# half-uploaded file (a restart during scp), an empty one or a non-SQLite one must not be restored: the marker would lock it in.
valid_snapshot() {
  node --input-type=module -e '
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(process.argv.at(-1), { readOnly: true });
    const ok = db.prepare("PRAGMA quick_check").get().quick_check === "ok";
    process.exit(ok && db.prepare("SELECT block FROM chain_cursor").get() ? 0 : 1);
  ' "$1" >/dev/null 2>&1
}

restore=no
invalid=no
if [ -f "$snapshot" ] && [ ! -e "$marker" ]; then
  if valid_snapshot "$snapshot"; then restore=yes; else invalid=yes; fi
fi

if [ "$restore" = yes ]; then
  # Copy to a temp name on the same disk, then rename: the live file is never half written. The old -wal/-shm belong to the
  # replaced file, and SQLite would replay them over the new one, so they go too. The marker is written last.
  if ! { cp "$snapshot" "$live.restoring" && mv -f "$live.restoring" "$live" && rm -f "$live-wal" "$live-shm" && : >"$marker"; }; then
    rm -f "$live.restoring"
    echo "snapshot restore failed: $snapshot was not restored (the API was not started)" >&2
    exit 1
  fi
  echo "restored $snapshot into $live"
elif [ "$invalid" = yes ]; then
  echo "snapshot invalid: $snapshot is not a complete chain-mode API database; NOT restored, starting the API on the current $live (upload it again, then restart)" >&2
else
  echo "no snapshot restore needed (snapshot present: $([ -f "$snapshot" ] && echo yes || echo no), already restored: $([ -e "$marker" ] && echo yes || echo no))"
fi

eval "$API_CMD"
