import { existsSync, readdirSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadSqliteCtor } from "../../storage/sqlite/runtime.js";
import type { PruneContext } from "./shared.js";

type DatabaseCtor = NonNullable<Awaited<ReturnType<typeof loadSqliteCtor>>>;

function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** Logs smaller than this are not worth opening a database for. */
const WAL_MIN_BYTES = 64 * 1024;

/**
 * Checkpoint write-ahead logs that no longer have a writer.
 *
 * SQLite truncates a `-wal` when the LAST connection closes cleanly. This server's connections
 * frequently do not: a stdio server exits on client disconnect, the daemon has OOM'd, and a
 * `launchctl unload` is a signal. Each of those leaves the log on disk, and nothing ever comes
 * back to that database to fold it in — so it is derived data with no owner, which is exactly what
 * this command is for. Measured 2026-09-27: 1,488 logs holding 4.17 GB, of which 682 were above
 * 64 KB; checkpointing those brought the total to 0.01 GB.
 *
 * A live index is the normal case here, not an edge case, so another process may have the database
 * open. That is safe (SQLite's locks decide, and a log somebody reads stays), but it must not cost
 * that process anything: see `truncateWal`. Small logs are skipped rather than opened — a busy index
 * will just rewrite its own.
 */
export async function checkpointAbandonedWals(ctx: PruneContext, preview: ReadonlySet<string> = new Set()) {
  // `loadSqliteCtor`, never `node:sqlite` directly (ADR-006: one SQLite copy per file per process).
  const DatabaseSync = await loadSqliteCtor();
  let checkpointed = 0, freedBytes = 0, candidates = 0, candidateBytes = 0;
  if (!DatabaseSync) return { checkpointed, freedBytes, candidates, candidateBytes };
  for (const name of readdirSync(ctx.dataDir)) {
    if (!name.endsWith(".index.db-wal") || preview.has(name)) continue;
    const wal = join(ctx.dataDir, name);
    const size = sizeOf(wal);
    if (size < WAL_MIN_BYTES) continue;
    const dbPath = wal.slice(0, -"-wal".length);
    // `new DatabaseSync(path)` CREATES the file when it is absent, so a stray `-wal` with no
    // database — what a partial delete or an earlier prune leaves — would have this command
    // manufacture an empty database and then "checkpoint" it. Reclaiming bytes must not create
    // artifacts. Raised by the cross-model review of this release.
    if (preview.has(name.slice(0, -"-wal".length)) || !existsSync(dbPath)) continue;
    // Only a checkpoint can tell whether a reader still needs the log.
    candidates++;
    candidateBytes += size;
    if (ctx.dryRun) continue;
    try {
      if (!truncateWal(DatabaseSync, dbPath)) continue;
      checkpointed++;
      // Only here: a refused log that its writer grew meanwhile would count as negative savings.
      freedBytes += size - sizeOf(wal);
    } catch { /* locked, or unreadable — leave the log alone */ }
  }
  return { checkpointed, freedBytes, candidates, candidateBytes };
}

/**
 * Fold a log into its database and truncate it. False when another connection still needs the log.
 *
 * TRUNCATE holds the write lock while it copies pages, and a log here can be hundreds of MB, so a
 * process indexing that repo would stall behind it. PASSIVE copies without that lock; TRUNCATE then
 * runs only when nothing is left to copy. Neither waits (`busy_timeout = 0`), and neither throws when
 * it is refused: the pragma's own row says so, and ignoring it reported refused logs as reclaimed.
 */
function truncateWal(DatabaseSync: DatabaseCtor, dbPath: string): boolean {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 0");
    const run = (mode: "PASSIVE" | "TRUNCATE") =>
      db.prepare(`PRAGMA wal_checkpoint(${mode})`).get() as { busy: number; log: number; checkpointed: number };
    const passive = run("PASSIVE");
    if (passive.busy !== 0 || passive.checkpointed < passive.log) return false;
    return run("TRUNCATE").busy === 0;
  } finally {
    db.close();
  }
}

/** Databases below this are not worth a VACUUM; `CODESIFT_PRUNE_VACUUM_MIN_MB` overrides (tests use 0). */
function vacuumMinBytes(): number {
  const raw = process.env["CODESIFT_PRUNE_VACUUM_MIN_MB"]?.trim();
  const mb = raw ? Number(raw) : Number.NaN;
  return (Number.isFinite(mb) && mb >= 0 ? mb : 64) * 1024 * 1024;
}

/**
 * A full reindex rewrites an index by DELETE + INSERT, which frees pages but never returns them to the
 * disk. Measured 2026-10-11: rdesigner shed 68% of its symbols (.gitignore) and its database stayed at
 * 2.5 GB; the first run of this reclaimed 13.6 GB from 9 databases. VACUUM rebuilds the file — only for
 * an index.db of at least 64 MB (`CODESIFT_PRUNE_VACUUM_MIN_MB`) with at least half its pages free, and
 * with busy_timeout 0, so one being written is skipped, never waited on. Readers are safe: every paged
 * reader holds one snapshot across its pages, and in WAL mode a VACUUM leaves an open snapshot's view
 * unchanged. VACUUM may renumber rowids but copies rows in rowid order — the only order anything
 * relies on — and it moves data_version, which is what the native call-graph cache keys on.
 */
export async function vacuumBloatedIndexes(dataDir: string, dryRun: boolean): Promise<Record<string, unknown>> {
  const DatabaseSync = await loadSqliteCtor();
  const minBytes = vacuumMinBytes();
  let vacuumed = 0, before = 0, after = 0, skippedLowSpace = 0;
  const candidates: string[] = [];
  for (const name of DatabaseSync ? readdirSync(dataDir) : []) {
    if (!name.endsWith(".index.db")) continue;
    const full = join(dataDir, name);
    const size = sizeOf(full);
    if (size === 0 || size < minBytes) continue;
    let db: InstanceType<NonNullable<typeof DatabaseSync>> | undefined;
    try {
      db = new DatabaseSync!(full, { readOnly: dryRun });
      db.exec("PRAGMA busy_timeout = 0");
      const free = (db.prepare("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count;
      const pages = (db.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
      if (pages === 0 || free / pages < 0.5) continue;
      candidates.push(name);
      // VACUUM builds a copy and journals the rewrite. Include pages still in the WAL.
      const pageSize = (db.prepare("PRAGMA page_size").get() as { page_size: number }).page_size;
      const { bavail, bsize } = statfsSync(full);
      if (bavail * bsize < Math.max(size, pages * pageSize)) {
        skippedLowSpace++;
        continue;
      }
      if (dryRun) continue;
      const total = size + sizeOf(`${full}-wal`);
      db.exec("VACUUM");
      vacuumed++;
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch { /* a reader holds the log; it truncates on a later checkpoint */ }
      before += total;
      after += sizeOf(full) + sizeOf(`${full}-wal`);
    } catch (err) {
      // Busy (being written) is the expected skip; anything else is reported, and the file is left.
      const message = err instanceof Error ? err.message : String(err);
      if (!/busy|locked/i.test(message)) console.error(`[codesift] prune: VACUUM of ${name} failed: ${message}`);
    } finally {
      try { db?.close(); } catch { /* already closed */ }
    }
  }
  return {
    vacuum_candidates: candidates.length,
    vacuum_skipped_low_space: skippedLowSpace,
    vacuumed,
    vacuum_reclaimed_gb: +((before - after) / 1e9).toFixed(2),
  };
}
