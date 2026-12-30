import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { expect, it } from "vitest";

// Run the actual smoke script against an isolated CLI with no network or registry credentials.
function smoke(matches: object[] | null) {
  const bin = mkdtempSync(join(tmpdir(), "cs-smoke-"));
  try {
    writeFileSync(join(bin, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(bin, "npm"), `#!/bin/bash
set -eu
if [[ "$MATCHES" == null ]]; then
  echo '{"error":{"code":"ETARGET","detail":"unrelated registry details"}}'
  exit 1
fi
while [[ "$1" != "--prefix" ]]; do shift; done
modules="$2/node_modules"
mkdir -p "$modules/codesift-mcp/dist/native" "$modules/.bin"
echo '{"name":"codesift-mcp","version":"1.2.3","type":"module"}' > "$modules/codesift-mcp/package.json"
echo 'export const nativeStatus = () => ({ loaded: true });' > "$modules/codesift-mcp/dist/native/index.js"
cat > "$modules/.bin/codesift" <<'CLI'
#!/bin/bash
if [[ "$1" == search ]]; then
  echo "warning: skipped needle.ts" >&2
  echo "$MATCHES"
fi
CLI
chmod +x "$modules/.bin/codesift"
`, { mode: 0o755 });
    return spawnSync("/bin/bash", ["scripts/release-smoke.sh", "1.2.3"], {
      encoding: "utf8", timeout: 10_000,
      env: { PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), MATCHES: JSON.stringify(matches) },
    });
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

it.skipIf(process.platform === "win32")("rejects an empty search even when a diagnostic names the expected file", () => {
  const result = smoke([]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("search did not find the indexed symbol");
});

it.skipIf(process.platform === "win32")("accepts a real search match alongside a diagnostic", () => {
  const result = smoke([{ file: "needle.ts", line: 1, content: "export function releaseSmokeNeedle(): number {" }]);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("index + search pass");
});

it.skipIf(process.platform === "win32")("reports only the npm error code after exhausted install attempts", () => {
  const result = smoke(null);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("npm exit 1 ETARGET");
  expect(result.stderr).not.toContain("unrelated registry details");
});
