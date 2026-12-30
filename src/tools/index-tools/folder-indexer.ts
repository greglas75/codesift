import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { EXTRACTOR_VERSIONS } from "../index-shared.js";
import { getLanguageForExtension } from "../../parser/parser-manager.js";
import { saveIndex, loadIndex, loadIndexSummary, getIndexPath, applyIndexDelta } from "../../storage/index-store.js";
import { sqlitePathFor } from "../../storage/index-migration.js";
import { deltaFits, planOverlayDelta, storedEntryKey } from "./overlay-delta.js";
import { clearTsconfigCache } from "../../utils/tsconfig-paths.js";
import {
  registerRepo,
  listRepos as listRegistryRepos,
  removeRepo,
  getRepo,
  getRepoName,
  updateRepoMeta,
} from "../../storage/registry.js";
import { buildBM25IndexYielding, isNativeBM25 } from "../../search/bm25.js";
import { storeBackedBM25 } from "./store-backed-bm25.js";
import { loadConfig } from "../../config.js";
import { walkDirectory } from "../../utils/walk.js";
import { canonicalPath, findWorkingTree } from "../../utils/worktree.js";
import { HASH_SNAPSHOT_VERSION, type FileHashSnapshot } from "../../storage/hash-snapshot.js";
import type { CodeIndex, RepoMeta } from "../../types.js";
import { activeWatchers, BM25_PERSIST_MIN_BUILD_MS, codeIndexes, lastFullIndexAt, rememberBM25Index } from "./state.js";
import { parseFiles, propagateDirtySignatures, embedSymbols, embedChunks } from "./parse.js";
import { loadIndexSnapshot, saveIndexSnapshot } from "./snapshots.js";
import { outdatedExtraction, resolveSnapshotReuse } from "./snapshot-reuse.js";
import { setupWatcher, retireWatcherOfOtherRoot } from "./watcher.js";
import { validateAndMergeFolderWalk } from "./folder-merge.js";
import { indexFolderInChild } from "./child-runs.js";
import { enableReportedFrameworks, scheduleEmbedding } from "./index-followups.js";
import type { IndexFolderOptions, IndexFolderResult } from "./types.js";
import { notifyIndexProgress, shouldIndexOutOfProcess } from "./out-of-process.js";

export type { IndexFolderResult } from "./types.js";
export { awaitPendingEmbeddings } from "./index-followups.js";

const INDEX_FOLDER_REDUNDANT_WINDOW_MS = 60_000;
/**
 * Backstop against a pathological walk — NOT a budget, and not a number any
 * real repository should approach.
 *
 * It was 50,000 with no stated rationale, and two repos sat exactly on it:
 * tgm-mobi and Mobi3, both ~89% Composer `vendor/`. Dependency code was
 * consuming the cap and pushing first-party source OUT of the index, so those
 * repos were silently incomplete rather than merely slow. With `vendor/`
 * excluded the largest genuine repo here is tgm-survey-platform at 14,439
 * files, so 200,000 puts the ceiling an order of magnitude above anything real
 * while still stopping a runaway walk.
 *
 * It stays finite because the index is ONE JSON blob per repo and the write
 * path re-serialises all of it: tgm-survey-platform's 14k files already cost
 * 269 MB and ~1.8s per parse. An unbounded cap would trade silent truncation
 * for an index too expensive to write, which is not a better failure.
 */
const DEFAULT_MAX_FILES = 200_000;

function getDefaultMaxFiles(): number {
  const envVal = process.env.CODESIFT_MAX_FILES;
  if (envVal) {
    const parsed = Number.parseInt(envVal, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_MAX_FILES;
}

/** Test-only — clear short-circuit state. */
export function resetIndexFolderRedundancyForTesting(): void {
  lastFullIndexAt.clear();
}


/**
 * A subdirectory of a LINKED WORKTREE is indexed as the worktree itself.
 *
 * Passing `<worktree>/apps` used to produce a separate repo named after the basename —
 * `local/apps`, `local/src`, `local/lib` — which collides across every repo on the machine and
 * accumulates registry entries that outlive the tree. It also missed the seed entirely: the parent
 * lookup keys off the worktree root, so a subdirectory fell through to a full parse (measured on
 * this repo: 12.0s for `<wt>/src` against 2.9s for the seeded worktree root).
 *
 * Redirecting is strictly better than refusing: the caller wanted their tree indexed, and the
 * worktree root is a superset of the subdirectory, so nothing they asked for is lost. The result
 * carries `redirected_from` so this is never silent.
 *
 * ONLY for linked worktrees. A subdirectory of an ordinary checkout is left alone — someone
 * indexing `~/DEV/monorepo/packages/foo` may well mean exactly that, and widening it to the whole
 * monorepo would be a surprise, not a fix.
 */
function worktreeRootFor(requested: string): string {
  try {
    const tree = findWorkingTree(requested);
    if (!tree?.linked) return requested;
    if (canonicalPath(tree.root) === canonicalPath(requested)) return requested;
    return tree.root;
  } catch {
    return requested;   // never let path probing break indexing
  }
}

export async function indexFolder(
  folderPath: string,
  options?: IndexFolderOptions,
): Promise<IndexFolderResult> {
  if (!folderPath || typeof folderPath !== "string") {
    throw new Error("folderPath is required and must be a non-empty string");
  }

  const requestedPath = resolve(folderPath);
  const rootPath = worktreeRootFor(requestedPath);
  const redirected = rootPath !== requestedPath;
  const repoName = getRepoName(rootPath);

  // Short-circuit: if a watcher is already keeping the index for this root
  // live and we re-indexed recently, return a skipped status instead of
  // walking the filesystem again.
  if (!options?.force && !options?.include_paths?.length) {
    const lastTs = lastFullIndexAt.get(rootPath);
    const watcher = activeWatchers.get(repoName);
    if (watcher && lastTs && Date.now() - lastTs < INDEX_FOLDER_REDUNDANT_WINDOW_MS) {
      return {
        repo: repoName,
        root: rootPath,
        file_count: 0,
        symbol_count: 0,
        duration_ms: 0,
        status: "skipped",
        reason: "watcher active, recent index",
        last_indexed: new Date(lastTs).toISOString(),
        hint: "pass force=true to override",
      };
    }
  }

  // In the daemon, everything below — seed copy, walk, parse, whole-index write, BM25 build, and the
  // embedding pass after it — runs in a child process instead of on the thread serving every
  // client. See out-of-process.ts for the measurements. The short-circuit above stays here: it reads
  // this process's watcher state, which a child cannot see.
  if (!options?.report && shouldIndexOutOfProcess()) {
    return indexFolderInChild(folderPath, rootPath, repoName, options);
  }

  // Clear tsconfig path resolver cache so config edits between runs take effect.
  // The two-level cache (configCache + dirToConfigCache) is module-level and
  // would otherwise serve stale alias mappings if a user edited tsconfig.json
  // between successive index_folder calls within the same MCP server process.
  clearTsconfigCache();

  const config = loadConfig();
  const startTime = Date.now();
  const progress = (message: string) => notifyIndexProgress(options?.onProgress, message);

  const indexPath = getIndexPath(config.dataDir, rootPath);

  // A linked worktree being indexed for the FIRST time can be copied from its parent instead of
  // parsed. Measured: parent 14,891 files, worktree 14,405, eleven different — 0.08%. The copy is
  // milliseconds; the parse is minutes.
  //
  // First time only. An existing index carries incremental updates the parent never saw, and
  // overwriting it with the parent's content would silently discard them — worse than being slow.
  // `include_paths` also opts out: a scoped index is deliberately partial, and a seed would quietly
  // make it whole-repo.
  if (!options?.include_paths) {
    const alreadyIndexed = await getRepo(config.registryPath, repoName);
    // An overlay whose shared base is gone cannot be opened at all (worktree-overlay.ts). It holds
    // only this tree's changed files, so it is discarded and seeded again rather than walked into.
    const { discardOverlayWithoutBase } = await import("./worktree-overlay.js");
    const discarded = await discardOverlayWithoutBase(indexPath);
    if (discarded) console.error(`[codesift] ${repoName}: overlay index lost its base — seeding it again`);
    if (!alreadyIndexed || discarded) {
      const { seedWorktreeIndexFromParent } = await import("./worktree-seed.js");
      progress("Checking for a reusable worktree seed");
      const seed = await seedWorktreeIndexFromParent(rootPath, repoName, indexPath);
      if (seed.seeded) {
        const distance = seed.donor_distance !== undefined ? `, ${seed.donor_distance} commit(s) back` : "";
        const vectors = seed.embeddings === undefined
          ? ""
          : "vectors" in seed.embeddings
            ? `, ${seed.embeddings.vectors} vectors cloned`
            : `, no vectors (${seed.embeddings.skipped})`;
        console.error(
          `[codesift] Seeded ${repoName} from ${seed.parent_repo}${distance} in ${seed.elapsed_ms} ms ` +
          `(${seed.files} files, ${seed.symbols} symbols${vectors}${seed.pruned ? `, ${seed.pruned} files not in this tree dropped` : ""}) — bringing it to this tree's HEAD…`,
        );
        const { catchUpSeededWorktree } = await import("./worktree-seed.js");
        progress("Catching up seeded worktree");
        const seededFiles = await loadIndexSummary(indexPath);
        const caught = await catchUpSeededWorktree(
          rootPath,
          repoName,
          seed.seeded_at_commit ?? null,
          seed.files,
          seed.donor_root,
          seed.revisit,
          seed.worktree_mtimes,
        );
        if (caught.caught_up) {
          progress("Preparing the text index");
          const { seedTextIndex } = await import("./worktree-seed-bm25.js");
          const textStarted = Date.now();
          const textIndex = await seedTextIndex({
            repo: repoName, indexPath, donorIndexPath: seed.bm25_donor, seeded: seededFiles, buildIfMissing: options?.report !== undefined,
          });
          const summary = await loadIndexSummary(indexPath);
          console.error(
            `[codesift] ${repoName}: caught up ${caught.updated} changed + ${caught.removed} removed ` +
            `file(s), text index ${textIndex} in ${Date.now() - textStarted} ms — ` +
            `${Date.now() - startTime} ms total instead of a full parse`,
          );
          return {
            repo: repoName,
            root: rootPath,
            file_count: summary?.file_count ?? seed.files ?? 0,
            symbol_count: summary?.symbol_count ?? seed.symbols ?? 0,
            duration_ms: Date.now() - startTime,
            reason: `seeded from ${seed.parent_repo}`,
            ...(seed.parent_repo !== undefined ? { seeded_from: seed.parent_repo } : {}),
            ...(seed.embeddings && "vectors" in seed.embeddings
              ? { seeded_vectors: seed.embeddings.vectors }
              : {}),
            ...(redirected ? { redirected_from: requestedPath } : {}),
            files_reparsed: caught.updated ?? 0,
            // Same reasoning as the walk path: a file that failed to index is absent, and absence
            // reads as "nothing to see here". Reported so a missing symbol has a cause.
            ...(caught.failed && caught.failed.length > 0
              ? { reparse_failures: caught.failed.length, reparse_failed_sample: caught.failed.slice(0, 10) }
              : {}),
          };
        }
        // The seed is on disk but cannot be trusted to be a near-match (unreachable commit, or too
        // many differences to be worth patching). Fall through to the full walk, which OVERWRITES
        // it — slow and correct beats fast and wrong.
        console.error(`[codesift] ${repoName}: seed not usable (${caught.reason}) — full index`);
      }
      // Not seedable — say why once, then fall through to the full walk below. This is the line
      // that tells a user why their worktree took minutes instead of milliseconds.
      if (seed.reason && seed.reason !== "not a linked worktree") {
        console.error(`[codesift] ${repoName}: full index (${seed.reason})`);
      }
    }
  }

  // Read .codesiftignore for user-defined exclude patterns
  let excludePatterns: string[] | undefined;
  try {
    const ignoreContent = await readFile(join(rootPath, ".codesiftignore"), "utf-8");
    excludePatterns = ignoreContent
      .split("\n")
      .map((line) => line.replace(/#.*$/, "").trim())
      .filter((line) => line.length > 0);
    if (excludePatterns.length === 0) excludePatterns = undefined;
  } catch {
    // .codesiftignore not found — proceed without patterns
  }

  // Walk directory and collect parseable files. maxFiles caps unbounded walks
  // (huge monorepos, vendored data sets) before they OOM the process — see
  // DEFAULT_MAX_FILES rationale above.
  const maxFiles = options?.max_files ?? getDefaultMaxFiles();
  progress("Walking source files");
  const files = await walkDirectory(rootPath, {
    includePaths: options?.include_paths,
    excludePatterns,
    maxFiles,
    fileFilter: (ext, name) => !!getLanguageForExtension(ext) || (name?.startsWith(".env") ?? false),
  });
  const hitFileLimit = files.length >= maxFiles;
  if (hitFileLimit) {
    // stderr only is how this stayed invisible: the caller got an ordinary
    // success result and no way to know the index was partial. It is reported
    // on the result too now — see `file_limit_hit`.
    console.error(
      `[codesift] index_folder: ${rootPath} hit max_files=${maxFiles}; ` +
      `partial index. Pass include_paths to scope the walk or raise max_files.`,
    );
  }

  // mtime-based incremental: skip files unchanged since last index
  progress(`Checking ${files.length} files for changes`);
  const existing = await loadIndex(indexPath);
  // An overlay (worktree-overlay.ts) is written back as the files this walk changed, not as a whole
  // index — which would mask every base path and make it a full copy again (overlay-delta.ts).
  // A SQLite that cannot write through the overlay (overlayWritesSupported) gets the whole write,
  // which makes the index plain.
  const { overlayIdPrefixOf } = await import("./worktree-overlay.js");
  const { overlayWritesSupported } = await import("../../storage/sqlite/overlay.js");
  const { loadSqliteCtor } = await import("../../storage/sqlite/runtime.js");
  const SqliteCtor = existing ? await loadSqliteCtor() : null;
  const overlayBasePrefix = existing && SqliteCtor && overlayWritesSupported(SqliteCtor)
    ? await overlayIdPrefixOf(sqlitePathFor(indexPath))
    : null;

  // Load and validate the persistent hash snapshot paired with the existing index.
  const oldSnapshot = existing
    ? await loadIndexSnapshot(indexPath, repoName, existing.updated_at)
    : null;

  // Taken before the reuse check: reused entries are the stored objects, and dirty propagation below
  // marks them stale in place — comparing against them afterwards would find nothing changed.
  const storedEntries = existing && overlayBasePrefix !== null
    ? new Map(existing.files.map((f) => [f.path, storedEntryKey(f)]))
    : null;

  const {
    filesToParse,
    keptSymbols,
    keptEntries,
    // sha1 of every file in the NEW index: the reused ones here, the parsed ones added below.
    snapshotFiles: newSnapshotFiles,
    symbolsByFile,
  } = await resolveSnapshotReuse({ files, rootPath, existing, oldSnapshot });

  // Parse only changed/new files
  progress(`Parsing ${filesToParse.length} changed files`);
  const { symbols: parsedSymbols, fileEntries: parsedEntries, shas: parsedShas, failed: parseFailed } = await parseFiles(filesToParse, rootPath, repoName);
  const symbols = [...keptSymbols, ...parsedSymbols];
  const fileEntries = [...keptEntries, ...parsedEntries];

  // Record sha1s for the files that were actually parsed (changed/new).
  // CRITICAL-1 (TOCTOU): these hashes come straight from parseOneFile — they
  // are the sha1 of the EXACT source string that produced the symbols, so the
  // snapshot can never pair old symbols with a newer file's sha. Only entries
  // that survived parseFiles (parseOneFile returned non-null) have a sha here,
  // keeping the snapshot in lockstep with fileEntries. The previous post-parse
  // double-read loop is gone — one fewer full read per parsed file.
  for (const entry of parsedEntries) {
    const sha = parsedShas[entry.path];
    if (sha !== undefined) newSnapshotFiles[entry.path] = sha;
  }

  // Dirty propagation: detect signature changes and mark caller files stale
  if (existing && filesToParse.length > 0 && filesToParse.length < files.length) {
    const staleFiles = propagateDirtySignatures(existing.symbols, symbols, fileEntries);
    if (staleFiles.size > 0) {
      console.error(`[codesift] Dirty propagation: ${staleFiles.size} caller files marked stale`);
    }
  }

  // Invalidate code index cache (BM25 is rebuilt below from the FINAL symbol
  // set — possibly merged with out-of-scope existing symbols, see merge block).
  codeIndexes.delete(repoName);

  const mergeResult = await validateAndMergeFolderWalk({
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
    includePaths: options?.include_paths,
    isOutdated: outdatedExtraction(existing),
  });
  if (!("mergedSymbols" in mergeResult)) return mergeResult;
  const { mergedEntries, mergedSnapshotFiles } = mergeResult;
  let { mergedSymbols } = mergeResult;
  const overlayPlan = storedEntries && overlayBasePrefix !== null
    ? planOverlayDelta({
      storedSymbolsByFile: symbolsByFile,
      storedEntries,
      parsedPaths: new Set(parsedEntries.map((e) => e.path)),
      symbols: mergedSymbols,
      entries: mergedEntries,
      idPrefixes: [`${repoName}:`, overlayBasePrefix],
    })
    : null;
  if (overlayPlan) mergedSymbols = overlayPlan.symbols;

  // Build and cache BM25 index from the FINAL (possibly merged) symbol set.
  // Built here (not before the guard) so a rejected_partial early-return leaves
  // the previous in-memory BM25 index intact rather than swapping in a partial.
  const bm25Started = Date.now();
  progress("Building search index");
  const bm25 = await buildBM25IndexYielding(mergedSymbols);
  const bm25BuildMs = Date.now() - bm25Started;
  // A native index is cached store-backed — the same Rust index without the JS map of every symbol
  // (2.4 GB of heap on a 1.43M-symbol repo) — so it is cached only once saveIndex below has put those
  // symbols where its hits are read from. The in-memory index is cached here, as before.
  if (!isNativeBM25(bm25)) rememberBM25Index(repoName, bm25);

  // Resolve workspaces (Task 7) — runs before persistence so collectImportEdges
  // and other downstream consumers see the populated `workspaces` field.
  // Gated behind CODESIFT_DISABLE_MONOREPO=1 kill switch (spec D-FB).
  let workspaces: import("../../types.js").Workspace[] | undefined;
  if (process.env.CODESIFT_DISABLE_MONOREPO !== "1") {
    try {
      const { resolveWorkspaces } = await import("../../storage/workspace-resolver.js");
      const resolved = await resolveWorkspaces(rootPath);
      if (resolved) workspaces = resolved.workspaces;
    } catch {
      // Resolver should never throw, but guard belt-and-braces — flat-repo
      // mode is the safe fallback.
    }
  }

  // Build and save code index from the FINAL (possibly merged) sets.
  const codeIndex: CodeIndex = {
    repo: repoName,
    root: rootPath,
    symbols: mergedSymbols,
    files: mergedEntries,
    created_at: Date.now(),
    updated_at: Date.now(),
    symbol_count: mergedSymbols.length,
    file_count: mergedEntries.length,
    extractor_version: { ...EXTRACTOR_VERSIONS },
    ...(workspaces ? { workspaces } : {}),
  };
  // Source-complete only when this run parsed every file it is about to store. The mtime reuse
  // path above keeps symbols from the previous index for unchanged files, and those carry
  // whatever an older schema left behind — so a partial re-parse must not clear the lossy marker.
  progress("Saving index");
  if (overlayPlan && deltaFits(overlayPlan, mergedEntries.length)) {
    await applyIndexDelta(indexPath, {
      ...overlayPlan.delta,
      updatedAt: codeIndex.updated_at,
      meta: { extractor_version: codeIndex.extractor_version, workspaces: codeIndex.workspaces },
    });
  } else {
    if (overlayPlan) {
      console.error(
        `[codesift] ${repoName}: ${overlayPlan.changedFiles} of ${mergedEntries.length} surviving files changed, ` +
        `${overlayPlan.delta.removed.length} files removed — ` +
        "writing a whole index (the overlay becomes a plain one)",
      );
    }
    await saveIndex(indexPath, codeIndex, { sourceComplete: filesToParse.length === files.length });
  }
  if (isNativeBM25(bm25)) rememberBM25Index(repoName, storeBackedBM25(bm25.native, repoName));

  // In an index child the BM25 index just built dies with the process, and the daemon's first
  // search would rebuild it — measured 10.04 s against 0.70 s to reload the sidecar on the largest
  // index here (registry.ts, BM25_PERSIST_MIN_BUILD_MS). Same threshold as that path: persist only
  // when the build cost something. Awaited, because the process exits right after it returns.
  if (options?.report && bm25BuildMs >= BM25_PERSIST_MIN_BUILD_MS) {
    try {
      // The native index has its own format; the TypeScript sidecar writer skips it, and the daemon
      // then rebuilt on its first search after every out-of-process reindex.
      if (isNativeBM25(bm25)) {
        const { saveNativeBM25 } = await import("../../search/bm25-native-store.js");
        await saveNativeBM25(bm25, indexPath, codeIndex);
      } else {
        const { saveBM25Index } = await import("../../search/bm25-store.js");
        await saveBM25Index(indexPath, bm25, codeIndex);
      }
    } catch {
      // A cache that failed to write is rebuilt on first use — slower, never wrong.
    }
  }

  // Persist the hash snapshot AFTER the index lands (mirrors registerRepo
  // ordering) and only on the success path — the rejected_partial branch
  // returned earlier, leaving the previous snapshot intact. Non-fatal: the
  // snapshot is a reuse-optimization cache; a write failure just costs a full
  // re-parse next run, so we warn and continue.
  try {
    const newSnapshot: FileHashSnapshot = {
      version: HASH_SNAPSHOT_VERSION,
      repo: repoName,
      // CRITICAL-2 (created_at race): use the EXACT timestamp serialized into
      // the index, not a fresh Date.now(). A watcher's saveIncremental that
      // lands between saveIndex and this write would otherwise leave the
      // snapshot OLDER than created_at, blinding the staleness guard above. By
      // anchoring to codeIndex.updated_at, snapshot.created_at === the index's
      // updated_at on a fresh write, so any later incremental strictly advances
      // index.updated_at past it and the guard fires correctly.
      created_at: codeIndex.updated_at,
      files: mergedSnapshotFiles,
    };
    await saveIndexSnapshot(indexPath, newSnapshot);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[codesift] hash-snapshot save failed for ${repoName} (non-fatal): ${msg}`);
  }

  // Embed symbols and chunks in the background (non-fatal, must not block the
  // MCP response — large repos take minutes). Serialised per repo so repeated
  // watcher events queue instead of piling up concurrently; see embeddingRuns.
  //
  // The CLI opts out via CODESIFT_EMBED_OUT_OF_PROCESS and runs the same work in
  // a child process instead, so that a short-lived command never loads
  // onnxruntime — see src/cli/embed-child.ts for why that matters. The
  // long-lived MCP server keeps embedding in-process: it does not exit, so the
  // teardown conflict cannot arise there.
  if (process.env["CODESIFT_EMBED_OUT_OF_PROCESS"] !== "1") {
    scheduleEmbedding(repoName, async () => {
      await embedSymbols(mergedSymbols, indexPath, repoName, config);
      await embedChunks(mergedEntries, rootPath, repoName, indexPath, config, mergedSymbols);
    });
  }

  // Register in the global registry. If a stale entry exists with the same
  // root but a different name (e.g. `local/workspace` from before the git
  // origin auto-detect landed), drop it so `list_repos` doesn't show ghosts.
  const existingRepos = await listRegistryRepos(config.registryPath);
  for (const stale of existingRepos) {
    if (stale.root === rootPath && stale.name !== repoName) {
      await removeRepo(config.registryPath, stale.name);
      console.error(`[codesift] Migrated registry: ${stale.name} -> ${repoName} (same root)`);
    }
  }

  const meta: RepoMeta = {
    name: repoName,
    root: rootPath,
    index_path: indexPath,
    symbol_count: mergedSymbols.length,
    file_count: mergedEntries.length,
    updated_at: Date.now(),
  };
  await registerRepo(config.registryPath, meta);

  // Capture git HEAD for auto-refresh tracking
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: rootPath, encoding: "utf-8", timeout: 5000,
    }).trim();
    await updateRepoMeta(config.registryPath, repoName, { last_git_commit: head });
  } catch {
    // Not a git repo — skip
  }

  // Start file watcher for incremental updates (unless disabled)
  let watchHint: string | undefined;
  if (options?.watch !== false) {
    watchHint = await setupWatcher(rootPath, repoName, indexPath);
  } else {
    await retireWatcherOfOtherRoot(repoName, rootPath);
  }

  // Auto-enable framework-specific tool bundles (NestJS, etc.)
  // Lazy import to avoid circular dep: index-tools → register-tools → tool handlers → index-tools
  try {
    const { detectFrameworks } = await import("../../utils/framework-detect.js");
    const tempIndex = { root: rootPath, files: mergedEntries, symbols: mergedSymbols } as CodeIndex;
    const frameworks = detectFrameworks(tempIndex);
    if (options?.report) {
      // The tool surface belongs to the daemon; enabling it in a child would enable nothing. The
      // daemon applies the list through enableReportedFrameworks.
      options.report.frameworks = [...frameworks];
    } else {
      await enableReportedFrameworks(frameworks, repoName);
    }
  } catch {
    // Non-fatal — framework auto-enable is a convenience feature
  }

  if (options?.report) {
    options.report.completed = true;
    options.report.index_path = indexPath;
  }

  // Record completion timestamp so subsequent re-runs can short-circuit when
  // the watcher is keeping the index fresh.
  lastFullIndexAt.set(rootPath, Date.now());

  return {
    repo: repoName,
    root: rootPath,
    // Files the walk could not parse. A file that fails to parse is simply ABSENT from the index,
    // and absence is indistinguishable from "this file has no symbols" — so without this the
    // caller is told the index is complete when it is not. The sample is capped because the
    // number matters more than the list once it is large.
    ...(parseFailed.length > 0
      ? {
          parse_failures: parseFailed.length,
          parse_failed_sample: parseFailed.slice(0, 10),
        }
      : {}),
    // Present on every path that indexes, not only the seeded one — the caller asked for a
    // different directory than the one that got indexed, and that must never be silent.
    ...(redirected ? { redirected_from: requestedPath } : {}),
    file_count: mergedEntries.length,
    symbol_count: mergedSymbols.length,
    duration_ms: Date.now() - startTime,
    ...(watchHint ? { hint: watchHint } : {}),
    ...(options?.include_paths?.length && files.length === 0
      ? { hint: `No indexable files matched include_paths=[${options.include_paths.join(", ")}].` }
      : {}),
    ...(hitFileLimit
      ? {
          file_limit_hit: true,
          hint:
            `Walk stopped at max_files=${maxFiles}, so this index covers only part of the repo. `
            + "Check for a large vendored or generated tree, add it to .codesiftignore, "
            + "or raise the cap with CODESIFT_MAX_FILES.",
        }
      : {}),
  };
}
