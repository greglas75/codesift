import { existsSync, readdirSync, statSync, unlinkSync, type Stats } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { bm25FormatVersion } from "../../search/bm25-store.js";
import {
  artifactPattern,
  chunkGenerationGuard,
  PID_TRUST_WINDOW_MS,
  writerPidIsAlive,
} from "../../storage/_shared.js";
import { currentSharedCacheFilename } from "../../storage/shared-embedding-cache.js";
import { verifyVectorFile } from "../../storage/vector-file.js";
import { readRegistryFile, type Liveness } from "./registry-liveness.js";
import { hashStem, PRUNE_GRACE_MS, type PruneContext, type Reclaimed } from "./shared.js";

/** Does the registry, as it is on disk NOW, still name this hash? */
function registryProtectsHash(registryPath: string, hash: string): boolean {
  try {
    return Object.values(readRegistryFile(registryPath).repos ?? {})
      .some((entry) => hashStem(entry.index_path ?? "") === hash);
  } catch {
    // An inconclusive registry read must protect data, not authorize deletion.
    return true;
  }
}

/** Per-repo artifacts whose hash nothing live owns, and abandoned halves of interrupted writes. */
export function sweepArtifacts(
  ctx: PruneContext,
  { live, staleHashes }: Pick<Liveness, "live" | "staleHashes">,
): Reclaimed & { kept: number; preview: Set<string> } {
  // Suffix list lives with the helpers that build these names, so a new artifact kind
  // cannot quietly become unreclaimable garbage — see ARTIFACT_SUFFIXES.
  const re = artifactPattern();
  // An abandoned half of an interrupted write is garbage no matter WHOSE it is.
  //
  // `artifactPattern()` learned the `.tmp.*` / `.generation.*` tails so these could be reclaimed —
  // and then the live-hash check below made that unreachable for any repo still on disk, which is
  // essentially all of them (measured 2026-09-27: 1,507 of 1,511 registry roots present). So the
  // tails were collected only for repos that were *also* being de-registered. Result on this
  // machine: 149 temp files holding 11.15 GB, the oldest from 31 July, surviving a `prune` that had
  // run the day before and reported success.
  //
  // A temp file is never live data by construction: readers open the target name, never the tail —
  // with one exception, chunk generations, handled below. The rules that decide are therefore the
  // same two the in-process sweeper uses — an hour of age, and a writer that is no longer running —
  // not registry membership.
  const tempTail = /\.(?:tmp|generation|seeding)\./;
  const orphanTempAgeMs = 60 * 60 * 1000;
  // The exception: chunk-store publishes BY generation name, so the generation files a manifest
  // points at are what readers open — see chunkGenerationGuard.
  const isLiveGeneration = chunkGenerationGuard(ctx.dataDir);
  // A dry run leaves these files on disk. Later jobs must not count them twice.
  const preview = new Set<string>();
  let files = 0, bytes = 0, kept = 0;
  for (const name of readdirSync(ctx.dataDir)) {
    const m = re.exec(name);
    if (!m) continue;
    const isTempTail = tempTail.test(name);
    if (isTempTail && isLiveGeneration(name)) {
      // A live generation of a repo being dropped is collected like the rest of its artifacts.
      if (live.has(m[1]!) || staleHashes.has(m[1]!)) { kept++; continue; }
    }
    // A stale entry removed during THIS run gets one full run of retention.
    // The next prune re-evaluates its database metadata before collecting it.
    if (!isTempTail && (live.has(m[1]!) || staleHashes.has(m[1]!))) { kept++; continue; }
    // Pid liveness is trusted only inside the sweeper's own window — see PID_TRUST_WINDOW_MS. A
    // recycled pid must not pin an abandoned write forever; that is the leak, not the guard.
    if (isTempTail) {
      let mtimeMs = 0;
      try { mtimeMs = statSync(join(ctx.dataDir, name)).mtimeMs; } catch { kept++; continue; }
      if (Date.now() - mtimeMs < PID_TRUST_WINDOW_MS && writerPidIsAlive(name)) { kept++; continue; }
    }
    const full = join(ctx.dataDir, name);
    try {
      const fileStat = statSync(full);
      // A fresh artifact may belong to an index operation that has not yet
      // committed its registry entry. Delay collection for one run and also
      // re-read registry immediately before every destructive unlink.
      const ageMs = Date.now() - fileStat.mtimeMs;
      // A temp tail gets the sweeper's hour rather than the 5-minute grace, and is NOT protected by
      // its hash being registered — that protection is the whole reason these accumulated. The hour
      // is what covers a write still in flight whose pid we could not read from the name.
      if (isTempTail) {
        if (ageMs < orphanTempAgeMs) { kept++; continue; }
      } else if (ageMs < PRUNE_GRACE_MS || registryProtectsHash(ctx.registryPath, m[1]!)) {
        kept++;
        continue;
      }
      if (ctx.dryRun) preview.add(name);
      else unlinkSync(full);
      bytes += fileStat.size;
      files++;
    } catch { /* skip unreadable/already-gone */ }
  }
  return { files, bytes, kept, preview };
}

/**
 * Reclaim BM25 caches written by a format this build cannot read.
 *
 * These DO carry a repo hash, so the sweep above sees them — and skips them, because the hash is
 * live. That is correct for a readable cache and wrong for one no build can read: a format bump
 * makes every existing file garbage, and it is only overwritten when that repo is indexed again,
 * which for a repo nobody touches is never. Measured at the v1 -> v2 bump: 47.78 GB on this machine.
 *
 * Judged by the file's OWN header, not by its age or its hash — that is the only thing that says
 * which format it is. An unreadable or headerless first line is left alone: the file is then either
 * mid-write or something this code does not understand, and neither is a reason to delete.
 */
export async function sweepSupersededBm25(ctx: PruneContext, preview: ReadonlySet<string> = new Set()): Promise<Reclaimed> {
  let files = 0, bytes = 0;
  const current = bm25FormatVersion();
  for (const name of readdirSync(ctx.dataDir)) {
    if (preview.has(name) || !/^[0-9a-f]{8,}\.bm25\.ndjson$/.test(name)) continue;
    const full = join(ctx.dataDir, name);
    let version: number | undefined;
    // Capture the identity the version decision is made ABOUT. Every writer here is
    // temp-then-rename, so between reading this header and unlinking the file another process can
    // atomically put a CURRENT-format index in its place — and the unlink would then delete a valid
    // cache and force an expensive rebuild. Compared again immediately before the unlink below.
    let seenMtimeMs: number;
    let seenIno: number;
    try {
      const seen = statSync(full);
      seenMtimeMs = seen.mtimeMs;
      seenIno = seen.ino;
    } catch {
      continue;
    }
    try {
      const handle = await open(full, "r");
      try {
        // The header is the first line; 64 KiB is far more than it can be.
        const buf = Buffer.allocUnsafe(64 * 1024);
        const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
        const firstLine = buf.subarray(0, bytesRead).toString("utf-8").split("\n", 1)[0] ?? "";
        version = (JSON.parse(firstLine) as { v?: number }).v;
      } finally {
        await handle.close();
      }
    } catch {
      continue;
    }
    if (typeof version !== "number" || version >= current) continue;
    try {
      const fileStat = statSync(full);
      if (Date.now() - fileStat.mtimeMs < PRUNE_GRACE_MS) continue;
      // Same file, unchanged since its header was read? A different inode or mtime means a writer
      // replaced it, and what sits there now is not what the version check looked at.
      if (fileStat.mtimeMs !== seenMtimeMs || fileStat.ino !== seenIno) continue;
      if (!ctx.dryRun) unlinkSync(full);
      bytes += fileStat.size;
      files++;
    } catch { /* already gone */ }
  }
  return { files, bytes };
}

function sameFile(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

/**
 * An ndjson vector file beside a `.vec` is read by nothing: `currentEmbeddingFile` takes the `.vec`
 * whenever there is one. Every writer of a `.vec` removes the ndjson right after its rename, so one
 * is left only by a process that died between the two — and at 7.6 GB for one rdesigner worktree,
 * a leftover is worth reclaiming rather than leaving to a reindex that may never come.
 *
 * Only behind a `.vec` that verifies (magic, trailer, CRC of every byte): a damaged one is not read,
 * the loader then falls back to the ndjson, and deleting it would cost the only copy of the vectors.
 */
export async function sweepSupersededVectors(ctx: PruneContext, preview: ReadonlySet<string> = new Set()): Promise<Reclaimed> {
  let files = 0, bytes = 0;
  for (const name of readdirSync(ctx.dataDir)) {
    if (preview.has(name) || !/^[0-9a-f]{8,}\.embeddings\.ndjson$/.test(name)) continue;
    const full = join(ctx.dataDir, name);
    const vec = full.replace(/\.ndjson$/, ".vec");
    if (!existsSync(vec)) continue;
    try {
      const fileStat = statSync(full);
      if (Date.now() - fileStat.mtimeMs < PRUNE_GRACE_MS) continue;
      const vecStat = statSync(vec);
      if (!(await verifyVectorFile(vec))) continue;
      // The verify streams the whole file, and a writer may switch formats meanwhile (a rollback save
      // removes the .vec and publishes a new ndjson). Skip if either file changed during it. POSIX
      // has no unlink-if-unchanged, so a window remains between this re-stat and the unlink — but it
      // is microseconds, not the seconds a 1.5 GB verify takes.
      if (!sameFile(vecStat, statSync(vec)) || !sameFile(fileStat, statSync(full))) continue;
      if (!ctx.dryRun) unlinkSync(full);
      bytes += fileStat.size;
      files++;
    } catch { /* already gone */ }
  }
  return { files, bytes };
}

/**
 * Shared-cache versions have no repository hash prefix, so the artifact
 * sweep cannot discover superseded formats. Keep the current version and
 * reclaim only older derived cache files.
 */
export function sweepSharedCaches(ctx: PruneContext): Reclaimed {
  let files = 0, bytes = 0;
  const currentShared = currentSharedCacheFilename();
  const currentVersion = Number(/^shared-embeddings\.v(\d+)\.bin$/.exec(currentShared)?.[1]);
  for (const name of readdirSync(ctx.dataDir)) {
    const match = /^shared-embeddings\.v(\d+)\.(?:bin|ndjson)$/.exec(name);
    if (!match?.[1] || name === currentShared || !Number.isFinite(currentVersion) ||
        Number(match[1]) >= currentVersion) continue;
    const full = join(ctx.dataDir, name);
    try {
      const fileStat = statSync(full);
      const ageMs = Date.now() - fileStat.mtimeMs;
      if (ageMs < PRUNE_GRACE_MS) continue;
      if (!ctx.dryRun) unlinkSync(full);
      bytes += fileStat.size;
      files++;
    } catch { /* skip unreadable/already-gone */ }
  }
  return { files, bytes };
}
