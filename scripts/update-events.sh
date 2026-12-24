#!/bin/bash
# Weekly: research Lorcana events with Claude Code, update the calendar's
# events.json, check the calendar still builds, then commit and push so GitHub
# Pages deploys it. Set NO_PUSH=1 to commit without pushing.
set -euo pipefail

# launchd starts jobs with a bare PATH; add where uv and claude usually live.
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

# Keep the Mac awake until this script exits. It can still sleep on battery with
# the lid closed, so the git steps below also time out and retry.
if command -v caffeinate >/dev/null; then caffeinate -is -w $$ & fi

# Without keepalives, ssh waits for hours on a connection that died while the Mac
# slept. These give up about a minute after it stops answering.
export GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=3"

retry() { # command... : up to 3 tries, for network steps that are safe to repeat
  local try
  for try in 1 2 3; do
    "$@" && return 0
    echo "Try $try of 3 failed: $*"
    [ "$try" = 3 ] || sleep "${RETRY_WAIT:-20}"
  done
  return 1
}

cd "$(dirname "$0")/.."
echo "=== $(date '+%Y-%m-%d %H:%M:%S') events calendar update ==="

# Only the fetch is retried: a rebase conflict needs a person.
retry git fetch --quiet origin
git rebase --autostash --quiet '@{upstream}'

SUMMARY="$(mktemp)"
trap 'rm -f "$SUMMARY"' EXIT
uv run python3 events_calendar/update.py | tee "$SUMMARY"

# Make sure the calendar still builds before publishing. Another tool's trouble
# (say, no TCGplayer prices) shouldn't hold it back.
uv run python3 scripts/build.py --only events_calendar >/dev/null

git add events_calendar/events.json
if git diff --cached --quiet; then
  echo "Nothing changed."
  exit 0
fi
{
  echo "Update events calendar for $(date +%F)"
  echo
  grep '^- ' "$SUMMARY" || echo "- Refreshed the last-checked date."
} | git commit --quiet -F -
if [ "${NO_PUSH:-}" = "1" ]; then
  echo "Committed locally; NO_PUSH=1 so not pushing."
else
  retry git push --quiet
  echo "Pushed. GitHub Pages will deploy the updated calendar."
fi
