#!/usr/bin/env node
// The main package is installable by exact version while both smoke jobs run.
// Only the promotion job may change the default installation channel.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { npm, readPackage, requiredPlatforms, waitForPackage } from "./release-registry.mjs";

function stableParts(value) {
  if (typeof value !== "string" || !/^\d+\.\d+\.\d+$/.test(value)) {
    throw new Error("Cannot determine the current stable npm version");
  }
  return value.split(".").map(BigInt);
}

function newerThan(version, latest) {
  const current = stableParts(latest);
  const next = stableParts(version);
  const changed = next.findIndex((value, i) => value !== current[i]);
  return changed >= 0 && next[changed] > current[changed];
}

export function promotionNeeded(version, tags) {
  if (tags?.latest === version) return false;
  if (!newerThan(version, tags?.latest)) throw new Error("Refusing to move latest backwards");
  if (tags.candidate !== version) throw new Error("Another release owns the candidate tag");
  return true;
}

export function checkCandidate(manifest, version, sha) {
  if (manifest === null) return false;
  if (manifest.name !== "codesift-mcp" || manifest.version !== version || manifest.gitHead !== sha) {
    throw new Error("The npm version does not belong to the tagged commit");
  }
  for (const tag of requiredPlatforms) {
    if (manifest.optionalDependencies?.[`@codesift/core-${tag}`] !== version) {
      throw new Error(`Required native pin for ${tag} missing or mismatched`);
    }
  }
  return true;
}

async function main() {
  const command = process.argv[2];
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const spec = `codesift-mcp@${pkg.version}`;
  const existing = readPackage(spec);
  const published = checkCandidate(existing, pkg.version, sha);

  if (command === "inspect") {
    // An old tag must not change the native packages' default versions either.
    const current = readPackage("codesift-mcp@latest");
    if (!published && !newerThan(pkg.version, current?.version)) {
      throw new Error("A new release must be newer than latest");
    }
    appendFileSync(process.env.GITHUB_OUTPUT, `published=${published}\n`);
    return;
  }

  if (command === "publish") {
    if (published) {
      console.log(`${spec} is already published for this commit. Resuming at smoke tests.`);
      return;
    }
    // Reject an incomplete manifest before the irreversible registry write.
    checkCandidate({ ...pkg, gitHead: sha }, pkg.version, sha);
    const result = npm(["publish", "--tag", "candidate", "--ignore-scripts"]);
    if (result.status !== 0) throw new Error(`Cannot publish ${spec} as candidate`);
    checkCandidate(await waitForPackage(spec), pkg.version, sha);
    return;
  }

  if (command !== "promote" || !published) throw new Error(`Expected a published candidate for ${spec}`);
  if (!promotionNeeded(pkg.version, existing["dist-tags"])) {
    console.log(`${spec} is already latest`);
    return;
  }
  if (npm(["dist-tag", "add", spec, "latest", "--prefer-online"]).status !== 0) {
    throw new Error("Promotion failed. Check Allow npm dist-tag on the npm trusted publisher, then retry this job.");
  }
  const latest = await waitForPackage(spec, (key) => {
    const next = readPackage(key);
    return next?.["dist-tags"]?.latest === pkg.version ? next : null;
  });
  checkCandidate(latest, pkg.version, sha);
  console.log(`Verified ${spec} as latest`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
