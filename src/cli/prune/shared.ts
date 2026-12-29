import { lstatSync, readdirSync, statSync } from "node:fs";
import { dirname } from "node:path";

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

/** Where removable and network volumes are mounted: `<holder>/<volume>` (`/media/<user>/<volume>` on Linux). */
const VOLUME = /^(?:\/Volumes|\/mnt|\/(?:run\/)?media\/[^/]+)\/[^/]+/;

/**
 * Whether `path` is missing because its volume is not mounted, given its nearest existing ancestor.
 * Such a volume has no directory, or leaves an empty mount point behind.
 */
function isVolumeMissing(path: string, ancestor: string): boolean {
  const volume = VOLUME.exec(path)?.[0];
  if (!volume) return false;
  if (ancestor.length < volume.length) return true;
  try {
    return readdirSync(ancestor).length === 0;
  } catch {
    return true;
  }
}

/**
 * `gone` only when the absence is certain. A missing parent alone proves nothing either way: agents
 * delete `worktrees/<id>/` with the repository in it, and keeping those indexes would fill the disk.
 */
export function rootStatus(path: string): "present" | "gone" | "unavailable" {
  for (let dir = path; ; dir = dirname(dir)) {
    try {
      lstatSync(dir);
    } catch (error) {
      // A missing filesystem root is a Windows drive that is not attached.
      if (!isAbsence(error) || dirname(dir) === dir) return "unavailable";
      continue;
    }
    try {
      statSync(dir);
    } catch {
      return "unavailable"; // a link to something that is not there now
    }
    if (dir === path) return "present";
    return isVolumeMissing(path, dir) ? "unavailable" : "gone";
  }
}

function isAbsence(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}
