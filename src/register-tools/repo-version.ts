import { statSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadRegistrySync, type RegistryRepoMeta } from "../server-helpers/repo-resolution.js";
import { sqlitePathFor } from "../storage/index-store.js";
import { findGitDir } from "../utils/worktree.js";

/**
 * Freshness tokens for the response cache: what a repo's index and git state looked like when a
 * cached answer was computed.
 */

/** Registry lookups by repo name AND by root, since a call may name the repo either way. */
interface RepoPaths {
  indexPaths: ReadonlyMap<string, string>;
  roots: ReadonlyMap<string, string>;
}

// loadRegistrySync returns the same array until the registry file changes, so its identity is the
// cache key and a replaced registry frees the maps built from the old one.
const pathsByRegistry = new WeakMap<readonly RegistryRepoMeta[], RepoPaths>();

function repoPaths(): RepoPaths {
  const entries = loadRegistrySync();
  const cached = pathsByRegistry.get(entries);
  if (cached) return cached;
  const indexPaths = new Map<string, string>();
  const roots = new Map<string, string>();
  for (const entry of entries as readonly (RegistryRepoMeta | null)[]) {
    // The registry is parsed JSON: one bad entry must not blank every repo's token.
    if (!entry) continue;
    const { name, root, index_path: indexPath } = entry;
    for (const key of [name, root]) {
      if (typeof key !== "string") continue;
      if (typeof indexPath === "string") indexPaths.set(key, indexPath);
      if (typeof root === "string") roots.set(key, root);
    }
  }
  const paths = { indexPaths, roots };
  pathsByRegistry.set(entries, paths);
  return paths;
}

/**
 * Per-repo index-version token for cache keying. An index write moves the mtime and size of
 * whichever file backs the index — a cheap, synchronous, per-repo signal that changes
 * exactly when the index changes, in- or out-of-process. Returns "" for an unknown or
 * unindexed repo (coarser key — acceptable, there is nothing indexed to go stale).
 * Exported for the wiring spike test.
 *
 * All three candidate paths are statted rather than just the active backend's, because:
 *   - after ADR-003 the index may live in `{hash}.index.db` instead of `{hash}.index.json`,
 *     and a migrated repo's `.json` is deliberately frozen — keying on it alone would pin
 *     the token forever and serve cached tool responses over a changing index;
 *   - SQLite runs in WAL mode, so a commit lands in `{hash}.index.db-wal` and need not
 *     touch the main db file until a checkpoint. Ignoring the `-wal` would miss exactly the
 *     recent writes this token exists to catch.
 * Missing files contribute nothing, so this stays correct under either backend and during
 * the migration window when both exist.
 */
export function getRepoIndexVersion(repo: string): string {
  if (!repo) return "";
  const indexPath = repoPaths().indexPaths.get(repo);
  if (!indexPath) return "";

  // Shared helper, not a second copy of the rule: this token exists to track whichever file
  // backs the index, so a derivation that drifts from the storage layer silently pins the
  // cache key while the real index keeps changing.
  const dbPath = sqlitePathFor(indexPath);

  const parts: string[] = [];
  for (const candidate of [indexPath, dbPath, `${dbPath}-wal`]) {
    try {
      const st = statSync(candidate);
      parts.push(`${st.mtimeMs}:${st.size}`);
    } catch {
      /* absent — contributes nothing to the token */
    }
  }
  return parts.join("|");
}

function readGitFile(path: string): string {
  try {
    return readFileSync(path, "utf-8").trim();
  } catch {
    return "";
  }
}

function gitFileStamp(path: string): string {
  try {
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "";
  }
}

/** A ref-only update can leave HEAD, the index and a disabled reflog untouched. */
function headRefVersion(gitDir: string): string {
  const head = readGitFile(join(gitDir, "HEAD"));
  const ref = head.match(/^ref: (refs\/[^\\\s]+)$/)?.[1];
  if (!ref) return head; // detached: HEAD holds the object id itself
  if (ref.includes("..")) return "";

  // Linked worktrees keep HEAD locally and share branch refs through commondir.
  const common = resolve(gitDir, readGitFile(join(gitDir, "commondir")));
  // Read the object id so even a same-size rewrite within one timestamp tick is visible.
  // For a packed branch, stat the file instead of scanning all refs on every call.
  const tip = readGitFile(join(common, ref));
  return /^[\da-f]{40}(?:[\da-f]{24})?$/i.test(tip) ? tip : gitFileStamp(join(common, "packed-refs"));
}

/** Per-checkout files, including the optional reflog. */
const GIT_STATE_FILES = [
  "HEAD",      // branch switch / detached-HEAD move rewrites this file
  "index",     // add / commit / checkout / reset / stash all rewrite the index
  "logs/HEAD", // reflog — appended on every commit, checkout, reset, merge, rebase
] as const;

/**
 * Per-repo git-state token for cache keying. Some cacheable tools read GIT state,
 * not just the code index: audit_scan bundles analyze_hotspots (git churn), and
 * architecture_summary surfaces git-derived entry-point/hotspot data. After a
 * `git commit` or branch checkout the on-disk {hash}.index.json can be UNCHANGED,
 * so the index-version token alone would keep serving STALE pre-commit git
 * metrics for the life of a long-lived (daemon) process. Folding the git-dir
 * state into the cache version makes a commit / branch switch / staged change bump
 * the key → cache miss → fresh compute.
 *
 * Implementation: stat HEAD / index / logs/HEAD and read the current loose ref.
 * It deliberately does NOT shell out to git:
 * `execFileSync("git", …)` has no timeout and no maxBuffer, so a stalled git (slow
 * network FS, held index.lock) would block the WHOLE event loop indefinitely, and a
 * repo with many untracked files would blow the default 1MB buffer (ENOBUFS →
 * caught → a dirty tree silently reported clean). `git status` also walks the whole
 * worktree — pathological in a monorepo. The file token has none of those failure
 * modes and is cheap enough to compute fresh on every call (no memo needed).
 *
 * Trade-off vs the old `git status --porcelain` dirty flag: an UNSTAGED edit no
 * longer bumps this token on its own. That is fine — a source edit that matters to
 * a cacheable tool bumps the INDEX-version token (the file gets re-indexed via
 * index_file / the watcher), and everything git-derived (churn, hotspots, blame)
 * only reflects committed history anyway.
 *
 * Returns the file stamps and current ref version joined by ",", or "" when the repo is
 * unknown/not a git repo (the same coarse, never-throws contract as
 * getRepoIndexVersion). Exported for the wiring test.
 */
export function getRepoGitVersion(repo: string): string {
  if (!repo) return "";
  const root = repoPaths().roots.get(repo);
  if (!root) return "";
  try {
    const gitDir = findGitDir(root);
    if (!gitDir) return "";
    const parts = GIT_STATE_FILES.map((rel) => gitFileStamp(join(gitDir, rel)));
    parts.push(headRefVersion(gitDir));
    return parts.some((p) => p !== "") ? parts.join(",") : "";
  } catch {
    return "";
  }
}

/**
 * Combined `indexVersion|gitVersion` token for `repo` — the version component of
 * the response-cache key.
 *
 * Computed FRESH on every call, on purpose. It used to be memoized behind a ~2s
 * TTL because the git half spawned two synchronous git subprocesses; that memo is
 * gone with the subprocesses (see getRepoGitVersion). The remaining file checks
 * are cheap and memoizing would cost correctness. The TTL delayed index invalidation
 * by up to 2s, and index_file runs on a post-edit
 * hook — an agent could get PRE-EDIT analysis back from the cache. Freshness is now
 * instant.
 *
 * Never throws: a degraded/unknown repo yields "" for the affected half.
 * Exported for the wiring test.
 */
export function getRepoVersionToken(repo: string): string {
  try {
    return `${getRepoIndexVersion(repo)}|${getRepoGitVersion(repo)}`;
  } catch {
    return "";
  }
}
