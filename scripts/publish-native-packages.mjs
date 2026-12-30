#!/usr/bin/env node
// Usage: node scripts/publish-native-packages.mjs --artifacts <dir> [--dry-run]
// Inject native pins at release time only. A pin in the checkout would make npm ci
// resolve a version that does not exist yet.
import { appendFileSync, copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { npm, readPackage, requiredPlatforms, waitForPackage } from "./release-registry.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n");

function platform(tag, artifacts, version) {
  const dir = join(root, "npm", tag);
  const pkg = { ...readJson(join(dir, "package.json")), version };
  const file = `codesift-core.${tag}.node`;
  if (pkg.name !== `@codesift/core-${tag}` || pkg.main !== file) throw new Error(`Invalid template for ${tag}`);
  const built = [join(artifacts, `native-${tag}`, file), join(artifacts, file)].find(existsSync);
  if (!built || !statSync(built).isFile() || statSync(built).size === 0) return null;
  return { dir, pkg, file, built, spec: `${pkg.name}@${version}` };
}

function verify(record, manifest, integrity) {
  const { pkg, spec } = record;
  if (manifest?.name !== pkg.name || manifest.version !== pkg.version || manifest.dist?.integrity !== integrity) {
    throw new Error(`${spec} is missing or differs from the built package`);
  }
}

// Pack once, so a retry can distinguish our upload from an unrelated package at
// the same immutable version. The temporary directory never changes the template.
function publish(record, dryRun) {
  const { dir, pkg, file, built, spec } = record;
  const cwd = mkdtempSync(join(tmpdir(), "codesift-native-"));
  try {
    writeJson(join(cwd, "package.json"), pkg);
    copyFileSync(join(dir, "README.md"), join(cwd, "README.md"));
    copyFileSync(built, join(cwd, file));
    const pack = npm(["pack", "--ignore-scripts", "--json"], { cwd, capture: true });
    if (pack.status !== 0) throw new Error(`Cannot pack ${spec}`);
    const [{ filename, integrity }] = JSON.parse(pack.stdout);
    if (!integrity || !filename) throw new Error(`Missing archive metadata for ${spec}`);
    const existing = dryRun ? null : readPackage(spec);
    if (existing) {
      verify(record, existing, integrity);
      return;
    }

    const args = ["publish", filename, "--access", "public", "--ignore-scripts"];
    if (dryRun) args.push("--dry-run");
    const result = npm(args, { cwd });
    if (result.status !== 0) {
      // The registry may have accepted the write before the client lost the response.
      if (dryRun) throw new Error(`Cannot dry-run ${spec}`);
      verify(record, readPackage(spec), integrity);
      return;
    }
    return integrity;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function main() {
  const index = process.argv.indexOf("--artifacts");
  const artifacts = index > 0 && process.argv[index + 1];
  if (!artifacts) throw new Error("Expected --artifacts <directory>");
  const dryRun = process.argv.includes("--dry-run");
  const mainPath = join(root, "package.json");
  const mainPkg = readJson(mainPath);
  const tags = readdirSync(join(root, "npm"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const builds = new Map(tags.map((tag) => [tag, platform(tag, artifacts, mainPkg.version)]));
  // Check all mandatory inputs before the first registry write.
  for (const tag of requiredPlatforms) {
    if (!builds.get(tag)) throw new Error(`Missing required native build for ${tag}`);
  }

  const optional = Object.fromEntries(
    Object.entries(mainPkg.optionalDependencies ?? {}).filter(([name]) => !name.startsWith("@codesift/core-")),
  );
  const summary = ["### Native platform packages", ""];
  // Upload serially. Wait for registry propagation in parallel across platforms.
  const pending = [];
  for (const [tag, record] of builds) {
    try {
      if (!record) throw new Error("no binary");
      const integrity = publish(record, dryRun);
      pending.push({ tag, record, integrity });
    } catch (error) {
      if (requiredPlatforms.includes(tag)) throw new Error(`Required ${tag}: ${error.message}`);
      summary.push(`- Skipped ${tag}: ${error.message}`);
    }
  }
  const results = await Promise.allSettled(pending.map(async ({ record, integrity }) => {
    if (integrity && !dryRun) verify(record, await waitForPackage(record.spec), integrity);
  }));
  for (const [i, result] of results.entries()) {
    const { tag, record } = pending[i];
    if (result.status === "rejected") {
      if (requiredPlatforms.includes(tag)) throw result.reason;
      summary.push(`- Skipped ${tag}: ${result.reason.message}`);
    } else {
      optional[record.pkg.name] = mainPkg.version;
      summary.push(`- ${dryRun ? "Would publish" : "Verified"} ${record.spec}`);
    }
  }
  if (!dryRun) writeJson(mainPath, { ...mainPkg, optionalDependencies: optional });
  console.log(summary.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
