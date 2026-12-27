import { resolveConversationRepoName } from "../storage/registry.js";
import { loadIndex, getIndexPath } from "../storage/index-store.js";
import { buildBM25IndexYielding, nativeBM25Enabled, type BM25Index } from "../search/bm25.js";
import { loadBM25Index, saveBM25Index } from "../search/bm25-store.js";
import { loadConfig } from "../config.js";
import {
  getConversationBM25Index, hasConversationBM25Index, setConversationBM25Index,
} from "./conversation-cache.js";
import type { CodeIndex, CodeSymbol } from "../types.js";

/**
 * Load BM25 index + symbol map for a conversation repo (from cache or disk).
 */
export async function loadConversationIndex(rootPath: string): Promise<{
  bm25: BM25Index;
  repoName: string;
  indexPath: string;
  symbols: Map<string, CodeSymbol>;
} | null> {
  const config = loadConfig();
  const { name: repoName } = await resolveConversationRepoName(config.registryPath, rootPath);
  const indexPath = getIndexPath(config.dataDir, rootPath);

  // Ask the index when it last changed BEFORE trusting a cached build. Without this the first search
  // in a process froze the answer for that process's life — 27 hours in the daemon, during which no
  // conversation recorded since the first call could be found.
  //
  // Only asked when there IS something cached to invalidate. `loadIndexSummary` reads the file table
  // and measures 3.1 ms on a cold connection against 0.6 ms for `loadIndex` itself on an empty
  // conversation repo — so asking unconditionally added ~3.9 s across 1,258 repos to exactly the pass
  // where every one of them misses.
  let indexUpdatedAt = 0;
  if (hasConversationBM25Index(repoName)) {
    try {
      const { loadIndexSummary } = await import("../storage/index-store.js");
      indexUpdatedAt = (await loadIndexSummary(indexPath))?.updated_at ?? 0;
    } catch {
      // Unknown freshness keeps whatever is cached — the conservative direction.
    }
  }

  let bm25 = getConversationBM25Index(repoName, indexUpdatedAt);
  let codeIndex: CodeIndex | null = null;

  if (!bm25) {
    try {
      codeIndex = await loadIndex(indexPath);
      if (codeIndex && codeIndex.symbols.length > 0) {
        // Prefer the persisted index. `loadBM25Index` validates its own header against this exact
        // code index and returns null on any disagreement, so a stale file costs one line of parsing
        // rather than a wrong answer. Measured on the three largest conversation directories here:
        // 4.3x, 20.3x and 12.1x faster than rebuilding.
        bm25 = nativeBM25Enabled() ? null : await loadBM25Index(indexPath, codeIndex);
        if (!bm25) {
          bm25 = await buildBM25IndexYielding(codeIndex.symbols);
          // Written here as well as at index time, because every conversation repo on this machine
          // was already indexed by a build that did not persist one — without this they would only
          // ever get a file on their next re-index.
          //
          // This comment used to claim "a duplicate concurrent write is safe: the writer is
          // temp-then-rename". That was wrong, and the behaviour audit of this release said so:
          // temp-then-rename makes ONE writer atomic, while two writers sharing a temp NAME collide
          // on one inode. The writer's temp name now carries a per-call nonce, which is what actually
          // makes a duplicate concurrent write safe — the rename is last-wins between two COMPLETE
          // files rather than between two halves of an interleaved one.
          try {
            await saveBM25Index(indexPath, bm25, codeIndex);
          } catch {
            // A cache that cannot be written is still a correct search.
          }
        }
        setConversationBM25Index(repoName, bm25, codeIndex.updated_at ?? codeIndex.created_at ?? Date.now());
      }
    } catch {
      return null;
    }
  }

  if (!bm25) return null;

  // Build symbol map from BM25 index or loaded index
  const symbols = bm25.symbols;

  return { bm25, repoName, indexPath, symbols };
}
