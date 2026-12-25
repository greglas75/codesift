import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  HASH_SNAPSHOT_VERSION, getSnapshotPath, loadHashSnapshot, saveHashSnapshot,
} from "../storage/hash-snapshot.js";
import type { FileEntry } from "../types.js";

/**
 * What a session file looked like when it was indexed.
 *
 * The index stores the mtime; the size is kept beside it, in the repo's `<hash>.snapshot.json`, because
 * a `files` column would change the Rust store, every overlay base and every existing database for
 * something only conversation indexes compare. `prune` and repo removal already own that file.
 *
 * Two files cannot be written atomically, so each size is stored WITH the mtime it was observed at and
 * counts only while the index records that same mtime. Whatever is missing or left behind by a crash
 * reads as "size unknown", which means mtime-only comparison, never a rescan.
 */
export interface SessionStamp {
  mtimeMs: number;
  size: number;
}

export async function statSession(rootPath: string, name: string): Promise<SessionStamp> {
  const { mtimeMs, size } = await stat(join(rootPath, name));
  return { mtimeMs, size };
}

export async function loadSessionStamps(indexPath: string, repoName: string): Promise<Map<string, SessionStamp>> {
  const stamps = new Map<string, SessionStamp>();
  const snapshot = await loadHashSnapshot(getSnapshotPath(indexPath), repoName);
  for (const [path, value] of Object.entries(snapshot?.files ?? {})) {
    const match = /^(\d+(?:\.\d+)?):(\d+)$/.exec(value);
    if (match) stamps.set(path, { mtimeMs: Number(match[1]), size: Number(match[2]) });
  }
  return stamps;
}

/**
 * Call AFTER the index is written: sizes saved first would vouch, after a crash, for text the index
 * never received. A failed write only leaves the comparison on mtime.
 */
export async function saveSessionStamps(
  indexPath: string,
  repoName: string,
  stamps: ReadonlyMap<string, SessionStamp>,
): Promise<void> {
  const files: Record<string, string> = {};
  for (const [path, { mtimeMs, size }] of stamps) files[path] = `${mtimeMs}:${size}`;
  try {
    await saveHashSnapshot(getSnapshotPath(indexPath), {
      version: HASH_SNAPSHOT_VERSION, repo: repoName, created_at: Date.now(), files,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[codesift] Conversation file sizes not saved for ${repoName}: ${msg}`);
  }
}

/** Whether a size was recorded for exactly this version (mtime) of the file. */
export function hasSizeFor(recorded: SessionStamp | undefined, now: SessionStamp): recorded is SessionStamp {
  return recorded !== undefined && recorded.mtimeMs === now.mtimeMs;
}

/** True when the file on disk is not the one that was indexed. */
export function sessionChanged(
  indexedMtimeMs: number | undefined,
  recorded: SessionStamp | undefined,
  now: SessionStamp,
): boolean {
  if (indexedMtimeMs !== now.mtimeMs) return true;
  return hasSizeFor(recorded, now) && recorded.size !== now.size;
}

export function conversationFileEntry(path: string, symbolCount: number, mtimeMs: number): FileEntry {
  return {
    path,
    language: "conversation",
    symbol_count: symbolCount,
    // The FILE's mtime, not the scan's clock. This was `Date.now()`, which records when the
    // scanner ran and therefore cannot be compared against anything on disk — so a stored
    // conversation index could never be shown to be current, and every scan was a full rescan.
    // `mtime_ms` is the field the type already documents as "for incremental skip".
    last_modified: mtimeMs,
    mtime_ms: mtimeMs,
  };
}
