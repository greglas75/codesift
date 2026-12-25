import { statSync } from "node:fs";

export interface PruneContext {
  dataDir: string;
  registryPath: string;
  dryRun: boolean;
}

/** What one reclaim job deleted (or, in a dry run, would delete). */
export interface Reclaimed {
  files: number;
  bytes: number;
}

/** A fresh file may belong to an operation that has not committed its registry entry yet. */
export const PRUNE_GRACE_MS = 5 * 60 * 1000;

/** Hash stem of an artifact or index path: the one shape both halves of prune agree on. */
export function hashStem(path: string): string | undefined {
  return /^([0-9a-f]{8,})\./.exec(path.split("/").pop() ?? "")?.[1];
}

export function isAbsence(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * True only when the path is definitively absent. An unreadable path (a permissions error, an
 * unmounted volume mid-check) counts as present: keeping a dead entry costs disk, dropping a live one
 * costs a re-index.
 */
export function isGone(path: string): boolean {
  try {
    statSync(path);
    return false;
  } catch (error) {
    return isAbsence(error);
  }
}
