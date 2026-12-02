/**
 * Integration smoke test for review_diff.
 *
 * Creates a real git repo in a tmpdir, indexes it, and runs reviewDiff
 * end-to-end without any mocks.
 */
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { indexFolder } from "../../src/tools/index-tools.js";
import { reviewDiff } from "../../src/tools/review-diff-tools.js";
import { changedSymbols, diffOutline } from "../../src/tools/diff-tools.js";
import { formatChangedSymbols, formatDiffOutline, formatReviewDiff } from "../../src/formatters.js";
import { resetConfigCache } from "../../src/config.js";
import { resetSecretCache } from "../../src/tools/secret-tools.js";

let tmpDir: string;
let fixtureDir: string;
let repoName: string;

function git(...args: string[]): string {
  return execFileSync("git", args, {
    cwd: fixtureDir,
    encoding: "utf-8",
    env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@test.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@test.com" },
  });
}

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "codesift-review-diff-"));
  fixtureDir = join(tmpDir, "review-project");
  await mkdir(join(fixtureDir, "src"), { recursive: true });

  // Isolate codesift data
  process.env["CODESIFT_DATA_DIR"] = join(tmpDir, ".codesift");
  resetConfigCache();
  resetSecretCache();

  // --- First commit: initial file ---
  git("init", "-b", "main");
  await writeFile(
    join(fixtureDir, "src", "example.ts"),
    `export function greet(name: string): string {
  console.log("greeting");
  return "Hello, " + name;
}
`,
  );
  git("add", ".");
  git("commit", "-m", "initial commit");

  // --- Second commit: modify the file ---
  await writeFile(
    join(fixtureDir, "src", "example.ts"),
    `export function greet(name: string): string {
  console.log("greeting");
  return "Hello, " + name;
}

export function farewell(name: string): string {
  console.log("farewell");
  return "Goodbye, " + name;
}
`,
  );
  git("add", ".");
  git("commit", "-m", "add farewell function");

  // Index the repo
  await indexFolder(fixtureDir, { watch: false });
  repoName = `local/${basename(fixtureDir)}`;
});

afterAll(async () => {
  delete process.env["CODESIFT_DATA_DIR"];
  resetConfigCache();
  resetSecretCache();
  await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("review_diff integration", () => {
  it("returns valid structure for a real diff", async () => {
    const result = await reviewDiff(repoName, {
      repo: repoName,
      since: "HEAD~1",
    });

    // Core structure
    expect(result.verdict).toBeTypeOf("string");
    expect(["pass", "warn", "fail"]).toContain(result.verdict);
    expect(result.score).toBeTypeOf("number");
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
    expect(result.diff_stats.files_changed).toBe(1);
    expect(Array.isArray(result.checks)).toBe(true);
    expect(result.checks.length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(result.findings)).toBe(true);
    expect(result.duration_ms).toBeTypeOf("number");
    expect(result.duration_ms).toBeGreaterThan(0);

    // No error field on success
    expect(result.error).toBeUndefined();

    // Serializes to valid JSON without truncation
    const json = JSON.stringify(result);
    expect(() => JSON.parse(json)).not.toThrow();
  });

  it("returns pass with score 100 for empty diff", async () => {
    const result = await reviewDiff(repoName, {
      repo: repoName,
      since: "HEAD",
    });

    expect(result.verdict).toBe("pass");
    expect(result.score).toBe(100);
    expect(result.diff_stats.files_changed).toBe(0);
    expect(result.checks).toHaveLength(0);
    expect(result.findings).toHaveLength(0);
    expect(result.error).toBeUndefined();
  });
});

describe("changed-file coverage in a scoped worktree", () => {
  it("reports uncovered native paths rather than treating partial and unsupported diffs as empty", async () => {
    const worktree = join(tmpDir, "scoped-review");
    git("worktree", "add", "-b", "scoped-review", worktree);
    const worktreeGit = (...args: string[]) => git("-C", worktree, ...args);
    await writeFile(join(worktree, "script.mjs"), "export const value = 1;\n");
    worktreeGit("add", "script.mjs");
    worktreeGit("commit", "-m", "add unsupported script");
    const scriptCommit = worktreeGit("rev-parse", "HEAD").trim();

    const emptyIndex = await indexFolder(worktree, { watch: false, include_paths: ["script.mjs"] });
    expect(emptyIndex.file_count).toBe(0);

    const unsupported = await reviewDiff(worktree, { repo: worktree, since: scriptCommit + "^", until: scriptCommit });
    expect(unsupported.diff_stats).toEqual({ files_changed: 1, files_reviewed: 0 });
    expect(unsupported.verdict).not.toBe("pass");
    expect(unsupported.score_scope).toBe("none");
    expect(unsupported.checks).toEqual([]);
    expect(unsupported.coverage).toMatchObject({
      status: "not_analyzed",
      covered: [],
      uncovered: [{ file: "script.mjs", change: "A", uncovered_reason: expect.any(String) }],
    });

    const unsupportedSymbols = await changedSymbols(worktree, scriptCommit + "^", scriptCommit);
    const unsupportedOutline = await diffOutline(worktree, scriptCommit + "^", scriptCommit);
    expect(unsupportedSymbols).toEqual([
      expect.objectContaining({ file: "script.mjs", symbols: [], uncovered_reason: expect.any(String) }),
    ]);
    expect(unsupportedOutline.coverage).toEqual(unsupported.coverage);
    expect(formatChangedSymbols(unsupportedSymbols)).toContain("not_analyzed");
    expect(formatDiffOutline(unsupportedOutline)).toContain("script.mjs");
    expect(formatReviewDiff(unsupported)).toContain("not_analyzed");

    await writeFile(join(worktree, "src", "example.ts"), "export function greet() { return 'changed'; }\n");
    await writeFile(join(worktree, "remove.ts"), "export const removed = true;\n");
    await writeFile(join(worktree, "rename.ts"), "export const renamed = true;\n");
    worktreeGit("add", "src/example.ts", "remove.ts", "rename.ts");
    worktreeGit("commit", "-m", "prepare mixed diff");
    await writeFile(join(worktree, "src", "example.ts"), "export function greet() { return 'again'; }\n");
    worktreeGit("rm", "remove.ts");
    worktreeGit("mv", "rename.ts", "renamed file.ts");
    await writeFile(join(worktree, "script.mjs"), "export const value = 2;\n");
    worktreeGit("add", "src/example.ts", "script.mjs");
    worktreeGit("commit", "-m", "mixed changes");

    const scoped = await indexFolder(worktree, { watch: false, include_paths: ["src/**"] });
    expect(scoped.file_count).toBe(1);

    const mixed = await reviewDiff(worktree, { repo: worktree, since: "HEAD~1", checks: "complexity" });
    const mixedSymbols = await changedSymbols(worktree, "HEAD~1");
    const mixedOutline = await diffOutline(worktree, "HEAD~1");
    expect(mixed.diff_stats).toEqual({ files_changed: 4, files_reviewed: 1 });
    expect(mixed.verdict).not.toBe("pass");
    expect(mixed.score_scope).toBe("analyzed_paths");
    expect(mixed.coverage).toMatchObject({
      status: "degraded",
      covered: [{ file: "src/example.ts", change: "M" }],
      uncovered: [
        { file: "remove.ts", change: "D", uncovered_reason: expect.any(String) },
        { file: "renamed file.ts", previous_file: "rename.ts", change: "R100", uncovered_reason: expect.any(String) },
        { file: "script.mjs", change: "M", uncovered_reason: expect.any(String) },
      ],
    });
    expect(mixedOutline.coverage).toEqual(mixed.coverage);
    expect(mixedSymbols.map(({ symbols: _symbols, ...path }) => path)).toEqual(
      expect.arrayContaining([...mixed.coverage!.covered, ...mixed.coverage!.uncovered]),
    );
    expect(mixedOutline.deleted).toEqual(["remove.ts"]);
    expect(mixedOutline.modified.map((symbol) => symbol.name)).toContain("greet");
    expect(formatChangedSymbols(mixedSymbols)).toContain("degraded");
    expect(formatChangedSymbols(mixedSymbols, 1)).toContain("degraded (1 covered, 3 uncovered)");
    expect(formatReviewDiff(mixed)).toContain("degraded");
    expect(formatReviewDiff(mixed)).toContain("analyzed paths only");

    const empty = await reviewDiff(worktree, { repo: worktree, since: "HEAD" });
    expect(empty.coverage).toEqual({ status: "empty", covered: [], uncovered: [] });
    expect(empty.verdict).toBe("pass");
    expect(await changedSymbols(worktree, "HEAD")).toEqual([]);
    expect((await diffOutline(worktree, "HEAD")).coverage).toEqual(empty.coverage);
  });
});
