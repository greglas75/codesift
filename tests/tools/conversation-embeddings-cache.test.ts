import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { saveEmbeddings } from "../../src/storage/embedding-store.js";
import { mkdtemp, writeFile, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  loadConversationEmbeddingsCached,
  clearConversationEmbeddingsCacheForTesting,
} from "../../src/tools/conversation-tools.js";

describe("conversation embeddings cache (mtime-validated)", () => {
  let dir: string;

  beforeEach(async () => {
    clearConversationEmbeddingsCacheForTesting();
    dir = await mkdtemp(join(tmpdir(), "conv-emb-cache-"));
  });

  afterAll(async () => {
    clearConversationEmbeddingsCacheForTesting();
  });

  it("returns the same Map instance on a repeat call (cache hit)", async () => {
    const path = join(dir, "x.embeddings.ndjson");
    await writeFile(path, '{"id":"a","vec":[0.1,0.2]}\n');

    const first = await loadConversationEmbeddingsCached(path);
    const second = await loadConversationEmbeddingsCached(path);
    expect(first.size).toBe(1);
    expect(second).toBe(first); // identity = no disk re-read

    await rm(dir, { recursive: true, force: true });
  });

  it("reloads when the file mtime changes", async () => {
    const path = join(dir, "y.embeddings.ndjson");
    await writeFile(path, '{"id":"a","vec":[0.1,0.2]}\n');
    const first = await loadConversationEmbeddingsCached(path);
    expect(first.size).toBe(1);

    await writeFile(path, '{"id":"a","vec":[0.1,0.2]}\n{"id":"b","vec":[0.3,0.4]}\n');
    // Force a distinct mtime even on coarse-grained filesystems
    const future = new Date(Date.now() + 5_000);
    await utimes(path, future, future);

    const second = await loadConversationEmbeddingsCached(path);
    expect(second.size).toBe(2);
    expect(second).not.toBe(first);

    await rm(dir, { recursive: true, force: true });
  });

  it("reloads replaced .vec embeddings instead of keeping the old model when .ndjson is absent", async () => {
    const path = join(dir, "model.embeddings.ndjson");
    vi.stubEnv("CODESIFT_VECTOR_FORMAT", "vec");
    try {
      await saveEmbeddings(path, new Map([["a", new Float32Array([1, 0])]]));
      expect((await loadConversationEmbeddingsCached(path)).get("a")).toEqual(new Float32Array([1, 0]));

      await saveEmbeddings(path, new Map([["a", new Float32Array([0, 1])]]));
      const future = new Date(Date.now() + 5_000);
      await utimes(join(dir, "model.embeddings.vec"), future, future);
      expect((await loadConversationEmbeddingsCached(path)).get("a")).toEqual(new Float32Array([0, 1]));
    } finally {
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("caches the empty result for a missing file", async () => {
    const path = join(dir, "missing.embeddings.ndjson");
    const first = await loadConversationEmbeddingsCached(path);
    const second = await loadConversationEmbeddingsCached(path);
    expect(first.size).toBe(0);
    expect(second).toBe(first);

    await rm(dir, { recursive: true, force: true });
  });

  it("drops the least recently used map once more than 64 are resident", async () => {
    // Without the cap the cache grows with every project the machine has ever had.
    const load = (i: number) => loadConversationEmbeddingsCached(join(dir, `${i}.embeddings.ndjson`));
    const first = await load(0);
    const second = await load(1);
    for (let i = 2; i < 64; i++) await load(i);
    expect(await load(0)).toBe(first); // 64 fit; this read makes 1 the coldest

    await load(64);
    expect(await load(0)).toBe(first);
    expect(await load(1)).not.toBe(second);

    await rm(dir, { recursive: true, force: true });
  });
});
