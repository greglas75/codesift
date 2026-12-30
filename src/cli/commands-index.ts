import type { Flags } from "./args.js";
import { getFlag, getBoolFlag, requireArg, parseCommaSeparated, output, isWatchRequested } from "./args.js";

// Moved beside the markers it scans for; re-exported for existing importers.
export { scanEmbeddingMarker } from "./embed-child-marker.js";

// ---------------------------------------------------------------------------
// Index commands
// ---------------------------------------------------------------------------

/**
 * Run the embedding phase in a separate process and wait for it.
 *
 * The child's EXIT CODE is deliberately not trusted. Once onnxruntime has run,
 * the process aborts during native teardown (`mutex lock failed`, exit 134)
 * even though every file was written correctly first — so the child prints a
 * marker after its last successful write and that marker, not the status, is
 * what decides success. See src/cli/embed-child.ts.
 *
 * Failures here are reported but never fatal: BM25 and symbol search work
 * without embeddings, and the index itself is already committed to disk.
 */
async function runEmbeddingChild(repoName: string, rootPath: string): Promise<void> {
  const { getIndexPath } = await import("../storage/index-store.js");
  const { loadConfig } = await import("../config.js");
  const config = loadConfig();
  if (!config.embeddingProvider) return; // lite mode — nothing to embed

  // The same runner the daemon uses (out-of-process.ts), so the two cannot drift.
  const { runEmbeddingChildProcess } = await import("../tools/index-tools/out-of-process.js");
  await runEmbeddingChildProcess(repoName, rootPath, getIndexPath(config.dataDir, rootPath));
}

async function handleIndex(args: string[], flags: Flags): Promise<void> {
  const path = requireArg(args, 0, "path");

  // `embed-child` has guarded itself against a dead parent for a while; THIS process, the one that
  // spawns it, did not. Measured 2026-08-29: an agent's shell died, this command was reparented to
  // launchd and kept running, so the child's ppid check saw a live parent and never fired — the
  // pair burned 813% CPU and 4.9 GB for 1 h 10 min on a worktree that had already been deleted.
  // Guarding the parent is what makes the child's guard reachable.
  const { exitWhenOrphaned, exitWhenRootGone } = await import("./orphan-guard.js");
  exitWhenOrphaned();
  exitWhenRootGone(path);

  const { indexFolder } = await import("../tools/index-tools.js");

  // Keep onnxruntime out of THIS process; the embedding runs in a child below.
  process.env["CODESIFT_EMBED_OUT_OF_PROCESS"] = "1";

  const watching = isWatchRequested(flags);
  const result = await indexFolder(path, {
    incremental: getBoolFlag(flags, "incremental"),
    include_paths: parseCommaSeparated(flags, "include-paths"),
    // Opt-in (#124): a one-shot command that never returned read as a hang to every caller that
    // did not know about --no-watch. `--no-watch` is still accepted and is now the default.
    watch: watching,
  });

  // Any in-process embedding scheduled before the opt-out (or by another code
  // path) still has to finish before we exit, or the command reports success
  // having written nothing.
  const { awaitPendingEmbeddings } = await import("../tools/index-tools/folder-indexer.js");
  await awaitPendingEmbeddings();

  // Drain any pending work before reporting an unavailable explicit --watch.
  if (watching) {
    const { activeWatchers } = await import("../tools/index-tools/state.js");
    if (!activeWatchers.has(result.repo)) {
      throw new Error("Cannot run --watch without an active file watcher. Check optional dependencies and CODESIFT_MAX_WATCHERS.");
    }
  }

  const repo = (result as { repo?: string } | null)?.repo;
  const root = (result as { root?: string } | null)?.root;
  if (repo && root) await runEmbeddingChild(repo, root);

  output(result, flags);

  // With `--watch` this command does not return: the watcher keeps the event
  // loop alive so the index stays current. A process that prints a
  // finished-looking result and then sits there is indistinguishable from a
  // hang, so say which of the two it is. On stderr, so `… | jq` still works.
  if (watching) {
    console.error(
      `[codesift] watching ${root ?? path} for changes — Ctrl-C to stop, `
      + "or re-run without --watch to exit when indexing finishes.",
    );
  }
}

async function handleIndexRepo(args: string[], flags: Flags): Promise<void> {
  const url = requireArg(args, 0, "url");
  const { indexRepo } = await import("../tools/index-tools.js");

  // Same three protections as handleIndex. Without them this entry point still
  // exits while the fire-and-forget embedding chain is in flight, so the repo
  // ends up with partial or zero embeddings and the command reports success —
  // the exact bug handleIndex was fixed for, left behind on this path.
  process.env["CODESIFT_EMBED_OUT_OF_PROCESS"] = "1";

  const result = await indexRepo(url, {
    branch: getFlag(flags, "branch"),
    include_paths: parseCommaSeparated(flags, "include-paths"),
  });

  const { awaitPendingEmbeddings } = await import("../tools/index-tools/folder-indexer.js");
  await awaitPendingEmbeddings();

  const repo = (result as { repo?: string } | null)?.repo;
  const root = (result as { root?: string } | null)?.root;
  if (repo && root) await runEmbeddingChild(repo, root);

  output(result, flags);
}

async function handleRepos(_args: string[], flags: Flags): Promise<void> {
  const { listAllRepos } = await import("../tools/index-tools.js");
  const result = await listAllRepos();
  output(result, flags);
}

async function handleInvalidate(args: string[], flags: Flags): Promise<void> {
  const repo = requireArg(args, 0, "repo");
  const { invalidateCache } = await import("../tools/index-tools.js");
  const result = await invalidateCache(repo);
  output({ invalidated: result, repo }, flags);
}

async function handleIndexConversations(args: string[], flags: Flags): Promise<void> {
  const projectPath = args[0];
  const { indexConversations } = await import("../tools/conversation-tools.js");

  const result = await indexConversations(projectPath);
  if (!getBoolFlag(flags, "quiet")) {
    output(result, flags);
  }
}

export { handleIndex, handleIndexRepo, handleRepos, handleInvalidate, handleIndexConversations };
