// Chunk vectors share `embeddingCaches` under the derived key `<repo>:chunks`, but all five
// invalidation sites deleted only `<repo>`. In a long-lived process — the launchd daemon, or a
// stdio session that outlives a re-index — chunk-level semantic search then answered from
// PRE-REINDEX vectors for the rest of that process's life: `loadChunks` re-read the rewritten text
// from disk every query while the vectors stayed frozen, and a chunk id is
// `<repo>:<file>:<startLine>`, so an edited chunk kept its id and was scored by its stale vector.
//
// Symbol search stayed correct throughout, which is what made it invisible: the symptom is one of
// two retrieval paths quietly disagreeing with the file on disk.
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});
import {
  embeddingCaches,
  chunkCacheKey,
  invalidateEmbeddingCaches,
} from "../../src/tools/index-tools/state.js";

const REPO = "local/demo";
const vec = (n: number) => new Map([["id", new Float32Array([n])]]);

beforeEach(() => embeddingCaches.clear());

describe("invalidateEmbeddingCaches", () => {
  it("drops the chunk map as well as the symbol map", () => {
    embeddingCaches.set(REPO, vec(1));
    embeddingCaches.set(chunkCacheKey(REPO), vec(2));

    invalidateEmbeddingCaches(REPO);

    expect(embeddingCaches.has(REPO)).toBe(false);
    expect(embeddingCaches.has(chunkCacheKey(REPO))).toBe(false);
  });

  it("is exactly what a bare delete was not — the regression, stated", () => {
    embeddingCaches.set(REPO, vec(1));
    embeddingCaches.set(chunkCacheKey(REPO), vec(2));

    embeddingCaches.delete(REPO);                       // what every call site used to do

    expect(embeddingCaches.has(chunkCacheKey(REPO))).toBe(true);   // …and this is why it broke
  });

  it("leaves other repos alone, including ones whose name is a prefix", () => {
    embeddingCaches.set(REPO, vec(1));
    embeddingCaches.set(chunkCacheKey(REPO), vec(2));
    embeddingCaches.set(`${REPO}-other`, vec(3));
    embeddingCaches.set(chunkCacheKey(`${REPO}-other`), vec(4));

    invalidateEmbeddingCaches(REPO);

    expect(embeddingCaches.has(`${REPO}-other`)).toBe(true);
    expect(embeddingCaches.has(chunkCacheKey(`${REPO}-other`))).toBe(true);
    expect(embeddingCaches.size).toBe(2);
  });

  it("is a no-op on a repo that was never cached", () => {
    expect(() => invalidateEmbeddingCaches("local/never-seen")).not.toThrow();
    expect(embeddingCaches.size).toBe(0);
  });
});

describe("every invalidation site goes through the helper", () => {
  // The bug was five call sites each independently forgetting the same thing, so the guard is a
  // source-level invariant rather than five behavioural tests that the sixth call site would skip.
  it("no source file deletes an embedding cache entry by bare repo name", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const { join, dirname } = await import("node:path");
    const { fileURLToPath } = await import("node:url");

    const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src");
    const listTypeScriptFiles = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return listTypeScriptFiles(path);
        return entry.isFile() && entry.name.endsWith(".ts") ? [path] : [];
      });
    const files = listTypeScriptFiles(srcDir);

    const offenders: string[] = [];
    for (const file of files) {
      // state.ts owns the helper and is the one place allowed to touch the map directly.
      if (file.endsWith("state.ts")) continue;
      const lines = readFileSync(file, "utf-8").split("\n");

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        // Comments discuss this call deliberately — the helper's own docstring quotes the bug.
        // Matching prose would make the invariant fire on its own explanation.
        const code = line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, "");
        const m = /embeddingCaches\.delete\(([^)]*)\)/.exec(code);
        if (!m) continue;
        const arg = m[1]!.trim();

        if (/chunkCacheKey/.test(arg)) continue;               // explicitly the chunk half
        // LRU touch: delete-then-set of the SAME key is a reordering, not an invalidation.
        const next = (lines[i + 1] ?? "").trim();
        if (next.startsWith(`embeddingCaches.set(${arg},`)) continue;
        // Eviction walks keys it already holds, which may themselves be chunk keys.
        if (arg === "k") continue;

        offenders.push(`${file.replace(srcDir, "src")}:${i + 1} -> delete(${arg})`);
      }
    }

    expect(offenders).toEqual([]);
  });
});

// Published chunks, rather than just their vectors, should survive a resumed embedding pass.
it("reuses unchanged chunk inputs and rebuilds changed, new and invalid files while dropping deleted files", async () => {
  const fs = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { readAndChunkFiles } = await import("../../src/tools/index-tools/parse.js");
  const { saveChunkIndex, loadChunkManifest } = await import("../../src/storage/chunk-store.js");
  const root = await fs.mkdtemp(join(tmpdir(), "chunk-input-cache-"));
  const chunkPath = join(root, "test.chunks.ndjson");
  const embeddingPath = join(root, "test.chunk-embeddings.ndjson");
  const entries = async (paths: string[]) => Promise.all(paths.map(async (path) => ({
    path, language: "typescript", symbol_count: 0, last_modified: 0,
    mtime_ms: Math.round((await fs.stat(join(root, path))).mtimeMs),
  })));
  try {
    await fs.writeFile(join(root, "same.ts"), "const same = 1;\n");
    await fs.writeFile(join(root, "changed.ts"), "const old = 1;\n");
    await fs.writeFile(join(root, "deleted.ts"), "const gone = 1;\n");
    await fs.writeFile(join(root, "invalid.ts"), "const invalid = 1;\n");
    const inputs = new Map<string, { key: string; digest: string }>();
    const initial = await readAndChunkFiles(await entries(["same.ts", "changed.ts", "deleted.ts", "invalid.ts"]), root, REPO, undefined, { path: chunkPath, inputs });
    await saveChunkIndex(chunkPath, initial, embeddingPath, new Map(), undefined, inputs);
    const manifest = await loadChunkManifest(chunkPath);
    const generation = join(root, manifest!.chunks);
    const lines = (await fs.readFile(generation, "utf8")).trimEnd().split("\n");
    await fs.writeFile(generation, lines.filter((line) => !line.includes("invalid.ts")).join("\n") + "\n");
    await fs.writeFile(join(root, "changed.ts"), "const changed = 2;\n");
    await fs.writeFile(join(root, "added.ts"), "const added = 3;\n");
    await fs.unlink(join(root, "deleted.ts"));
    const current = await entries(["same.ts", "changed.ts", "added.ts", "invalid.ts"]);
    const reads = vi.mocked(fs.readFile);
    reads.mockClear();
    try {
      const started = performance.now();
      const resumed = await readAndChunkFiles(current, root, REPO, undefined, { path: chunkPath, inputs: new Map() });
      const sourceReads = reads.mock.calls.filter(([file]) => String(file).endsWith(".ts"));
      console.info(`chunk resume: ${sourceReads.length} source reads, ${(performance.now() - started).toFixed(1)} ms`);
      expect(sourceReads.map(([file]) => String(file)).sort()).toEqual(["added.ts", "changed.ts", "invalid.ts"].map((file) => join(root, file)).sort());
      expect(resumed).toEqual(await readAndChunkFiles(current, root, REPO));
      // A missing generation must be rebuilt, and a file deleted after indexing must stay gone.
      await fs.unlink(generation);
      await fs.unlink(join(root, "same.ts"));
      const rebuilt = await readAndChunkFiles(current, root, REPO, undefined, { path: chunkPath, inputs: new Map() });
      expect(rebuilt).toEqual(resumed.filter((chunk) => chunk.file !== "same.ts"));
      // A real I/O failure must instead abort the generation before publication.
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
      reads.mockImplementationOnce(actual.readFile).mockRejectedValueOnce(Object.assign(new Error("I/O error"), { code: "EIO" }));
      await expect(readAndChunkFiles(current, root, REPO, undefined, { path: chunkPath, inputs: new Map() })).rejects.toThrow("I/O error");
      const emptyRoot = join(root, "empty");
      await fs.mkdir(emptyRoot);
      await expect(readAndChunkFiles(current, emptyRoot, REPO, undefined, { path: chunkPath, inputs: new Map() })).rejects.toThrow("All indexed chunk source files vanished");
      await expect(readAndChunkFiles(current, join(root, "added.ts"), REPO, undefined, { path: chunkPath, inputs: new Map() })).rejects.toThrow("not a directory");
    } finally {
      reads.mockClear();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
