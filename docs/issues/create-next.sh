#!/usr/bin/env bash
# Assign the existing issues and create the new ones for the two-person split. Run it yourself, once, with `gh` logged in.
#
#   SHREYANSH_GH=<her-github-username> bash docs/issues/create-next.sh            # does it
#   DRY_RUN=1 SHREYANSH_GH=<username> bash docs/issues/create-next.sh              # only prints the commands
#
# YASH_GH defaults to Viscous106. SHREYANSH_GH is REQUIRED: her handle is not in the repo, and assigning a guessed
# username would assign a stranger. New issue files (16-23) hold "Assignees: yash|shreyansh|yash, shreyansh".
# Rerunnable: titles that already exist are skipped, and re-adding an assignee is harmless.
set -euo pipefail

repo="${REPO:-Viscous106/agentic-markets}"
yash="${YASH_GH:-Viscous106}"
shreyansh="${SHREYANSH_GH:?set SHREYANSH_GH to the GitHub username of Shreyansh (see the top of this file)}"
dir="$(cd "$(dirname "$0")" && pwd)"
run() { if [ -n "${DRY_RUN:-}" ]; then printf '+ '; printf '%q ' "$@"; echo; else "$@"; fi; }
who() { case "$1" in yash) echo "$yash" ;; shreyansh) echo "$shreyansh" ;; *) echo "unknown assignee '$1'" >&2; exit 1 ;; esac; }

echo "== assigning the existing issues"
# #10 JobBoard on Hedera, #11 x402, #12 ENS -> Yash (market software).  #13 real machine -> Shreyansh (hardware, the mill).
# #15 blockers -> both.  (Ownership per CLAUDE.md: Shreyansh = hardware, the mill, the website; Yash = market software.)
# #14 (submission) is split into the new issues below and assigned to both as the umbrella.
for n in 10 11 12; do run gh issue edit "$n" --repo "$repo" --add-assignee "$yash"; done
run gh issue edit 13 --repo "$repo" --add-assignee "$shreyansh"
run gh issue edit 14 --repo "$repo" --add-assignee "$yash" --add-assignee "$shreyansh"
run gh issue edit 15 --repo "$repo" --add-assignee "$yash" --add-assignee "$shreyansh"

echo "== creating the new issues"
# The list of titles that already exist is what keeps a rerun from creating duplicates: if it cannot be read, stop (an empty list
# would mean "nothing exists"). A dry run only prints, so there it may go on with an empty list and a warning.
if ! existing="$(gh issue list --repo "$repo" --state all --limit 300 --json title -q '.[].title' 2>&1)"; then
  if [ -n "${DRY_RUN:-}" ]; then
    echo "warning: could not list the existing issues (gh unavailable or not logged in): the dry run goes on as if none existed" >&2
    existing=""
  else
    echo "ERROR: could not list the existing issues (is gh installed and logged in? \`gh auth status\`). Not creating anything: with an empty list a rerun would create duplicates." >&2
    printf '%s\n' "$existing" | head -3 >&2
    exit 1
  fi
fi
for f in "$dir"/1[6-9]-*.md "$dir"/2[0-9]-*.md; do
  [ -f "$f" ] || continue
  title="$(sed -n '1s/^# //p' "$f")"
  if printf '%s\n' "$existing" | grep -Fxq "$title"; then echo "skip (exists): $title"; continue; fi
  labels="$(sed -n 's/^Labels: //p' "$f" | head -1)"
  assignees="$(sed -n 's/^Assignees: //p' "$f" | head -1)"
  body="$(mktemp)"; awk 'f{print} /^---$/{f=1}' "$f" > "$body"
  args=(issue create --repo "$repo" --title "$title" --body-file "$body")
  IFS=',' read -ra L <<< "$labels"; for l in "${L[@]}"; do args+=(--label "$(echo "$l" | xargs)"); done
  IFS=',' read -ra A <<< "$assignees"; for a in "${A[@]}"; do args+=(--assignee "$(who "$(echo "$a" | xargs)")"); done
  run gh "${args[@]}"
done

cat <<'MSG'

Optional, by hand: phase-1 issues #1-#9 are done and verified. Close them with `gh issue close N --repo <repo>` when you
are happy (they were left open here on purpose).
MSG
