/**
 * `detectRepoFrameworks` / `resolveRepoHonoEntryFile` on a REAL index (ADR-004 stage 2).
 *
 * The Hono tools, nest_audit and the cross-repo resolver used to load the whole index to answer
 * these two questions. The narrow path must give the same answer as the old one — same frameworks,
 * same first `new Hono(` symbol — so the narrow reads run FIRST, while nothing is resident, and are
 * then compared with the old functions applied to the full index.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { loadConfig, resetConfigCache } from "../../src/config.js";
import { sqlitePathFor } from "../../src/storage/index-paths.js";
import { getIndexPath } from "../../src/storage/index-store.js";
import { codeIndexes } from "../../src/tools/index-tools/state.js";
import { getRepoOutline } from "../../src/tools/outline-tools.js";
import { getCodeIndex, indexFolder } from "../../src/tools/index-tools.js";
import { detectRepoFrameworks, resolveRepoHonoEntryFile } from "../../src/tools/framework-detect-repo.js";
import { resolveHonoEntryFile } from "../../src/tools/hono-entry-resolver.js";
import { detectFrameworks } from "../../src/utils/framework-detect.js";

const FILES: Record<string, string> = {
  "src/a-utils.ts": `export function add(a: number, b: number): number {
  return a + b;
}
`,
  "src/server.ts": `import { Hono } from "hono";

export function buildApp() {
  const app = new Hono();
  app.get("/health", (c) => c.text("ok"));
  return app;
}
`,
  "src/second.ts": `import { Hono } from "hono";

export function buildOther() {
  return new Hono();
}
`,
  "src/main.kt": `fun main() {}
`,
};

let tmpDir = "";
let projDir = "";
let repo = "";

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "codesift-fw-detect-repo-"));
  projDir = join(tmpDir, "fw-detect-project");
  process.env["CODESIFT_DATA_DIR"] = join(tmpDir, ".codesift");
  resetConfigCache();
  for (const [rel, content] of Object.entries(FILES)) {
    const full = join(projDir, rel);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content);
  }
  repo = (await indexFolder(projDir, { watch: false })).repo;
}, 60_000);

afterAll(async () => {
  delete process.env["CODESIFT_DATA_DIR"];
  resetConfigCache();
  if (tmpDir) await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** One file, so index order is source order: `count` functions, the last one instantiating Hono. */
async function indexHonoAt(name: string, count: number): Promise<string> {
  const dir = join(tmpDir, name);
  await mkdir(dir, { recursive: true });
  const lines = Array.from({ length: count }, (_, i) =>
    i === count - 1 ? "export function last() { return new Hono(); }" : `export function f${i}() { return ${i}; }`);
  await writeFile(join(dir, "app.ts"), lines.join("\n"));
  const indexed = await indexFolder(dir, { watch: false });
  expect(indexed.symbol_count).toBe(count);
  return indexed.repo;
}

describe("detectRepoFrameworks", () => {
  // Bug it catches: a narrow read of 199 or 201 rows, which answers differently from
  // `detectFrameworks` on the full index only when the marker sits on the edge of the sample.
  it.each([
    { position: 200, detected: true },
    { position: 201, detected: false },
  ])("a marker in symbol $position: detected = $detected, from the database and the resident index", async ({ position, detected }) => {
    const name = await indexHonoAt(`fw-sample-${position}`, position);
    codeIndexes.clear();
    expect((await detectRepoFrameworks(name))!.frameworks.has("hono")).toBe(detected);
    await getCodeIndex(name); // resident from here on
    expect((await detectRepoFrameworks(name))!.frameworks.has("hono")).toBe(detected);
  });

  // Bug it catches: a narrow read that skips the extractor-version check answers from rows an older
  // extractor wrote, where the full load says the repo must be indexed again.
  it("answers not found, not an empty or old result, for an index of an older extractor", async () => {
    const name = await indexHonoAt("fw-stale", 3);
    expect(await detectRepoFrameworks(name)).not.toBeNull();
    codeIndexes.clear();
    const db = new DatabaseSync(sqlitePathFor(getIndexPath(loadConfig().dataDir, join(tmpDir, "fw-stale"))));
    try {
      const changed = db
        .prepare("UPDATE meta SET value = ? WHERE key = 'extractor_version'")
        .run(JSON.stringify({ typescript: "0" }));
      expect(changed.changes).toBe(1);
    } finally {
      db.close();
    }

    expect(await getCodeIndex(name)).toBeNull();
    expect(await detectRepoFrameworks(name)).toBeNull();
    await expect(getRepoOutline(name)).rejects.toThrow(/not found/);
  });

  it("matches detectFrameworks on the full index, and the first Hono symbol matches too", async () => {
    // Narrow first: indexFolder leaves nothing resident, so these are served by the database.
    const scan = await detectRepoFrameworks(repo);
    expect(scan).not.toBeNull();
    const entry = await resolveRepoHonoEntryFile(repo, scan!.root);

    const index = await getCodeIndex(repo);
    expect(index).not.toBeNull();
    expect([...scan!.frameworks].sort()).toEqual([...detectFrameworks(index!)].sort());
    expect(scan!.frameworks.has("hono")).toBe(true);
    expect(scan!.frameworks.has("kotlin-android")).toBe(true);
    expect(entry).toBe(resolveHonoEntryFile(index!));
    // Index order is the parser pool's completion order, not alphabetical — so which of the two
    // Hono files is "first" is not fixed; that both paths agree on it is the property that matters.
    expect([join(projDir, "src/server.ts"), join(projDir, "src/second.ts")]).toContain(entry);
  });

  it("returns null for a repo that is not indexed", async () => {
    expect(await detectRepoFrameworks("local/no-such-repo")).toBeNull();
  });
});
