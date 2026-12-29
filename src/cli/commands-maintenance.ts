import { execFileSync } from "node:child_process";
import type { Flags } from "./args.js";
import { getBoolFlag, output } from "./args.js";
import type { PruneContext } from "./prune/shared.js";

/**
 * Delete orphaned per-repo cache artifacts (embeddings/index/meta/bm25/graph)
 * whose hash stem is no longer in the registry. These accumulate from
 * re-indexes (hash changes) and ephemeral/test repos that were indexed then
 * deleted — each leaves multi-GB embedding files behind. Use --dry-run to
 * preview. Regenerable: re-indexing recreates anything still needed.
 *
 * The jobs live in `./prune/` (overlay bases: worktree-overlay.ts); this file only orders them.
 */
async function handlePrune(_args: string[], flags: Flags): Promise<void> {
  const { loadConfig } = await import("../config.js");
  const { withRegistryLock } = await import("../storage/registry.js");
  const { vacuumBloatedIndexes } = await import("./prune/databases.js");
  const { dataDir, registryPath } = loadConfig();
  const ctx: PruneContext = { dataDir, registryPath, dryRun: getBoolFlag(flags, "dry-run") === true };
  const report = await withRegistryLock(registryPath, () => handlePruneLocked(ctx));
  // Outside the registry lock: a VACUUM of a multi-GB index takes seconds, and every index_folder
  // registers through that lock.
  const vacuum = await vacuumBloatedIndexes(dataDir, ctx.dryRun);
  output({ ...report, ...vacuum }, flags);
}

async function handlePruneLocked(ctx: PruneContext): Promise<Record<string, unknown>> {
  const { reconcileRegistry } = await import("./prune/registry-liveness.js");
  const reclaim = await import("./prune/reclaim.js");
  const { checkpointAbandonedWals } = await import("./prune/databases.js");
  const { sweepUnreferencedBases } = await import("../tools/index-tools/worktree-overlay.js");

  // First, and committed to disk, before anything is deleted.
  const { rescued, stale, indeterminate, unavailable, ...hashes } = await reconcileRegistry(ctx);
  const artifacts = reclaim.sweepArtifacts(ctx, hashes);
  const bm25 = await reclaim.sweepSupersededBm25(ctx, artifacts.preview);
  const vectors = await reclaim.sweepSupersededVectors(ctx, artifacts.preview);
  const shared = reclaim.sweepSharedCaches(ctx);
  // Worktree overlay bases (worktree-overlay.ts) outlive no overlay that points at them. They do not
  // match `artifactPattern()`, so no sweep above can touch one.
  const bases = await sweepUnreferencedBases(ctx.dataDir, ctx.dryRun);
  const wal = await checkpointAbandonedWals(ctx, artifacts.preview);

  const jobs = [artifacts, bm25, vectors, shared, { files: bases.removed, bytes: bases.freed_bytes }];
  return {
    bm25_superseded_format: bm25.files,
    vectors_superseded_ndjson: vectors.files,
    overlay_bases_kept: bases.kept,
    overlay_bases_removed: bases.removed,
    ...(bases.skipped_reason ? { overlay_bases_skipped: bases.skipped_reason } : {}),
    wal_checkpointed: wal.checkpointed,
    wal_reclaimed_gb: +(wal.freedBytes / 1e9).toFixed(2),
    ...(ctx.dryRun ? { wal_candidates: wal.candidates, wal_candidate_bytes: wal.candidateBytes } : {}),
    unavailable_roots: unavailable.size,
    unavailable_examples: [...unavailable].slice(0, 5),
    indeterminate_databases: indeterminate.length,
    indeterminate_examples: indeterminate.slice(0, 5),
    rescued_repos: rescued.length,
    rescued_examples: rescued.slice(0, 5),
    stale_repos: stale.length,
    stale_examples: stale.slice(0, 5).map((s) => s.name),
    pruned: !ctx.dryRun,
    dry_run: ctx.dryRun,
    orphan_files: jobs.reduce((sum, job) => sum + job.files, 0),
    freed_gb: +(jobs.reduce((sum, job) => sum + job.bytes, 0) / 1e9).toFixed(2),
    kept_live_artifacts: artifacts.kept,
    data_dir: ctx.dataDir,
  };
}

type ProcessRow = { pid: number; ppid: number; rssKb: number; command: string };

function listProcesses(): ProcessRow[] {
  const raw = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,command="], {
    encoding: "utf-8",
    maxBuffer: 10 * 1024 * 1024,
  });
  const rows: ProcessRow[] = [];
  for (const line of raw.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    rows.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      rssKb: Number(match[3]),
      command: match[4] ?? "",
    });
  }
  return rows;
}

function classifyCleanupTarget(command: string, includeGlobalCodesift: boolean): string | null {
  const node = String.raw`(?:node|\S*/node)`;
  const npm = String.raw`(?:npm|\S*/npm)`;
  if (command === "" || /(?:^|\s)codesift\s+cleanup-processes(?:\s|$)/.test(command)) return null;
  if (new RegExp(`^${node}\\s+/Users/\\S+/DEV/codesift-mcp/dist/server\\.js(?:\\s|$)`).test(command)) {
    return "legacy-dev-dist-server";
  }
  if (new RegExp(`^${npm}\\s+exec\\s+chrome-devtools-mcp(?:@\\S+)?(?:\\s|$)`).test(command) ||
      /^(?:\S*\/)?chrome-devtools-mcp(?:\s|$)/.test(command)) {
    return "chrome-devtools-mcp";
  }
  if (new RegExp(`^${node}\\s+\\S*chrome-devtools-mcp/\\S*/watchdog/main\\.js(?:\\s|$)`).test(command)) {
    return "chrome-devtools-watchdog";
  }
  if (new RegExp(`^${npm}\\s+exec\\s+@sentry/mcp-server(?:@\\S+)?(?:\\s|$)`).test(command)) {
    return "sentry-mcp";
  }
  if (new RegExp(`^${npm}\\s+exec\\s+@playwright/mcp(?:@\\S+)?(?:\\s|$)`).test(command)) {
    return "playwright-mcp";
  }
  if (includeGlobalCodesift &&
      new RegExp(`^(?:${node}\\s+)?/Users/\\S+/.npm-global/bin/codesift-mcp(?:\\s|$)`).test(command)) {
    return "global-codesift-mcp";
  }
  return null;
}

function currentProcessCommand(pid: number): string | null {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    }).trim() || null;
  } catch {
    return null;
  }
}

async function handleCleanupProcesses(_args: string[], flags: Flags): Promise<void> {
  const dryRun = getBoolFlag(flags, "dry-run") === true;
  const includeGlobalCodesift = getBoolFlag(flags, "global-codesift") === true;
  const rows = listProcesses();
  const targets = rows
    .map((row) => ({ ...row, reason: classifyCleanupTarget(row.command, includeGlobalCodesift) }))
    .filter((row): row is ProcessRow & { reason: string } => row.reason !== null);

  const beforeMb = targets.reduce((sum, row) => sum + row.rssKb, 0) / 1024;
  const killed: Array<ProcessRow & { reason: string }> = [];
  const failed: Array<ProcessRow & { reason: string; error: string }> = [];

  if (!dryRun) {
    for (const row of targets) {
      try {
        const current = currentProcessCommand(row.pid);
        if (current !== row.command || classifyCleanupTarget(current, includeGlobalCodesift) !== row.reason) {
          throw new Error("process identity changed before kill");
        }
        process.kill(row.pid, "SIGKILL");
        killed.push(row);
      } catch (err) {
        failed.push({ ...row, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  const byReason: Record<string, { count: number; rss_mb: number }> = {};
  for (const row of targets) {
    byReason[row.reason] ??= { count: 0, rss_mb: 0 };
    byReason[row.reason]!.count += 1;
    byReason[row.reason]!.rss_mb += row.rssKb / 1024;
  }
  for (const value of Object.values(byReason)) {
    value.rss_mb = Number(value.rss_mb.toFixed(1));
  }

  output({
    dry_run: dryRun,
    include_global_codesift: includeGlobalCodesift,
    matched: targets.length,
    killed: dryRun ? 0 : killed.length,
    failed: failed.length,
    matched_rss_mb: Number(beforeMb.toFixed(1)),
    by_reason: byReason,
    failed_pids: failed.map((row) => ({ pid: row.pid, reason: row.reason, error: row.error })),
  }, flags);
}

export { handlePrune, handleCleanupProcesses };
