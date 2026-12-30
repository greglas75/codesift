#!/usr/bin/env bash
# Exercise an installed package in an isolated prefix. A release tarball must work
# without the CodeSift addon. A registry candidate must load its native core.
# Usage: scripts/release-smoke.sh <version> [local-package.tgz]
set -euo pipefail

VERSION="${1:?usage: release-smoke.sh <version> [local-package.tgz]}"
TARBALL="${2:-}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

export CODESIFT_DATA_DIR="$WORK/data" CODESIFT_DISABLE_LOCAL_EMBEDDINGS=1 CODESIFT_INDEX_EMBEDDINGS=0
install_package() {
  npm install --prefer-online --prefix "$WORK/prefix" --include=optional --ignore-scripts --no-audit --no-fund "$@"
}

if [ -n "$TARBALL" ]; then
  export CODESIFT_NATIVE=0
  # @parcel/watcher needs its own platform-specific optional dependency.
  install_package "$(node -p 'require("node:path").resolve(process.argv[1])' -- "$TARBALL")"
else
  # Registry visibility can lag a successful upload. --prefer-online avoids
  # repeating a cached "version not found" response (0.26.11).
  export CODESIFT_NATIVE=1
  for attempt in $(seq 1 20); do
    if install_package "codesift-mcp@$VERSION" --json >"$WORK/npm.json" 2>"$WORK/npm.log"; then
      break
    else
      code=$?
    fi
    if [ "$attempt" -eq 20 ]; then
      reason="$(node -e '
        try {
          const { error } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
          if (/^E[A-Z0-9_]{2,30}$/.test(error?.code)) process.stdout.write(error.code);
        } catch { process.exitCode = 0; }
      ' "$WORK/npm.json")"
      echo "FAIL: codesift-mcp@$VERSION did not install after $attempt attempts (npm exit $code ${reason:-unknown})" >&2
      exit 1
    fi
    sleep 30
  done
fi

PKG="$WORK/prefix/node_modules/codesift-mcp"
BIN="$WORK/prefix/node_modules/.bin/codesift"

# Check the actual installed manifest before invoking the CLI.
node --input-type=module - "$PKG" "$VERSION" <<'NODE'
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [, , dir, version] = process.argv;
const pkg = JSON.parse(readFileSync(dir + "/package.json", "utf8"));
if (pkg.name !== "codesift-mcp" || pkg.version !== version) throw new Error("Unexpected installed package");
const { nativeStatus } = await import(pathToFileURL(dir + "/dist/native/index.js").href);
const status = nativeStatus();
if (status.loaded !== (process.env.CODESIFT_NATIVE === "1")) throw new Error("Unexpected native status: " + status.reason);
NODE

REPO="$WORK/smoke-repo"
mkdir -p "$REPO"
printf 'export function releaseSmokeNeedle(): number {\n  return 42;\n}\n' >"$REPO/needle.ts"
"$BIN" index "$REPO" --no-watch >"$WORK/index.json"
"$BIN" search local/smoke-repo releaseSmokeNeedle >"$WORK/search.json"
node --input-type=module - "$WORK/search.json" <<'NODE'
import { readFileSync } from "node:fs";
const matches = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (!Array.isArray(matches) || !matches.some(hit =>
  hit.file === "needle.ts" && hit.line === 1 && hit.content?.includes("function releaseSmokeNeedle(")
)) {
  console.error("FAIL: search did not find the indexed symbol");
  process.exitCode = 1;
}
NODE
echo "OK: codesift-mcp@$VERSION — CODESIFT_NATIVE=$CODESIFT_NATIVE, index + search pass"
