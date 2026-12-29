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

/** Where removable and network volumes are mounted: `<holder>/<volume>/...` (`/media/<user>/<volume>` on Linux). */
const VOLUME_PATH = /^(?:\/Volumes|\/mnt|\/(?:run\/)?media\/[^/]+)\/[^/]+/;

/** A volume that is not mounted has no directory, or leaves an empty mount point behind. */
function isVolumeMissing(path: string): boolean {
  const volume = VOLUME_PATH.exec(path)?.[0];
  if (!volume) return false;
  try {
    return readdirSync(volume).length === 0;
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
      if (!isAbsence(error)) return "unavailable";
      continue; // the filesystem root always exists
    }
    try {
      statSync(dir);
    } catch {
      return "unavailable"; // a link to something that is not there now
    }
    if (dir === path) return "present";
    return isVolumeMissing(path) ? "unavailable" : "gone";
  }
}

function isAbsence(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}
