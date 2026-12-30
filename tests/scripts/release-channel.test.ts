import { expect, it } from "vitest";
import { checkCandidate, promotionNeeded } from "../../scripts/release-channel.mjs";
import { waitForPackage } from "../../scripts/release-registry.mjs";

const version = "0.26.17";
const sha = "a".repeat(40);
const pins = { "@codesift/core-darwin-arm64": version, "@codesift/core-linux-x64-gnu": version };
const candidate = { name: "codesift-mcp", version, gitHead: sha, optionalDependencies: pins };

it("waits for an accepted version to become readable before checking its pins", async () => {
  const reads = [null, null, candidate];
  await expect(waitForPackage("codesift-mcp@0.26.17", () => reads.shift(), { attempts: 3, intervalMs: 0 }))
    .resolves.toEqual(candidate);
});

it("fails closed if the registry never serves the uploaded version", async () => {
  await expect(waitForPackage("codesift-mcp@0.26.17", () => null, { attempts: 2, intervalMs: 0 }))
    .rejects.toThrow(/did not appear/);
});

it("allows an exact rerun to resume at smoke testing without republishing the version", () => {
  expect(checkCandidate(candidate, version, sha)).toBe(true);
  expect(checkCandidate(null, version, sha)).toBe(false);
});

it.each([
  ["another commit", { gitHead: "b".repeat(40) }, /tagged commit/],
  ["another version", { version: "0.26.16" }, /tagged commit/],
  ["missing macOS", { optionalDependencies: { "@codesift/core-linux-x64-gnu": version } }, /darwin-arm64/],
  ["stale Linux", { optionalDependencies: { ...pins, "@codesift/core-linux-x64-gnu": "0.26.16" } }, /linux-x64-gnu/],
] as const)("rejects an existing candidate with %s", (_, patch, expected) => {
  expect(() => checkCandidate({ ...candidate, ...patch }, version, sha)).toThrow(expected);
});

it("compares release numbers numerically and is idempotent after promotion", () => {
  expect(promotionNeeded(version, { latest: "0.26.9", candidate: version })).toBe(true);
  expect(promotionNeeded(version, { latest: version })).toBe(false);
});

it.each([
  ["newer stable release", { latest: "0.27.0", candidate: version }, /backwards/],
  ["replaced candidate", { latest: "0.26.16", candidate: "0.26.18" }, /owns the candidate/],
  ["unknown current version", { candidate: version }, /current stable npm version/],
  ["invalid current version", { latest: "invalid", candidate: version }, /current stable npm version/],
] as const)("does not overwrite latest on retry with %s", (_, tags, expected) => {
  expect(() => promotionNeeded(version, tags)).toThrow(expected);
});
