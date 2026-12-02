#!/usr/bin/env bash
# Post-release smoke test: install a PUBLISHED codesift-mcp version the way a user does, then prove
# the native core loads on this platform and a real index + search works with it REQUIRED.
#
# Why: 0.26.5–0.26.10 shipped with no darwin binary (the macOS runner label was retired and both
# macOS jobs were cancelled in 1 s), publish went ahead by design, and nothing checked the installed
# package. A daemon pinned to CODESIFT_NATIVE_STORE=1 then failed every tool call.
#
# Usage: scripts/release-smoke.sh <version>     (installs into a temp prefix, never globally)
set -euo pipefail

VERSION="${1:?usage: release-smoke.sh <version>}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# The registry can take a few minutes to serve a version it just accepted, and npm caches the
# "no such version" packument for ~5 min — without --prefer-online every retry hit that cache
# (0.26.11: ten retries over 5 min, all ETARGET, while the version was live).
for attempt in $(seq 1 20); do
  if npm install --prefer-online --prefix "$WORK/prefix" --ignore-scripts --no-audit --no-fund \
       "codesift-mcp@$VERSION" >"$WORK/npm.log" 2>&1; then
    break
  fi
  if [ "$attempt" -eq 20 ]; then
    tail -20 "$WORK/npm.log" >&2
    echo "FAIL: codesift-mcp@$VERSION did not install" >&2
    exit 1
  fi
  sleep 30
done

PKG="$WORK/prefix/node_modules/codesift-mcp"
BIN="$WORK/prefix/node_modules/.bin/codesift"

# 1. The core loads from the installed package (not from a checkout's native/ dir).
STATUS="$(node --input-type=module -e "
  const { nativeStatus } = await import('$PKG/dist/native/index.js');
  console.log(JSON.stringify(nativeStatus()));
")"
echo "native: $STATUS"
node -e "const s = JSON.parse(process.argv[1]); if (!s.loaded) { console.error('FAIL: native core not loaded: ' + s.reason); process.exit(1); }" "$STATUS"

# No `timeout` here: macOS runners lack it; the CI job's timeout-minutes bounds a hang.
# 2. A real index + search with the native core REQUIRED, so a fallback cannot hide a failure.
REPO="$WORK/smoke-repo"
mkdir -p "$REPO"
printf 'export function releaseSmokeNeedle(): number {\n  return 42;\n}\n' >"$REPO/needle.ts"
export CODESIFT_DATA_DIR="$WORK/data" CODESIFT_NATIVE=1 \
  CODESIFT_DISABLE_LOCAL_EMBEDDINGS=1 CODESIFT_INDEX_EMBEDDINGS=0
"$BIN" index "$REPO" --no-watch >"$WORK/index.log" 2>&1 || { tail -20 "$WORK/index.log" >&2; echo "FAIL: index" >&2; exit 1; }
OUT="$("$BIN" search local/smoke-repo releaseSmokeNeedle 2>&1)" || { echo "$OUT" | tail -20 >&2; echo "FAIL: search" >&2; exit 1; }
if ! printf '%s' "$OUT" | grep -q 'needle.ts'; then
  echo "$OUT" | tail -20 >&2
  echo "FAIL: search did not find the indexed symbol" >&2
  exit 1
fi
echo "OK: codesift-mcp@$VERSION — native core loaded, index + search pass"
