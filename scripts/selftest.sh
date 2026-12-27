#!/usr/bin/env bash
# Runs the real app (`pnpm tauri dev`) and has it drive itself through
# opening, switching between and typing into files in a scratch folder
# (src/dev/selfTest.ts), then checks the typing reached the disk.
#
#   scripts/selftest.sh        # exit 0 on PASS
#
# Your workspaces are left alone (the app gets a list of its own through
# BRAIN_WORKSPACE_STORE), and so is the page's localStorage (put back
# before the result is reported). On Linux the app runs with at most 3 GB
# of memory and no swap, so a runaway fails the run instead of the machine.
# A window opens while it runs; leave it be.
set -euo pipefail
cd "$(dirname "$0")/.."

TIMEOUT_S=${SELFTEST_TIMEOUT:-180}

if curl -s -o /dev/null --max-time 1 http://localhost:1420/; then
  echo "selftest: something is already serving :1420 (a pnpm tauri dev?); stop it first" >&2
  exit 2
fi

dir=$(mktemp -d "${TMPDIR:-/tmp}/brain-selftest.XXXXXX")
dir=$(cd "$dir" && pwd -P)
printf '# First file\n\nSome text.\n' >"$dir/first.md"
printf '# Second file\n\nMore text.\n' >"$dir/second.md"

log=node_modules/.cache/selftest.log
mkdir -p node_modules/.cache
: >"$log"
out=$(mktemp "${TMPDIR:-/tmp}/brain-selftest-out.XXXXXX")

export VITE_BRAIN_SELFTEST="$dir"
export BRAIN_WORKSPACE_STORE=workspace.selftest.json

unit=""
pid=""
if command -v systemd-run >/dev/null; then
  unit="brain-selftest-$$"
  systemd-run --user --scope --quiet --unit="$unit" -p MemoryMax=3G -p MemorySwapMax=0 \
    pnpm tauri dev >"$out" 2>&1 &
else
  pnpm tauri dev >"$out" 2>&1 &
fi
pid=$!

kill_tree() {
  local p
  for p in $(pgrep -P "$1" 2>/dev/null); do kill_tree "$p"; done
  kill "$1" 2>/dev/null || true
}
stop_app() {
  if [ -n "$unit" ]; then
    systemctl --user stop "$unit.scope" 2>/dev/null || true
  else
    kill_tree "$pid"
  fi
  wait "$pid" 2>/dev/null || true
}
cleanup() {
  stop_app
  rm -rf "$dir" "$out"
}
trap cleanup EXIT

result=""
for _ in $(seq "$TIMEOUT_S"); do
  result=$(grep -E ' (PASS|FAIL)' "$log" || true)
  [ -n "$result" ] && break
  if ! kill -0 "$pid" 2>/dev/null; then
    result="FAIL the app exited before finishing (out of memory?)"
    break
  fi
  sleep 1
done
[ -n "$result" ] || result="FAIL no result after ${TIMEOUT_S}s"

cat "$log"
if [[ "$result" == *FAIL* ]]; then
  echo "--- tauri dev output (tail)"
  tail -20 "$out"
  [ -n "$unit" ] && journalctl --user -u "$unit.scope" --no-pager -n 5 2>/dev/null | grep -i oom || true
  echo "selftest: $result"
  exit 1
fi

if ! grep -q "Typed by the self-test." "$dir/first.md"; then
  echo "selftest: FAIL the typing never reached first.md on disk"
  cat "$dir/first.md"
  exit 1
fi
echo "selftest: PASS"
