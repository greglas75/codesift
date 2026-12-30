/**
 * Give a seeded worktree its donor's text index (BM25) instead of building one from every symbol.
 *
 * The seed copied the database only, so the first search in the new worktree built the text index:
 * measured 2026-12-30 on rdesigner, 69 s on the Mac and 174 s on the sessions host, past the 60 s
 * budget of `search_text`. A full index never had that cost, because the index child saves the one it
 * built. Loading the donor's saved index takes about 2.5 s, and only the files that differ are applied.
 *
 * Which files differ is read from two places, and both are needed:
 *  - against the copy as it was BEFORE the catch-up, whose rows carry the donor's mtimes: whatever the
 *    donor's text index held in another version, or holds and this tree does not;
 *  - the rows the overlay holds itself AFTER the catch-up: the re-read files, and an overlay donor's own
 *    files, whose symbol ids were renamed to this worktree.
 */
import { getNativeCore } from "../../native/index.js";
import { loadPersistedNativeBM25, saveNativeBM25, type IndexShape } from "../../search/bm25-native-store.js";
import { loadIndexSummary } from "../../storage/index-store.js";
import { sqlitePathFor } from "../../storage/index-migration.js";

export async function seedTextIndex(opts: {
  repo: string;
  indexPath: string;
  /** SeedResult.bm25_donor. */
  donorIndexPath: string | undefined;
  /** The copy's files before the catch-up. */
  seeded: IndexShape | null;
  /** In an index child: build the index when the donor has none to give, as a full index would. */
  buildIfMissing: boolean;
}): Promise<"reused" | "built" | "none"> {
  const core = getNativeCore("bm25");
  if (!core) return "none";
  const failed = (step: string, err: unknown) =>
    console.error(`[codesift] ${opts.repo}: text index not ${step} (${err instanceof Error ? err.message : String(err)})`);
  if (opts.donorIndexPath && opts.seeded) {
    try {
      if (await reuseDonorIndex(core, opts.donorIndexPath, opts.seeded, opts)) return "reused";
    } catch (err) {
      failed("reused", err);
    }
  }
  if (!opts.buildIfMissing) return "none";
  try {
    // registry.ts imports the indexer; loaded at call time, never at module evaluation.
    const { openStoreBackedBM25 } = await import("./registry.js");
    const built = await openStoreBackedBM25(core, opts.repo, opts.indexPath, { awaitSave: true });
    built?.native.release();
    return built ? "built" : "none";
  } catch (err) {
    // The first search builds it instead: slower, never wrong.
    failed("built", err);
    return "none";
  }
}

async function reuseDonorIndex(
  core: NonNullable<ReturnType<typeof getNativeCore>>,
  donorIndexPath: string,
  seeded: IndexShape,
  target: { repo: string; indexPath: string },
): Promise<boolean> {
  const { overlayOwnFiles } = await import("./worktree-overlay.js");
  const { findRepoSymbolsInFiles } = await import("./narrow-reads.js");
  // Read before the symbols: a file edited in between is then newer than the header says, and the next
  // load applies it again.
  const current = await loadIndexSummary(target.indexPath);
  if (!current) return false;
  const native = await loadPersistedNativeBM25(
    core,
    donorIndexPath,
    seeded,
    (files) => findRepoSymbolsInFiles(target.repo, files, { withSource: true, skipFreshness: true }),
    await overlayOwnFiles(sqlitePathFor(target.indexPath)),
  );
  if (!native) return false;
  try {
    await saveNativeBM25({ native }, target.indexPath, current);
  } finally {
    native.release();
  }
  return true;
}
