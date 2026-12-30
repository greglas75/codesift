/**
 * The daemon's side of out-of-process indexing: joining, queueing and adopting index children.
 * How a child is spawned and what it reports is in out-of-process.ts.
 */
import { recordEmbeddingRun } from "../../storage/embedding-health.js";
import { getIndexPath } from "../../storage/index-store.js";
import { trackExternalWriter } from "../../storage/external-writers.js";
import { clearTsconfigCache } from "../../utils/tsconfig-paths.js";
import { canonicalPath } from "../../utils/worktree.js";
import { indexEmbeddingsEnabled, loadConfig } from "../../config.js";
import { bm25Indexes, codeIndexes, invalidateEmbeddingCaches, lastFullIndexAt } from "./state.js";
import { enableReportedFrameworks, scheduleEmbedding } from "./index-followups.js";
import { setupWatcher } from "./watcher.js";
import type { IndexFolderOptions, IndexFolderResult } from "./types.js";
import {
  notifyIndexProgress,
  runEmbeddingChildProcess,
  runIndexChild,
  type IndexFolderReport,
} from "./out-of-process.js";

/**
 * Runs keyed by root + options, so an identical request that arrives while one is in flight joins
 * it instead of starting a second child over the same tree. The workload that makes this matter:
 * a new worktree is typically requested by an agent's `index_folder`, by `ensureIndexFresh` on its
 * first tool call, and by a sibling session at once — in-process those raced into the same
 * database; as children they would also each hold a full copy of the index in memory.
 *
 * A joined caller gets a result that started before its own request. That is the same freshness an
 * in-flight in-process run gave, and the watcher / freshness check pick up anything later.
 */
interface ChildRun {
  promise: Promise<IndexFolderResult>;
  /** Any caller asking for a watcher gets one — a joined `index_folder` must not inherit the
   *  `watch: false` of the `ensureIndexFresh` call it happened to join. */
  wants: { watch: boolean };
  progress: { latest: string; listeners: Set<(message: string) => void> };
}
const childRunsByKey = new Map<string, ChildRun>();
/** The latest run per root. A request with DIFFERENT options queues behind it rather than writing
 *  the same SQLite file concurrently from a second process. */
const childRunTailByRoot = new Map<string, Promise<unknown>>();

export function indexFolderInChild(
  folderPath: string,
  rootPath: string,
  repoName: string,
  options: IndexFolderOptions | undefined,
): Promise<IndexFolderResult> {
  let rootKey: string;
  try { rootKey = canonicalPath(rootPath); } catch { rootKey = rootPath; }
  const childOptions = {
    incremental: options?.incremental,
    include_paths: options?.include_paths,
    max_files: options?.max_files,
    force: options?.force,
  };
  // Only what changes the OUTCOME is in the key. `incremental` is accepted and never read (the
  // mtime/sha reuse below always runs), and `force` only bypasses the short-circuit, which has
  // already been decided in this process — so `ensureIndexFresh`'s `{incremental: true}` joins an
  // agent's plain `index_folder` of the same tree instead of queueing a second full run behind it.
  const key = `${rootKey}\0${JSON.stringify([childOptions.include_paths ?? null, childOptions.max_files ?? null])}`;
  const joined = childRunsByKey.get(key);
  if (joined) {
    if (options?.watch !== false) joined.wants.watch = true;
    if (options?.onProgress) {
      joined.progress.listeners.add(options.onProgress);
      notifyIndexProgress(options.onProgress, joined.progress.latest);
    }
    return joined.promise;
  }

  const prev = childRunTailByRoot.get(rootKey) ?? Promise.resolve();
  const wants = { watch: options?.watch !== false };
  const progress: ChildRun["progress"] = { latest: "Waiting for an index worker", listeners: new Set() };
  if (options?.onProgress) progress.listeners.add(options.onProgress);
  const reportProgress = (message: string) => {
    progress.latest = message;
    for (const listener of progress.listeners) notifyIndexProgress(listener, message);
  };
  reportProgress(progress.latest);
  const run = prev
    .catch(() => undefined)
    .then(async () => {
      let response: Awaited<ReturnType<typeof runIndexChild>>;
      // Only the running child is an external writer — from its spawn, not from the wait for a slot,
      // and not the adoption tail: registering either would make an incremental write wait on work
      // that is not writing, and on anything in the tail that itself writes this index, forever.
      // Both spellings of the path: the registry may hold the canonical root (`/private/tmp/…`)
      // while this call got a symlink.
      const { dataDir } = loadConfig();
      const child = runIndexChild({ path: folderPath, options: childOptions }, {
        onSpawn: (outcome) => {
          for (const indexPath of new Set([getIndexPath(dataDir, rootPath), getIndexPath(dataDir, rootKey)])) {
            trackExternalWriter(indexPath, outcome);
          }
          reportProgress("Starting index worker");
        },
        onProgress: reportProgress,
      });
      try {
        response = await child;
      } catch (err) {
        // The child may have committed the index before failing in its tail (registry write,
        // framework detection, an OOM kill): the database is new while a resident copy here is old,
        // and a resident index is answered without consulting the database. The in-process path
        // dropped the cache before saving, so a post-save throw left nothing stale; keep that.
        dropResidentCaches(repoName);
        throw err;
      }
      reportProgress("Adopting index in daemon");
      await adoptChildIndex(response.result, response.report, wants);
      return response.result;
    });
  const record: ChildRun = { promise: run, wants, progress };
  childRunsByKey.set(key, record);
  childRunTailByRoot.set(rootKey, run);
  void run
    .finally(() => {
      if (childRunsByKey.get(key) === record) childRunsByKey.delete(key);
      if (childRunTailByRoot.get(rootKey) === run) childRunTailByRoot.delete(rootKey);
    })
    .catch(() => undefined);
  return run;
}

function dropResidentCaches(repoName: string): void {
  codeIndexes.delete(repoName);
  bm25Indexes.delete(repoName);
  invalidateEmbeddingCaches(repoName);
  clearTsconfigCache();
}

/**
 * Bring this process's state in line with what a child just wrote, then do what the in-process
 * path would have done at its tail — and ONLY what it would have done: a seeded or rejected run
 * schedules no embedding, starts no watcher and arms no short-circuit in-process, so `completed`
 * gates all three here.
 *
 * The caches are dropped whatever the outcome. A child that wrote anything — a seed, a catch-up, a
 * full index — has made every resident copy of that repo stale, and a resident index is answered
 * without consulting the database, so nothing else would ever notice.
 */
async function adoptChildIndex(
  result: IndexFolderResult,
  report: IndexFolderReport,
  wants: ChildRun["wants"],
): Promise<void> {
  const repoName = result.repo;
  const rootPath = result.root;
  dropResidentCaches(repoName);

  if (!report.completed) return;
  const config = loadConfig();
  const indexPath = report.index_path ?? getIndexPath(config.dataDir, rootPath);

  // In-process this was `scheduleEmbedding(… embedSymbols + embedChunks …)`. Same queue, so runs for
  // one repo still serialise (the 163 GB lesson above) — the work just happens in embed-child, and
  // the vectors it wrote replace whatever this process had cached.
  if (config.embeddingProvider && indexEmbeddingsEnabled() && process.env["CODESIFT_EMBED_OUT_OF_PROCESS"] !== "1") {
    void scheduleEmbedding(repoName, async () => {
      // The child's own record dies with it; /health reads this process's. Its reason is in the
      // daemon's stderr log, which the child inherits.
      try {
        const ok = await runEmbeddingChildProcess(repoName, rootPath, indexPath);
        recordEmbeddingRun(repoName, ok, ok ? undefined : "embed child failed (reason in the daemon's stderr log)");
      } catch (err) {
        recordEmbeddingRun(repoName, false, err instanceof Error ? err.message : String(err));
        throw err;
      } finally {
        invalidateEmbeddingCaches(repoName);
      }
    });
  }

  // Before the wait below, so an edit made during it is seen.
  const watched = wants.watch;
  let watchHint = watched ? await setupWatcher(rootPath, repoName, indexPath) : undefined;
  try {
    await enableReportedFrameworks(report.frameworks ?? [], repoName);
  } catch {
    // Non-fatal, as in-process.
  }
  // Read again: a caller may have joined and asked for a watcher during that wait.
  if (wants.watch && !watched) watchHint = await setupWatcher(rootPath, repoName, indexPath);
  if (watchHint && !result.hint) result.hint = watchHint;
  lastFullIndexAt.set(rootPath, Date.now());
}
