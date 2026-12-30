#!/usr/bin/env node
// A tag push is independent of the main push. Only the latter runs the complete
// matrix. Look up that workflow by file, event, branch and exact commit.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export function checkVersion(tag, pkg, lock) {
  if (pkg.name !== "codesift-mcp" || !/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)
      || tag !== `v${pkg.version}` || pkg.version !== lock.version || pkg.version !== lock.packages?.[""]?.version) {
    throw new Error("Release tag must match the stable version in package.json and package-lock.json");
  }
}

export async function waitForCI(sha, read, { attempts = 90, intervalMs = 20_000 } = {}) {
  const query = `workflows/test.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=1`;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await delay(intervalMs);
    const [run] = read(query).workflow_runs;
    if (!run) continue;
    if (run.event !== "push" || run.head_branch !== "main" || run.head_sha !== sha
        || run.path !== ".github/workflows/test.yml") {
      throw new Error("CI result is not from the main push of the tagged commit");
    }
    if (run.status !== "completed") continue;
    if (run.conclusion !== "success") throw new Error(`CI run ${run.id} concluded ${run.conclusion}`);

    // A workflow can be green if a job was skipped. Check the aggregate job
    // on this attempt, never a green result left over from an earlier attempt.
    const { jobs } = read(`runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    const gates = jobs.filter((job) => job.name === "ci-ok");
    if (gates.length !== 1 || gates[0].status !== "completed" || gates[0].conclusion !== "success"
        || gates[0].head_sha !== sha || gates[0].run_attempt !== run.run_attempt) {
      throw new Error(`CI run ${run.id} has no successful ci-ok for this attempt`);
    }
    return run.id;
  }
  throw new Error(`CI timed out waiting for test.yml on main at ${sha}`);
}

function github(path) {
  const endpoint = `repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`;
  return JSON.parse(execFileSync("gh", ["api", endpoint], { encoding: "utf8", timeout: 30_000 }));
}

async function main() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const tag = process.env.GITHUB_REF_NAME;
  checkVersion(tag, read("package.json"), read("package-lock.json"));
  const sha = git("rev-parse", "HEAD");
  if (process.env.GITHUB_REF !== `refs/tags/${tag}` || sha !== git("rev-parse", `refs/tags/${tag}^{commit}`)
      || sha !== git("rev-parse", `${process.env.GITHUB_SHA}^{commit}`)) {
    throw new Error("Release checkout does not match the pushed tag");
  }
  git("merge-base", "--is-ancestor", sha, "refs/remotes/origin/main");
  const runId = await waitForCI(sha, github);
  console.log(`Verified ${tag} at ${sha} against main CI run ${runId}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
