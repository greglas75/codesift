// Two ways the fast paths of conversation indexing answered from old text without any error:
// a session rewritten under an unchanged mtime was skipped, and an index write by another process
// during an incremental pass was stamped as if the amended BM25 index covered it.
import { describe, it, expect, afterAll, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, writeFile, rm, stat, utimes, unlink } from "node:fs/promises";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";

// Runs once, right after this pass's first per-file write: the point where another process may commit.
// Search reads the persisted BM25 file only on the TypeScript engine; the native one always rebuilds.
const foreign = vi.hoisted(() => {
  process.env["CODESIFT_NATIVE_BM25"] = "0";
  return { write: null as null | (() => Promise<void>) };
});

vi.mock("../../src/storage/index-store.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/storage/index-store.js")>();
  return {
    ...real,
    saveIncremental: async (...args: Parameters<typeof real.saveIncremental>) => {
      await real.saveIncremental(...args);
      const write = foreign.write;
      foreign.write = null;
      if (write) await write();
    },
  };
});

import { resetConfigCache, loadConfig } from "../../src/config.js";
import { extractConversationSymbols } from "../../src/parser/symbol-extractor.js";
import { getSnapshotPath } from "../../src/storage/hash-snapshot.js";
import { getIndexPath, saveIncremental } from "../../src/storage/index-store.js";
import { clearConversationEmbeddingsCacheForTesting } from "../../src/tools/conversation-cache.js";
import { indexConversations, searchConversations } from "../../src/tools/conversation-tools.js";

let dir: string;
let dataDir: string;
let prevDataDir: string | undefined;

const session = (id: string, question: string): string => [
  JSON.stringify({ type: "user", message: { content: question }, uuid: `u-${id}`, sessionId: id, timestamp: "2026-12-01T10:00:00Z" }),
  JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "noted" }] }, uuid: `a-${id}`, sessionId: id }),
].join("\n");

const pass = () => indexConversations(dir, { embed: false });
const indexPath = () => getIndexPath(loadConfig().dataDir, dir);
/** Search as a process that has nothing cached would. */
const freshSearch = async (query: string) => {
  clearConversationEmbeddingsCacheForTesting();
  return (await searchConversations(query, dir, 20)).results.map((r) => r.file);
};
async function rewriteKeepingMtime(name: string, content: string): Promise<void> {
  const path = join(dir, name);
  const fixed = new Date("2026-12-01T10:00:00Z");
  await writeFile(path, content);
  await utimes(path, fixed, fixed);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conv-safety-"));
  dataDir = await mkdtemp(join(tmpdir(), "codesift-data-"));
  prevDataDir = process.env["CODESIFT_DATA_DIR"];
  process.env["CODESIFT_DATA_DIR"] = dataDir;
  resetConfigCache();
  for (const id of ["s1", "s2", "s3", "s4"]) {
    await rewriteKeepingMtime(`${id}.jsonl`, session(id, `original topic of ${id}`));
  }
});

afterEach(async () => {
  foreign.write = null;
  if (prevDataDir === undefined) delete process.env["CODESIFT_DATA_DIR"];
  else process.env["CODESIFT_DATA_DIR"] = prevDataDir;
  resetConfigCache();
  clearConversationEmbeddingsCacheForTesting();
  await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  await rm(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

afterAll(() => {
  delete process.env["CODESIFT_NATIVE_BM25"];
});

describe("a session rewritten under the same mtime", () => {
  it("is re-extracted when its size differs", async () => {
    await pass();
    await rewriteKeepingMtime("s2.jsonl", session("s2", "a much longer question about zanzibar"));

    const second = await pass();
    expect(second.changed_sessions).toBe(1);
    expect(await freshSearch("zanzibar")).toEqual(["s2.jsonl"]);
    expect((await pass()).unchanged).toBe(true); // the new size is recorded, not re-reported forever
  });

  it("does not rescan an index that has no recorded sizes, and records them for next time", async () => {
    // Every index written before sizes were recorded: treating "unknown" as "changed" would rebuild
    // all of them on the first run of the upgrade.
    await pass();
    await unlink(getSnapshotPath(indexPath()));
    expect((await pass()).unchanged).toBe(true);

    await rewriteKeepingMtime("s2.jsonl", session("s2", "a much longer question about zanzibar"));
    expect((await pass()).changed_sessions).toBe(1);
  });

  it("ignores a size recorded for another mtime", async () => {
    // Sizes are written after the index, so a crash in between leaves the previous ones behind.
    await pass();
    const files = Object.fromEntries(["s1", "s2", "s3", "s4"].map((id) => [`${id}.jsonl`, "1000:1"]));
    await writeFile(getSnapshotPath(indexPath()), JSON.stringify({
      version: 1, repo: `conversations/${basename(dir)}`, created_at: 1, files,
    }));
    expect((await pass()).unchanged).toBe(true);
  });
});

describe("another process writes the index during an incremental pass", () => {
  it("does not leave a BM25 file that hides the other process's session", async () => {
    // Same symbol and file counts, so only the timestamp in the BM25 header could reject the file, and
    // it was read back AFTER the foreign write.
    await pass();
    await writeFile(join(dir, "s2.jsonl"), session("s2", "changed by this pass"));
    foreign.write = async () => {
      const path = join(dir, "s3.jsonl");
      const content = session("s3", "a question about zanzibar");
      await writeFile(path, content);
      const { mtimeMs } = await stat(path);
      const symbols = extractConversationSymbols(content, "s3.jsonl", `conversations/${basename(dir)}`);
      await saveIncremental(indexPath(), "s3.jsonl", symbols, {
        path: "s3.jsonl", language: "conversation", symbol_count: symbols.length, last_modified: mtimeMs, mtime_ms: mtimeMs,
      });
    };
    await pass();
    expect(foreign.write).toBeNull(); // the race really happened

    expect(await freshSearch("zanzibar")).toEqual(["s3.jsonl"]);
    expect(await freshSearch("changed by this pass")).toContain("s2.jsonl");
  });
});
