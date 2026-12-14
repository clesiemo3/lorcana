#!/bin/bash
# run-job.sh: run a scheduled job with preflight checks, a status log and a
# macOS notification when it fails.
#
# Identical copies live in each Lorcana repo's scripts/ folder so every repo
# stands alone (its launchd plist and install script need nothing outside it).
# If you change one, copy it to the others:
#   illumineers-digest, rov-team-digest, static-lorcana, duels-scout
#
# Usage: run-job.sh [options] <name> -- <command> [args...]
#
# Options:
#   --check claude      Load the long-lived Claude token from the keychain (if
#                       present) and confirm it works with one tiny Claude call.
#   --check net:<url>   Confirm <url> answers (DNS, TLS, no 5xx). Repeatable.
#   --check power       Warn (don't fail) when the Mac is on battery.
#   --preflight '<cmd>' Run a shell command before the job. Repeatable.
#   --once-per week|day Skip quietly if <name> already succeeded this ISO week
#                       or day, so extra launchd start times act as retries.
#   --notify-success    Also post a short note when the job succeeds.
#   --url <url>         Clicking the success note opens <url> (e.g. the
#                       published site). Other notes do nothing when clicked.
#
# Notifications use terminal-notifier (brew install terminal-notifier) so a
# click opens the URL or nothing. Without it they fall back to osascript, whose
# notes open Script Editor when clicked.
#
# Exit codes: the job's own code. A check, preflight or job that exits 75
# (EX_TEMPFAIL) means "not ready yet, try again later": it is logged as
# "deferred" and gets a softer notification.
#
# Files (RUN_JOB_STATE_DIR, default ~/Library/Logs/lorcana-jobs):
#   status.log              one line per run: time, name, result, exit code, duration
#   <name>.last-failure.log the last 60 lines of output from the last failed run
#   <name>.last-success     the week/day key of the last success (for --once-per)
#
# Environment: RUN_JOB_NO_NOTIFY=1 turns notifications off (for tests).
# Jobs see RUN_JOB=<name>, so they can leave failure alerts to this wrapper.
set -uo pipefail

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
STATE_DIR="${RUN_JOB_STATE_DIR:-$HOME/Library/Logs/lorcana-jobs}"
CLAUDE_KEYCHAIN_ITEM="${RUN_JOB_CLAUDE_ITEM:-illumineers-digest-claude-token}"
UA="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

usage() { sed -n '2,/^set -uo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 2; }

checks=() preflights=() once_per="" notify_success=0 open_url=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) checks+=("$2"); shift 2 ;;
    --preflight) preflights+=("$2"); shift 2 ;;
    --once-per) once_per="$2"; shift 2 ;;
    --notify-success) notify_success=1; shift ;;
    --url) open_url="$2"; shift 2 ;;
    -h|--help) usage ;;
    --) shift; break ;;
    -*) echo "run-job: unknown option $1" >&2; usage ;;
    *) [ -z "${name:-}" ] && name="$1" || { echo "run-job: expected -- before the command" >&2; usage; }; shift ;;
  esac
done
[ -n "${name:-}" ] && [ $# -gt 0 ] || usage
export RUN_JOB="$name"
mkdir -p "$STATE_DIR"

notify() { # title subtitle message [sound] [url to open on click]
  [ "${RUN_JOB_NO_NOTIFY:-}" = "1" ] && { echo "run-job: (notification) $1 / $2 / $3${5:+ -> $5}"; return 0; }
  if command -v terminal-notifier >/dev/null; then
    local msg="$3"
    case "$msg" in [-\[\(]*) msg="\\$msg" ;; esac  # a leading - [ or ( must be escaped
    local args=(-title "$1" -subtitle "$2" -message "$msg")
    [ -n "${4:-}" ] && args+=(-sound "$4")
    [ -n "${5:-}" ] && args+=(-open "$5")
    # Falls through to osascript if it fails (e.g. notifications not allowed for it).
    terminal-notifier "${args[@]}" >/dev/null 2>&1 && return 0
  fi
  # Pass text as arguments, not inside the script, so quotes in log lines can't break it.
  osascript - "$1" "$2" "$3" "${4:-}" >/dev/null 2>&1 <<'APPLESCRIPT' || true
on run argv
  if item 4 of argv is "" then
    display notification (item 3 of argv) with title (item 1 of argv) subtitle (item 2 of argv)
  else
    display notification (item 3 of argv) with title (item 1 of argv) subtitle (item 2 of argv) sound name (item 4 of argv)
  end if
end run
APPLESCRIPT
}

period_key() { case "$once_per" in week) date +%G-W%V ;; day) date +%F ;; *) echo "" ;; esac; }

started=$(date +%s)
record() { # result exit
  printf '%s %-28s %-9s exit=%-3s %ss\n' "$(date '+%Y-%m-%dT%H:%M:%S')" "$name" "$1" "$2" \
    "$(( $(date +%s) - started ))" >> "$STATE_DIR/status.log"
}

if [ -n "$once_per" ] && [ "$(cat "$STATE_DIR/$name.last-success" 2>/dev/null)" = "$(period_key)" ]; then
  echo "run-job: $name already succeeded this $once_per; skipping."
  record skipped 0
  exit 0
fi

out="$(mktemp)"
trap 'rm -f "$out"' EXIT
echo "=== $(date '+%Y-%m-%d %H:%M:%S') run-job $name ==="

# --- built-in checks ---------------------------------------------------------
check_claude() {
  local token
  if token="$(security find-generic-password -s "$CLAUDE_KEYCHAIN_ITEM" -w 2>/dev/null)"; then
    export CLAUDE_CODE_OAUTH_TOKEN="$token"
    echo "preflight: using the Claude token from the keychain."
  fi
  command -v claude >/dev/null || { echo "preflight: claude CLI not found on PATH."; return 1; }
  local dir reply
  dir="$(mktemp -d)"
  # One tiny call, no tools, from an empty folder; give up after 90 s.
  reply="$(cd "$dir" && env -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN perl -e 'alarm shift; exec @ARGV' 90 \
    claude -p "Reply with the single word OK." --model haiku --tools "" --strict-mcp-config \
    --no-session-persistence 2>&1 </dev/null)"
  local status=$?
  rmdir "$dir" 2>/dev/null
  if [ $status -ne 0 ] || [ -z "$reply" ]; then
    echo "preflight: Claude login check failed (exit $status): $(printf '%s' "$reply" | tail -1 | cut -c1-200)"
    echo "preflight: fix with 'claude setup-token', then: security add-generic-password -U -a \"\$USER\" -s $CLAUDE_KEYCHAIN_ITEM -w '<token>'"
    return 1
  fi
  echo "preflight: Claude login OK."
}

check_net() {
  local url="$1" code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -A "$UA" "$url")" || {
    echo "preflight: can't reach $url (curl exit $?). Network down or DNS failing?"; return 75; }
  case "$code" in
    5*) echo "preflight: $url answered $code; try again later."; return 75 ;;
    *) echo "preflight: $url reachable ($code)." ;;
  esac
}

check_power() {
  if pmset -g batt | grep -q "'Battery Power'"; then
    local pct; pct="$(pmset -g batt | grep -o '[0-9]*%' | head -1)"
    echo "preflight: WARNING on battery ($pct). Plug in, or the Mac may sleep mid-run."
    notify "Lorcana job: $name" "Running on battery ($pct)" "Plug in so it isn't cut short." Funk
  else
    echo "preflight: on AC power."
  fi
}

finish() { # exit_code stage
  local code=$1 stage=$2 last
  if [ "$code" -eq 0 ]; then
    record ok 0
    [ -n "$once_per" ] && period_key > "$STATE_DIR/$name.last-success"
    [ $notify_success = 1 ] && notify "Lorcana job: $name" "Succeeded" "Finished in $(( $(date +%s) - started ))s." "" "$open_url"
    exit 0
  fi
  tail -60 "$out" > "$STATE_DIR/$name.last-failure.log"
  last="$(grep -v '^[[:space:]]*$' "$out" | tail -1 | cut -c1-180)"
  if [ "$code" -eq 75 ]; then
    record deferred "$code"
    notify "Lorcana job: $name" "Deferred at $stage; will retry" "${last:-not ready yet}" Purr
  else
    record failed "$code"
    notify "Lorcana job: $name" "FAILED at $stage (exit $code)" "${last:-no output}  Log: $STATE_DIR/$name.last-failure.log" Basso
  fi
  echo "run-job: $name $( [ "$code" -eq 75 ] && echo deferred || echo failed ) at $stage (exit $code)."
  exit "$code"
}

step="$(mktemp)"
trap 'rm -f "$out" "$step"' EXIT
for c in ${checks[@]+"${checks[@]}"}; do
  # Run in this shell (not a pipe), so check_claude's exported token reaches the job.
  case "$c" in
    claude) check_claude ;;
    net:*) check_net "${c#net:}" ;;
    power) check_power ;;
    *) echo "run-job: unknown check $c"; false ;;
  esac > "$step" 2>&1
  rc=$?
  cat "$step"; cat "$step" >> "$out"
  [ $rc -eq 0 ] || finish $rc "check $c"
done

for p in ${preflights[@]+"${preflights[@]}"}; do
  bash -c "$p" 2>&1 | (trap '' INT; tee -a "$out")
  rc=${PIPESTATUS[0]}
  [ $rc -eq 0 ] || finish "$rc" "preflight"
done

# tee ignores Ctrl-C so a job that handles SIGINT itself (the recorder finishes
# its current game) can keep logging until it exits.
"$@" 2>&1 | (trap '' INT; tee -a "$out")
finish "${PIPESTATUS[0]}" "job"
