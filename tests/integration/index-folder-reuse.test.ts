/** Which files `index_folder` parses again when an index already exists (snapshot-reuse.ts). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { indexFolder, resetIndexFolderRedundancyForTesting } from "../../src/tools/index-tools.js";
import { EXTRACTOR_VERSIONS } from "../../src/tools/index-shared.js";
import { getIndexPath, loadIndex, saveIndex } from "../../src/storage/index-store.js";
import { resetConfigCache } from "../../src/config.js";

let tmpDir: string;
let project: string;
let indexPath: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "codesift-reuse-"));
  project = join(tmpDir, "reuse-project");
  await mkdir(join(project, "ts"), { recursive: true });
  await mkdir(join(project, "py"), { recursive: true });
  process.env["CODESIFT_DATA_DIR"] = join(tmpDir, ".codesift");
  resetConfigCache();
  resetIndexFolderRedundancyForTesting();
  indexPath = getIndexPath(join(tmpDir, ".codesift"), project);
});

afterEach(async () => {
  delete process.env["CODESIFT_DATA_DIR"];
  resetConfigCache();
  await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function symbolNames(): Promise<string[]> {
  return (await loadIndex(indexPath))!.symbols.map((sym) => sym.name).sort();
}

describe("after an extractor version bump", () => {
  /** An index as an older TypeScript extractor would have left it, its files untouched since. */
  async function indexFromOlderTypescriptExtractor(): Promise<void> {
    await writeFile(join(project, "ts/a.ts"), "export function alpha() { return 1; }\n");
    await writeFile(join(project, "py/b.py"), "def beta():\n    return 2\n");
    await indexFolder(project, { watch: false });
    const index = (await loadIndex(indexPath))!;
    await saveIndex(indexPath, {
      ...index,
      extractor_version: { ...EXTRACTOR_VERSIONS, typescript: "2.1.0" },
      symbols: index.symbols.map((sym) => ({ ...sym, name: `old_${sym.name}` })),
    });
  }

  // Bug: symbols were reused by mtime and saved under the CURRENT versions, so a bump never reached
  // an unchanged file and nothing marked it stale afterwards.
  it("extracts that language's unchanged files again, and only those", async () => {
    await indexFromOlderTypescriptExtractor();
    await indexFolder(project, { watch: false });
    expect(await symbolNames()).toEqual(["alpha", "old_beta"]);
  });

  it("still reaches the files a scoped run left out", async () => {
    await indexFromOlderTypescriptExtractor();
    await indexFolder(project, { watch: false, include_paths: ["py"] });
    expect(await symbolNames()).toEqual(["old_alpha", "old_beta"]);
    await indexFolder(project, { watch: false });
    expect(await symbolNames()).toEqual(["alpha", "old_beta"]);
  });
});

it("parses only the edited file of a repo larger than one check batch, and keeps the order", async () => {
  const count = 75;
  for (let i = 0; i < count; i++) {
    await writeFile(join(project, `ts/f${i}.ts`), `export function fn${i}() { return ${i}; }\n`);
  }
  await indexFolder(project, { watch: false });
  const before = (await loadIndex(indexPath))!;
  const parsedAt = new Map(before.files.map((file) => [file.path, file.last_modified]));

  const later = new Date(Date.now() + 60_000);
  await utimes(join(project, "ts/f70.ts"), later, later); // touched, same content
  await writeFile(join(project, "ts/f40.ts"), "export function edited() { return 0; }\n");
  await utimes(join(project, "ts/f40.ts"), later, later);
  await indexFolder(project, { watch: false });

  const after = (await loadIndex(indexPath))!;
  const reparsed = after.files.filter((file) => file.last_modified !== parsedAt.get(file.path));
  expect(reparsed.map((file) => file.path)).toEqual(["ts/f40.ts"]);
  const reused = (files: Array<{ path: string }>) => files.map((file) => file.path).filter((path) => path !== "ts/f40.ts");
  expect(reused(after.files)).toEqual(reused(before.files));
  expect(after.symbols).toHaveLength(count);
});
