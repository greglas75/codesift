/**
 * What an index run leaves behind it once the index is on disk: the background embedding queue and
 * the framework tool bundles. Shared by the in-process path (folder-indexer.ts) and by the daemon
 * adopting what an index child wrote (child-runs.ts).
 */
/**
 * In-flight background embedding runs, keyed by repo.
 *
 * The embedding chain is deliberately not awaited by indexFolder (it can take
 * minutes and must not block an MCP response), but nothing used to stop a
 * SECOND run from starting while the first was still going. With a file watcher
 * attached, every save spawned another detached chain, each holding the parsed
 * symbol set, every file's chunk text, and a second copy of that text inside
 * batchEmbed — concurrently. One observed `codesift index` process reached
 * 163 GB RSS this way; the single-run cost is ~8 GB.
 *
 * Runs for a repo are now serialised: a request that arrives while one is
 * active chains onto it instead of running beside it. Peak memory becomes the
 * cost of ONE run regardless of how often files change.
 */
const embeddingRuns = new Map<string, Promise<void>>();

export function scheduleEmbedding(repoName: string, run: () => Promise<void>): Promise<void> {
  const prev = embeddingRuns.get(repoName);
  const next = (prev ?? Promise.resolve())
    .then(run, run) // a failed predecessor must not cancel the follow-up
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[codesift] Background embedding failed for ${repoName}: ${msg}`);
    })
    .finally(() => {
      // Only clear if we are still the newest run for this repo.
      if (embeddingRuns.get(repoName) === next) embeddingRuns.delete(repoName);
    });
  embeddingRuns.set(repoName, next);
  return next;
}

/**
 * Await every background embedding run still in flight.
 *
 * One-shot callers (the CLI) must call this before exiting: `main()` force-exits
 * on completion, which killed the detached chain mid-flight and left the repo
 * with NO embeddings written and no error reported.
 */
export async function awaitPendingEmbeddings(): Promise<void> {
  while (embeddingRuns.size > 0) {
    await Promise.allSettled([...embeddingRuns.values()]);
  }
}

export async function enableReportedFrameworks(frameworks: Iterable<string>, repoName: string): Promise<void> {
  const list = [...frameworks];
  if (list.length === 0) return;
  // Lazy import to avoid circular dep: index-tools → register-tools → tool handlers → index-tools
  const { enableFrameworkToolBundle } = await import("../../register-tools.js");
  for (const fw of list) {
    const enabled = enableFrameworkToolBundle(fw);
    if (enabled.length > 0) {
      console.error(`[codesift] auto-enabled ${enabled.length} ${fw} tools for ${repoName}: ${enabled.join(", ")}`);
    }
  }
}
