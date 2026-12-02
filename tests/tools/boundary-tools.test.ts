import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});
import { checkBoundaries } from "../../src/tools/boundary-tools.js";
import { indexFolder } from "../../src/tools/index-tools.js";
import { resetConfigCache } from "../../src/config.js";
import { mkdtempSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import * as fs from "node:fs/promises";
import { execSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

let repo: string;
let testDir: string;
let dataDir: string;

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), "codesift-boundary-data-"));
  process.env["CODESIFT_DATA_DIR"] = path.join(dataDir, ".codesift");
  resetConfigCache();

  testDir = realpathSync(mkdtempSync(path.join(tmpdir(), "boundary-test-")));
  execSync("git init", { cwd: testDir, stdio: "ignore" });
  execSync("git config user.email test@test.com && git config user.name Test", { cwd: testDir, stdio: "ignore" });

  // Create layered architecture:
  // domain/ — pure business logic, should not import infrastructure/
  // application/ — use cases, can import domain/
  // infrastructure/ — DB, HTTP, can import domain/ and application/
  mkdirSync(path.join(testDir, "src/domain"), { recursive: true });
  mkdirSync(path.join(testDir, "src/application"), { recursive: true });
  mkdirSync(path.join(testDir, "src/infrastructure"), { recursive: true });

  writeFileSync(path.join(testDir, "src/domain/user.ts"),
    `export interface User { id: string; name: string; }\n`);

  writeFileSync(path.join(testDir, "src/domain/order.ts"),
    `import type { User } from "./user.js";\nexport interface Order { user: User; total: number; }\n`);

  writeFileSync(path.join(testDir, "src/application/create-order.ts"),
    `import type { Order } from "../domain/order.js";\nexport function createOrder(): Order { return {} as Order; }\n`);

  // Violation: domain imports infrastructure
  writeFileSync(path.join(testDir, "src/domain/bad-dependency.ts"),
    `import { saveToDb } from "../infrastructure/db.js";\nexport function persist() { saveToDb(); }\n`);

  writeFileSync(path.join(testDir, "src/infrastructure/db.ts"),
    `export function saveToDb() {}\n`);

  writeFileSync(path.join(testDir, "src/infrastructure/api.ts"),
    `import { createOrder } from "../application/create-order.js";\nexport function handleRequest() { createOrder(); }\n`);

  execSync("git add -A && git commit -m init", { cwd: testDir, stdio: "ignore" });
  const result = await indexFolder(testDir, { watch: false });
  repo = result.repo;
}, 30_000);

afterAll(async () => {
  delete process.env["CODESIFT_DATA_DIR"];
  resetConfigCache();
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
});

describe("checkBoundaries", () => {
  it("detects cannot_import violation", async () => {
    const result = await checkBoundaries(repo, [
      { from: "src/domain", cannot_import: ["src/infrastructure"] },
    ]);

    expect(result.passed).toBe(false);
    expect(result.violations.length).toBeGreaterThanOrEqual(1);
    expect(result.violations[0]!.file).toContain("domain/bad-dependency");
    expect(result.violations[0]!.imports).toContain("infrastructure/db");
  });

  it("passes when no violations exist", async () => {
    const result = await checkBoundaries(repo, [
      { from: "src/application", cannot_import: ["src/infrastructure"] },
    ]);

    expect(result.passed).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it("checks can_only_import allowlist", async () => {
    const result = await checkBoundaries(repo, [
      { from: "src/domain", can_only_import: ["src/domain"] },
    ]);

    expect(result.passed).toBe(false);
    // domain/bad-dependency imports infrastructure — not in allowlist
    const infraViolation = result.violations.find((v) => v.imports.includes("infrastructure"));
    expect(infraViolation).toBeDefined();
  });

  it("allows imports within same layer with can_only_import", async () => {
    const result = await checkBoundaries(repo, [
      { from: "src/application", can_only_import: ["src/domain", "src/application"] },
    ]);

    expect(result.passed).toBe(true);
  });

  it("returns empty result for empty rules", async () => {
    const result = await checkBoundaries(repo, []);
    expect(result.passed).toBe(true);
    expect(result.edges_checked).toBe(0);
  });

  it("reports edges_checked and rules_applied counts", async () => {
    const result = await checkBoundaries(repo, [
      { from: "src/domain", cannot_import: ["src/infrastructure"] },
      { from: "src/application", cannot_import: ["src/infrastructure"] },
    ]);

    expect(result.edges_checked).toBeGreaterThan(0);
    expect(result.rules_applied).toBe(2);
  });

  it("bounds source reads without hiding cross-scope violations or declaring a partial pass", async () => {
    const reads = vi.mocked(fs.readFile);
    reads.mockClear();
    try {
      const rules = [{ from: "src/", cannot_import: ["src/infrastructure"] }];
      const started = performance.now();
      const result = await checkBoundaries(repo, rules, { file_pattern: "src/domain", max_files: 1 });
      const sourceReads = reads.mock.calls.filter(([file]) => String(file).startsWith(path.join(testDir, "src") + path.sep));
      console.info(`boundary scan: ${sourceReads.length} source reads, ${(performance.now() - started).toFixed(1)} ms`);
      expect(sourceReads.map(([file]) => String(file))).toEqual([path.join(testDir, "src/domain/bad-dependency.ts")]);
      expect(result.violations).toEqual([expect.objectContaining({ imports: "src/infrastructure/db.ts" })]);
      expect(result).toMatchObject({ incomplete: true, passed: false, files_checked: 1, total_files: 3, next_offset: 1 });
      const nextPage = await checkBoundaries(repo, rules, { file_pattern: "src/domain", max_files: 2, file_offset: result.next_offset, index_updated_at: result.index_updated_at });
      expect(nextPage).toMatchObject({ incomplete: true, passed: false, files_checked: 2, violations: [] });
      expect(nextPage.next_offset).toBeUndefined();
      await expect(checkBoundaries(repo, rules, { file_pattern: "src/domain", file_offset: 1, index_updated_at: -1 })).rejects.toThrow("index changed");
      const noViolation = await checkBoundaries(repo, [{ from: "src/domain", cannot_import: ["missing"] }], { file_pattern: "src/domain", max_files: 1 });
      expect(noViolation).toMatchObject({ incomplete: true, passed: false, violations: [] });
      expect(await checkBoundaries(repo, rules, { file_pattern: "src/domain" })).toMatchObject({ incomplete: false, passed: false, files_checked: 3 });
    } finally {
      reads.mockClear();
    }
  });

  it("throws on missing repo", async () => {
    await expect(
      checkBoundaries("local/nonexistent", [{ from: "x", cannot_import: ["y"] }]),
    ).rejects.toThrow("Repository not found");
  });
});
