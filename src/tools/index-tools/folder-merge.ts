import { stat } from "node:fs/promises";
import { join } from "node:path";
import { isExistingIndexStale } from "./snapshots.js";
import { IGNORE_DIRS } from "../../utils/walk.js";
import { createIncludePathMatcher } from "../../utils/walk/filters.js";
import { loadGitIgnored, type GitIgnored } from "../../utils/walk/gitignore.js";
import type { CodeIndex, CodeSymbol, FileEntry } from "../../types.js";
import type { FileHashSnapshot } from "../../storage/hash-snapshot.js";
import type { IndexFolderResult } from "./types.js";

export interface FolderMergeContext {
  existing: CodeIndex | null;
  fileEntries: FileEntry[];
  symbols: CodeSymbol[];
  newSnapshotFiles: Record<string, string>;
  oldSnapshot: FileHashSnapshot | null;
  rootPath: string;
  repoName: string;
  startTime: number;
  maxFiles: number;
  hitFileLimit: boolean;
  includePaths: string[] | undefined;
  /** Whether stored symbols of this language came from an older extractor (snapshot-reuse.ts). */
  isOutdated?: (language: string) => boolean;
}

export interface FolderMergeResult {
  mergedSymbols: CodeSymbol[];
  mergedEntries: FileEntry[];
  mergedSnapshotFiles: Record<string, string>;
}


/**
 * Fraction of an existing index's paths that today's walk would refuse to visit.
 *
 * The sanity guard exists to catch a TRUNCATED walk — a WASM crash or FS error
 * that silently returns a slice of the repo. A file the walker now deliberately
 * skips is not evidence of that, but it looks identical by file count, and the
 * on-disk auto-heal cannot tell them apart either: an excluded file is still on
 * disk, so sampling finds it present and the guard rejects.
 *
 * That is not hypothetical. Adding `vendor/` to the ignore set drops
 * `tgm-collect` from 11,622 files to 1,557 (87% of its index was Composer
 * dependencies) — a legitimate, desired shrink that the guard would reject
 * forever, so the fix could never actually take effect on the repos that needed
 * it most.
 */
function countExistingNowExcluded(existing: CodeIndex, gitIgnored: GitIgnored | null): number {
  let excluded = 0;
  for (const fe of existing.files) {
    const segments = fe.path.split("/");
    // Directory segments only — the filename is not a directory, and a dotfile
    // at the leaf (.eslintrc.js) is indexed while a dot-DIRECTORY is not.
    segments.pop();
    if (segments.some((s) => IGNORE_DIRS.has(s) || s.startsWith("."))) excluded++;
    // What git ignores is excluded too since the walker honours .gitignore — on rdesigner that was
    // 80% of the old index, a shrink this guard must read as explained, not as a broken walk.
    else if (gitIgnored?.isIgnored(fe.path)) excluded++;
  }
  return excluded;
}

export async function validateAndMergeFolderWalk(
  context: FolderMergeContext,
): Promise<FolderMergeResult | IndexFolderResult> {
  const {
    existing,
    fileEntries,
    symbols,
    newSnapshotFiles,
    oldSnapshot,
    rootPath,
    repoName,
    startTime,
    maxFiles,
    hitFileLimit,
    includePaths: scopePaths,
  } = context;

  const STALE_SAMPLE_LIMIT = 256;
  const STALE_MISSING_FRACTION = 0.5;

  // Sanity check: don't overwrite a complete index with a partial one
  // (WASM crash or walk failure can produce truncated results).
  //
  // IMPORTANT: skip the guard when the walk was explicitly narrowed — either
  // max_files was hit (truncated at cap) or include_paths scoped the walk to a
  // subdirectory. In both cases the small result count is EXPECTED and rejecting
  // it would be a false positive (the "1139 vs 9512" bug class). For unrestricted
  // walks the guard stays as-is, protecting against genuine silent truncations.
  //
  // CRITICAL (T7 correctness fix): skipping the guard is necessary but NOT
  // sufficient. A scoped/capped walk only SEES a narrow slice of the repo; if we
  // persisted that slice as the WHOLE index we would wipe every out-of-scope
  // file's symbols from index+snapshot (worse than the guard's old reject,
  // which at least preserved the prior index). So for scoped/capped walks with
  // an existing index we MERGE: keep out-of-scope existing entries verbatim and
  // overlay the walk's results. See the merge block below.
  //
  // "max_files hit" detection: files.length === effective maxFiles. This is the
  // only signal walkDirectory exposes (it sets limitReached internally but does
  // not surface it on the return value). A 1-in-a-million exact-count false
  // positive (repo has exactly maxFiles parseable files) is accepted — the
  // guard skip is conservative (allows write), not destructive.
  const DROP_THRESHOLD = 0.5; // Reject if new index has <50% of old file count
  const walkExplicitlyCapped = hitFileLimit;
  const walkExplicitlyScoped =
    scopePaths !== undefined && scopePaths.length > 0;
  const matchesScope = createIncludePathMatcher(scopePaths);
  // MIN_GUARD_FILES: the unrestricted guard only arms above this existing
  // file_count (`existing.file_count > 50` below). The scoped-granularity guard
  // mirrors that shape against the in-scope subset so a tiny scope can't be
  // rejected on noise. Single source of truth so both guards stay in lockstep.
  const MIN_GUARD_FILES = 50;
  if (walkExplicitlyCapped || walkExplicitlyScoped) {
    // ROUND-2 FIX (scoped-granularity guard): the unrestricted guard is skipped
    // for scoped/capped walks because a small *overall* result is expected. But
    // that skip was total — a scoped walk that aborts mid-enumeration (WASM
    // crash, transient FS error, an over-broad exclude) silently truncates the
    // IN-SCOPE slice, and the merge below treats every unwalked in-scope file as
    // a deletion → wipes it from index+snapshot. So for a purely SCOPED (uncapped)
    // walk we re-arm a guard against the IN-SCOPE subset: if the walk enumerated
    // far fewer in-scope files than the existing index held in that same scope,
    // AND those files are still on disk, the enumeration was truncated → reject
    // before any merge/save, leaving the old index+snapshot intact.
    //
    // Capped walks are intentionally EXEMPT: a cap means unseen ≠ deleted (the
    // merge preserves all unwalked files), so there is no truncation to detect —
    // nothing in-scope is dropped. A walk that is BOTH scoped and capped also
    // takes capped semantics (preserve everything unwalked), so the same
    // exemption applies — no in-scope file can be lost.
    if (walkExplicitlyScoped && !walkExplicitlyCapped && existing) {
      const existingInScope = existing.files.filter((fe) => matchesScope(fe.path));
      // All walked files are in scope by construction (walkDirectory honored
      // includePaths), so walkedInScope is simply the walk's file count.
      const walkedInScope = fileEntries.length;
      if (
        existingInScope.length > MIN_GUARD_FILES &&
        walkedInScope < existingInScope.length * DROP_THRESHOLD
      ) {
        // Auto-heal analog (in-scope): the shrink may be a genuine mass deletion
        // within the scope, not a truncated walk. Sample the existing in-scope
        // paths on disk (mirrors isExistingIndexStale, but restricted to the
        // scope) — if most are gone, accept the merge.
        const inScopePaths = existingInScope.map((fe) => fe.path);
        const stride = Math.max(1, Math.floor(inScopePaths.length / STALE_SAMPLE_LIMIT));
        const sampled: string[] = [];
        for (let i = 0; i < inScopePaths.length && sampled.length < STALE_SAMPLE_LIMIT; i += stride) {
          const p = inScopePaths[i];
          if (p) sampled.push(p);
        }
        let missing = 0;
        await Promise.all(sampled.map(async (relPath) => {
          try {
            await stat(join(rootPath, relPath));
          } catch {
            missing++;
          }
        }));
        const mostGone = missing >= sampled.length * STALE_MISSING_FRACTION;
        if (mostGone) {
          console.error(
            `[codesift] Scoped sanity auto-heal for ${repoName}: walked ` +
            `${walkedInScope} of ${existingInScope.length} in-scope files but ` +
            `most sampled in-scope paths no longer exist on disk. Accepting ` +
            `scoped merge (legit in-scope mass deletion).`,
          );
        } else {
          console.error(
            `[codesift] SCOPED SANITY CHECK FAILED for ${repoName}: scoped walk ` +
            `under-enumerated — walked ${walkedInScope} of ${existingInScope.length} ` +
            `in-scope files, which still exist on disk. Keeping old index.`,
          );
          return {
            repo: repoName,
            root: rootPath,
            file_count: existing.file_count,
            symbol_count: existing.symbol_count,
            duration_ms: Date.now() - startTime,
            status: "rejected_partial",
            reason: `scoped walk under-enumerated: walked ${walkedInScope} of ${existingInScope.length} in-scope files (still on disk) — kept old index, nothing was re-registered`,
            hint: "If the in-scope shrink is expected (deleted files, new excludes), run invalidate_cache then index_folder to rebuild from scratch.",
          };
        }
      }
    }
    const detail = walkExplicitlyCapped
      ? `max_files=${maxFiles} hit (${fileEntries.length} files returned)`
      : `include_paths=[${scopePaths!.join(", ")}]`;
    console.error(`[codesift] sanity guard skipped: walk explicitly capped/scoped (${detail})`);
  } else if (existing && fileEntries.length < existing.file_count * DROP_THRESHOLD && existing.file_count > MIN_GUARD_FILES) {
    // The shrink can also mean the OLD index is the bogus one: an earlier
    // walker may have swept since-deleted trees (.worktrees/, vendored dirs),
    // permanently inflating the baseline so every honest reindex looks
    // truncated and gets rejected forever. Disambiguate by sampling the old
    // index's paths: if most of them no longer exist on disk, the old index
    // is stale dead weight — accept the new result instead of keeping it.
    const excludedCount = existing.files.length === 0
      ? 0
      : countExistingNowExcluded(existing, await loadGitIgnored(rootPath));
    const excludedFraction = existing.files.length === 0 ? 0 : excludedCount / existing.files.length;
    // What the walk SHOULD still find once the excluded tree is discounted.
    // Re-arming the same 50% drop test against this number is what keeps the
    // exclusion bypass from swallowing a genuine truncation: the excluded
    // fraction describes the OLD index's composition and says nothing about
    // whether the NEW walk succeeded. Without it, a vendor-heavy repo whose
    // walk aborted early — 800 files where ~5,000 were expected — would sail
    // through, because 87% of the old index is still "explained".
    const expectedRemaining = existing.files.length - excludedCount;
    const walkPlausible = fileEntries.length >= expectedRemaining * DROP_THRESHOLD;
    if (excludedFraction >= STALE_MISSING_FRACTION && walkPlausible) {
      // The shrink is explained by the walker's own rules, not by a failure.
      console.error(
        `[codesift] Sanity check auto-heal for ${repoName}: ` +
        `${Math.round(excludedFraction * 100)}% of the old index sits under directories ` +
        `the walker now excludes (e.g. vendor/, node_modules/). Accepting new index ` +
        `(${fileEntries.length} files vs ${existing.file_count}, ~${expectedRemaining} expected).`,
      );
    } else if (await isExistingIndexStale(existing, rootPath)) {
      console.error(
        `[codesift] Sanity check auto-heal for ${repoName}: old index has ` +
        `${existing.file_count} files but most sampled paths no longer exist ` +
        `on disk. Accepting new index (${fileEntries.length} files).`,
      );
    } else {
      console.error(
        `[codesift] SANITY CHECK FAILED for ${repoName}: ` +
        `new index has ${fileEntries.length} files vs ${existing.file_count} previously. ` +
        `Keeping old index. Use invalidate_cache + index_folder to force reindex.`,
      );
      return {
        repo: repoName,
        root: rootPath,
        file_count: existing.file_count,
        symbol_count: existing.symbol_count,
        duration_ms: Date.now() - startTime,
        status: "rejected_partial",
        reason: `new walk found ${fileEntries.length} files, <50% of the ${existing.file_count} previously indexed — kept old index, nothing was re-registered`,
        hint: "If the shrink is expected (deleted trees, new excludes), run invalidate_cache then index_folder to rebuild from scratch.",
      };
    }
  }

  // ── MERGE-persist for scoped/capped walks (T7 correctness fix) ────────────
  // A scoped (include_paths) or capped (max_files-hit) walk only enumerated a
  // slice of the repo. Persisting that slice verbatim would delete every
  // out-of-scope file's symbols from index+snapshot. When an existing index is
  // present we instead MERGE: preserve out-of-scope existing entries/symbols/
  // shas and overlay the walk's results.
  //
  //  - include_paths scoped (and NOT capped): "scope" = files whose relPath is
  //    matched by the same include-path matcher as the walk. Out-of-scope
  //    existing files are preserved verbatim;
  //    in-scope existing files NOT in the walk set W are dropped (genuine
  //    in-scope deletions — the walk fully enumerated the scope).
  //  - capped (max_files hit): scope is UNDEFINED — the cap means an unseen
  //    file is not necessarily deleted. Preserve ALL existing entries not in W,
  //    overlay W. (If a capped walk also passed include_paths, the cap makes the
  //    in-scope enumeration incomplete too, so we still only trust W and
  //    preserve everything else — capped semantics win.)
  //
  // First run (no existing index) with a scoped/capped walk → save what we have
  // (current behavior, documented): there is nothing to preserve.
  let mergedSymbols = symbols;
  let mergedEntries = fileEntries;
  let mergedSnapshotFiles = newSnapshotFiles;
  if ((walkExplicitlyCapped || walkExplicitlyScoped) && existing) {
    const walkedPaths = new Set(fileEntries.map((fe) => fe.path));
    // A capped walk has undefined scope (unseen ≠ deleted), so it preserves
    // everything not walked. A purely scoped (uncapped) walk additionally drops
    // in-scope-but-unwalked files, since the walk fully enumerated the scope.
    const inScope = (relPath: string): boolean =>
      !walkExplicitlyCapped && walkExplicitlyScoped && matchesScope(relPath);

    const preservedEntries: FileEntry[] = [];
    const preservedFilePaths = new Set<string>();
    for (const fe of existing.files) {
      if (walkedPaths.has(fe.path)) continue; // walk result wins for these
      if (inScope(fe.path)) continue; // in-scope + not walked = deleted-in-scope
      // The saved index carries the current extractor versions, so a file kept from an older
      // extractor is marked for the next walk that reaches it; nothing else would re-extract it.
      if (context.isOutdated?.(fe.language)) {
        const { mtime_ms: _mtime, ...rest } = fe;
        preservedEntries.push({ ...rest, stale: true });
      } else {
        preservedEntries.push(fe);
      }
      preservedFilePaths.add(fe.path);
    }
    const preservedSymbols = existing.symbols.filter((s) =>
      preservedFilePaths.has(s.file),
    );

    mergedEntries = [...preservedEntries, ...fileEntries];
    mergedSymbols = [...preservedSymbols, ...symbols];

    // Snapshot: preserve out-of-scope shas, overlay walked ones.
    mergedSnapshotFiles = {};
    if (oldSnapshot) {
      for (const relPath of preservedFilePaths) {
        const sha = oldSnapshot.files[relPath];
        if (sha !== undefined) mergedSnapshotFiles[relPath] = sha;
      }
    }
    Object.assign(mergedSnapshotFiles, newSnapshotFiles);
  }


  return { mergedSymbols, mergedEntries, mergedSnapshotFiles };
}
