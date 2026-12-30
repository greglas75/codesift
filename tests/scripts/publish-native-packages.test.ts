import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

// Run the release command in a disposable checkout. PATH has only a fake npm. No client
// credentials, network requests, or real registry writes are involved.
type Scenario = "reject" | "missing" | "conflict" | "read-error" | "resume" | "bad-upload" | "lost-response";

function publishWithFailure(failingTag: string, scenario: Scenario = "reject") {
  const root = mkdtempSync(join(tmpdir(), "cs-native-publish-"));
  try {
    cpSync("scripts", join(root, "scripts"), {
      recursive: true, filter: (path) => path === "scripts" || /(?:publish-native-packages|release-registry)\.mjs$/.test(path),
    });
    cpSync("npm", join(root, "npm"), { recursive: true });
    writeFileSync(join(root, "package.json"), JSON.stringify({
      name: "codesift-mcp", version: "1.2.3",
      optionalDependencies: { pg: "^8", "@codesift/core-removed": "1.0.0" },
    }));
    const binary = (tag: string) => {
      const dest = join(root, "artifacts", `native-${tag}`);
      mkdirSync(dest, { recursive: true });
      if (scenario !== "missing" || failingTag !== tag) writeFileSync(join(dest, `codesift-core.${tag}.node`), tag);
    };
    binary("darwin-arm64");
    binary("linux-x64-gnu");
    binary("win32-x64-msvc");
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "npm"), `#!${process.execPath}
import fs from "node:fs";
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const [, , cmd, target] = process.argv;
const name = cmd === "view" ? target.split("@1.2.3")[0] : pkg.name;
const stamp = process.env.STATE + "/" + name.split("/").pop();
const scenario = name === "@codesift/core-" + process.env.FAIL_TAG ? process.env.SCENARIO : "ok";
if (cmd === "pack") {
  fs.writeFileSync("core.tgz", "stub tarball");
  console.log(JSON.stringify([{ filename: "core.tgz", integrity: "sha512-example" }]));
} else if (cmd === "publish") {
  fs.appendFileSync(process.env.STATE + "/write", JSON.stringify({ name, target }) + "\\n");
  if (scenario === "reject") process.exit(1);
  fs.writeFileSync(stamp, "published");
  if (scenario === "lost-response") process.exit(1);
} else if (cmd === "view") {
  if (scenario === "read-error") {
    console.log(JSON.stringify({ error: { code: "ETIMEDOUT" } }));
    process.exit(1);
  }
  if (!["conflict", "resume"].includes(scenario) && !fs.existsSync(stamp)) {
    console.log(JSON.stringify({ error: { code: "E404" } }));
    process.exit(1);
  }
  const integrity = ["conflict", "bad-upload"].includes(scenario) ? "sha512-different" : "sha512-example";
  console.log(JSON.stringify({ name, version: "1.2.3", dist: { integrity } }));
} else process.exit(2);
`, { mode: 0o755 });
    const run = spawnSync(process.execPath, ["scripts/publish-native-packages.mjs", "--artifacts", "artifacts"], {
      cwd: root, encoding: "utf8", env: { PATH: bin, STATE: root, FAIL_TAG: failingTag, SCENARIO: scenario }, timeout: 10_000,
    });
    expect(run.error).toBeUndefined();
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const writes = join(root, "write");
    const uploads: { name: string; target: string }[] = existsSync(writes)
      ? readFileSync(writes, "utf8").trim().split("\n").map((line) => JSON.parse(line))
      : [];
    return {
      status: run.status, stderr: run.stderr, pins: manifest.optionalDependencies,
      uploads,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it.each(["darwin-arm64", "linux-x64-gnu"])("blocks the main package when the registry rejected %s despite a present binary", (tag) => {
  const result = publishWithFailure(tag);
  expect(result.status).toBe(1);
  expect(result.uploads).toContainEqual({ name: `@codesift/core-${tag}`, target: "core.tgz" });
  expect(result.stderr).toContain(tag);
  expect(result.pins).toEqual({ pg: "^8", "@codesift/core-removed": "1.0.0" });
});

it("retains unrelated dependencies and only pins verified platforms when an optional upload fails", () => {
  const result = publishWithFailure("win32-x64-msvc");
  expect(result.status).toBe(0);
  expect(result.pins).toEqual({ pg: "^8", "@codesift/core-darwin-arm64": "1.2.3", "@codesift/core-linux-x64-gnu": "1.2.3" });
});

it("checks every required build before the first irreversible upload", () => {
  const result = publishWithFailure("linux-x64-gnu", "missing");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Missing required native build for linux-x64-gnu");
  expect(result.uploads).toEqual([]);
});

it.each([
  ["read-error", "Cannot verify @codesift/core-darwin-arm64@1.2.3"],
  ["conflict", "differs from the built package"],
] as const)("does not publish over a required platform after a registry %s", (scenario, error) => {
  const result = publishWithFailure("darwin-arm64", scenario);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(error);
  expect(result.uploads).toEqual([]);
});

it("rejects a successful upload when the registry returns a different archive", () => {
  const result = publishWithFailure("linux-x64-gnu", "bad-upload");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("differs");
});

it("reuses a matching native archive on retry without a second upload", () => {
  const result = publishWithFailure("darwin-arm64", "resume");
  expect(result.status).toBe(0);
  expect(result.uploads.map(({ name }) => name)).not.toContain("@codesift/core-darwin-arm64");
  expect(result.pins["@codesift/core-darwin-arm64"]).toBe("1.2.3");
});

it("recovers a write accepted by npm before the client lost its response", () => {
  const result = publishWithFailure("linux-x64-gnu", "lost-response");
  expect(result.status).toBe(0);
  expect(result.uploads.filter(({ name }) => name === "@codesift/core-linux-x64-gnu"))
    .toEqual([{ name: "@codesift/core-linux-x64-gnu", target: "core.tgz" }]);
  expect(result.pins["@codesift/core-linux-x64-gnu"]).toBe("1.2.3");
});
