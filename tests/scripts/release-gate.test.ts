import { describe, expect, it } from "vitest";
import { checkVersion, waitForCI } from "../../scripts/release-gate.mjs";

const sha = "a".repeat(40);
const run = {
  id: 123, run_attempt: 2, event: "push", head_branch: "main", head_sha: sha,
  path: ".github/workflows/test.yml", status: "completed", conclusion: "success",
};
const gate = { name: "ci-ok", head_sha: sha, run_attempt: 2, status: "completed", conclusion: "success" };

function apiFor(runs: object[], jobs: object[] = [gate]) {
  return (path: string) => path.endsWith("/jobs?per_page=100") ? { jobs } : { workflow_runs: runs };
}

describe("release eligibility", () => {
  const pkg = { name: "codesift-mcp", version: "1.2.3" };
  const lock = { ...pkg, packages: { "": pkg } };

  it("accepts a stable tag when the manifest and both lockfile versions agree", () => {
    expect(() => checkVersion("v1.2.3", pkg, lock)).not.toThrow();
  });

  it("rejects prereleases even when all versions agree", () => {
    const preview = { ...pkg, version: "1.2.3-rc.1" };
    expect(() => checkVersion("v1.2.3-rc.1", preview, { ...preview, packages: { "": preview } })).toThrow(/stable/);
  });

  it.each([
    ["v1.2.4", lock],
    ["v1.2.3", { ...lock, version: "1.2.2" }],
    ["v1.2.3", { ...lock, packages: { "": { ...pkg, version: "1.2.2" } } }],
    ["v1.2.3", { ...pkg, packages: {} }],
  ] as const)("rejects inconsistent tag or lockfile versions (%#)", (tag, lockfile) => {
    expect(() => checkVersion(tag, pkg, lockfile)).toThrow(/version/i);
  });

  it.each([
    ["failed native matrix", { conclusion: "failure" }],
    ["cancelled main run", { conclusion: "cancelled" }],
    ["manual reroute", { event: "workflow_dispatch" }],
    ["another branch", { head_branch: "develop" }],
    ["another commit", { head_sha: "b".repeat(40) }],
    ["another workflow", { path: ".github/workflows/other.yml" }],
  ] as const)("rejects %s even with an older green run", async (_, invalid) => {
    await expect(waitForCI(sha, apiFor([{ ...run, ...invalid }, run]))).rejects.toThrow(/CI/);
  });

  it.each([
    ["missing", []],
    ["duplicate", [gate, gate]],
    ["incomplete", [{ ...gate, status: "in_progress" }]],
    ["skipped", [{ ...gate, conclusion: "skipped" }]],
    ["older attempt", [{ ...gate, run_attempt: 1 }]],
    ["another SHA", [{ ...gate, head_sha: "b".repeat(40) }]],
  ] as const)("rejects a green workflow with a %s ci-ok job", async (_, jobs) => {
    await expect(waitForCI(sha, apiFor([run], [...jobs]))).rejects.toThrow(/ci-ok/);
  });

  it("waits through the tag/push race and accepts only the completed attempt", async () => {
    const list = [[], [{ ...run, status: "in_progress", conclusion: null }], [run]];
    const read = (path: string) => apiFor(list.shift() ?? [])(path);
    await expect(waitForCI(sha, read, { attempts: 3, intervalMs: 0 })).resolves.toBe(run.id);
  });

  it("stops waiting if main never gets a test run", async () => {
    await expect(waitForCI(sha, apiFor([]), { attempts: 2, intervalMs: 0 })).rejects.toThrow(/timed out/i);
  });
});
