import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { die } from "../args.js";
import { saveRegistryUnderLock } from "../../storage/registry.js";
import { readOnlyUri } from "../../storage/sqlite/overlay.js";
import { loadSqliteCtor } from "../../storage/sqlite/runtime.js";
import { hashStem, rootStatus, type PruneContext } from "./shared.js";

interface RegistryEntry {
  name?: string;
  index_path?: string;
  root?: string;
  symbol_count?: number;
  file_count?: number;
  updated_at?: number;
  last_git_commit?: string;
}

export interface RegistryFile {
  repos?: Record<string, RegistryEntry>;
  updated_at?: number;
}

export interface Liveness {
  /** Hashes whose artifacts must be kept. */
  live: Set<string>;
  /** Registry entries whose directory is gone. */
  stale: Array<{ name: string; root: string }>;
  staleHashes: Set<string>;
  /** Roots whose absence could not be confirmed, in the registry or a database. */
  unavailable: Set<string>;
  /** Repositories the registry had lost, found through their own database. */
  rescued: string[];
  /**
   * Databases prune could not classify — kept, but SAID so. Protecting them silently is the
   * difference between "prune deleted nothing unexpected" and "prune is quietly accumulating
   * files nobody can account for"; only the second is actionable, and only if it is reported.
   */
  indeterminate: string[];
}

export function readRegistryFile(registryPath: string): RegistryFile {
  return JSON.parse(readFileSync(registryPath, "utf-8")) as RegistryFile;
}

/**
 * Decide which hashes are live, and commit every registry rescue/removal before anything is deleted.
 */
export async function reconcileRegistry(ctx: PruneContext): Promise<Liveness> {
  let reg: RegistryFile;
  try {
    reg = readRegistryFile(ctx.registryPath);
  } catch {
    die("prune: cannot read registry.json — aborting so live data is never deleted.");
  }
  const found = classifyEntries(reg);
  const { protectedNames, dirty } = await rescueUnregistered(ctx, reg, found);

  // Safety: an empty live set would mark every artifact orphaned. Refuse rather
  // than risk nuking a valid (but momentarily empty-looking) data dir.
  if (found.live.size === 0) {
    die("prune: registry lists 0 repos — aborting (refusing to treat all artifacts as orphans).");
  }

  // If the atomic registry write fails, prune exits with all artifacts still intact.
  const removed = !ctx.dryRun && removeStaleEntries(reg, found.stale, protectedNames);
  if (dirty || removed) {
    reg.updated_at = Date.now();
    await saveRegistryUnderLock(ctx.registryPath, reg as never);
  }
  return found;
}

/**
 * Live index hashes from the registry — everything else is orphaned cache.
 *
 * A registry entry counted as live even when its `root` no longer existed, so
 * artifacts for deleted directories were protected indefinitely. Measured
 * here: 101 of 119 indexed worktrees pointed at directories that were gone,
 * holding 5.4 GB of embeddings for code that cannot be read. Task branches are
 * created and deleted constantly, so this accumulates without bound.
 *
 * Entries whose root is missing are de-registered first; their artifacts then
 * fall out as orphans through the sweep below.
 */
function classifyEntries(reg: RegistryFile): Liveness {
  const found: Liveness = {
    live: new Set(), stale: [], staleHashes: new Set(), unavailable: new Set(), rescued: [], indeterminate: [],
  };
  for (const [name, { index_path: indexPath, root }] of Object.entries(reg.repos ?? {})) {
    // The HASH STEM, not a stripped suffix: `.replace(".index.json", "")` silently no-ops on
    // `.index.db`, and on 2026-08-07 that left 8.33 GB of LIVE data looking orphaned.
    const stem = typeof indexPath === "string" ? hashStem(indexPath) : undefined;
    const status = typeof root === "string" && root.length > 0 ? rootStatus(root) : "present";
    if (status === "gone" && root) {
      found.stale.push({ name, root });
      if (stem) found.staleHashes.add(stem);
    } else {
      if (status === "unavailable" && root) found.unavailable.add(root);
      if (stem) found.live.add(stem);
    }
  }
  return found;
}

/**
 * An index database is LIVE if its own `meta` says it describes a directory that still exists —
 * whether or not the registry knows about it.
 *
 * The registry is not the authority on what exists; it is a lookup table, and it drifts. Measured
 * 2026-08-07: `local/tgm-survey-platform` had been re-registered onto a worktree that was later
 * deleted, leaving the MAIN checkout's index — 240,706 symbols, and 8.33 GB once its embeddings
 * are counted — described by no entry at all. Prune classified every byte of it as orphaned.
 * Twenty-four hours later three MORE databases had drifted the same way, so this is a rate, not
 * an incident.
 *
 * Asking each database who it is costs one small read per unregistered hash, and removes a whole
 * class of data loss: a repo still present on disk can no longer be deleted because a JSON file
 * lost track of it. Re-registering also means the next lookup finds it.
 */
async function rescueUnregistered(
  ctx: PruneContext,
  reg: RegistryFile,
  found: Liveness,
): Promise<{ protectedNames: Set<string>; dirty: boolean }> {
  // Names that must keep (or get) a registry entry, whatever the stale list says.
  const protectedNames = new Set<string>();
  const staleNames = new Set(found.stale.map(({ name }) => name));
  // The newest database of each repository name and root.
  const newest = new Map<string, { hash: string; repo: string; root: string; updated: number }>();
  for (const name of readdirSync(ctx.dataDir)) {
    const hash = /^([0-9a-f]{8,})\.index\.db$/.exec(name)?.[1];
    if (!hash || found.live.has(hash)) continue;
    try {
      const path = join(ctx.dataDir, name);
      const { root, repo, updated_at } = await readIndexIdentity(path);
      if (!root || !repo) {
        found.live.add(hash);
        continue;
      }
      const status = rootStatus(root);
      if (status === "gone") continue;
      if (status === "unavailable") {
        found.unavailable.add(root);
        found.live.add(hash);
        continue;
      }

      // The live guard above is keyed by hash, while registration replaces an
      // entry by repository name. Do not let an orphan database repoint a
      // healthy entry that already owns the same name.
      const existing = reg.repos?.[repo];
      if (existing?.root && !staleNames.has(repo)) {
        // Same root means this database is an older generation and may be
        // swept. A different live root is ambiguous, so preserve both and
        // leave registry reconciliation to an explicit operator action.
        if (existing.root !== root) {
          found.live.add(hash);
          protectedNames.add(repo);
        }
        continue;
      }

      // A WAL write can update the index without touching the database file. Use its
      // own timestamp, falling back to mtime for databases without updated_at.
      const stamp = Number(updated_at);
      const updated = Number.isFinite(stamp) && stamp > 0 ? stamp : statSync(path).mtimeMs;
      const key = `${repo}\0${root}`;
      const previous = newest.get(key);
      if (!previous || updated > previous.updated) newest.set(key, { hash, repo, root, updated });
    } catch {
      // A failed database read says nothing about the repository's existence.
      found.live.add(hash);
      found.indeterminate.push(name);
    }
  }
  // Two roots can claim one name. Both databases stay; the name goes to the one updated last.
  for (const { hash, repo, root, updated } of [...newest.values()].sort((a, b) => b.updated - a.updated)) {
    found.live.add(hash);
    if (protectedNames.has(repo)) continue;
    protectedNames.add(repo);
    found.rescued.push(repo);
    if (!ctx.dryRun) {
      reg.repos ??= {};
      reg.repos[repo] = rescuedEntry(ctx.dataDir, hash, repo, root, updated, reg.repos[repo]);
    }
  }
  return { protectedNames, dirty: !ctx.dryRun && newest.size > 0 };
}

/** The repository an index database says it describes. */
async function readIndexIdentity(dbPath: string): Promise<{ root?: string; repo?: string; updated_at?: string }> {
  // Through `loadSqliteCtor`, never `node:sqlite` directly: with the native store on, the Rust
  // copy of SQLite owns every index database in the process, and a second copy opening the same
  // file is how one gets corrupted (ADR-006 stage 1).
  const DatabaseSync = await loadSqliteCtor();
  if (!DatabaseSync) throw new Error("node:sqlite is unavailable (requires Node >= 22.5)");
  let db: DatabaseSyncType | undefined;
  try {
    db = new DatabaseSync(readOnlyUri(dbPath), { open: true });
    const rows = db.prepare("SELECT key, value FROM meta").all() as Array<{ key: string; value: string }>;
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  } finally {
    try { db?.close(); } catch { /* already closed */ }
  }
}

function rescuedEntry(
  dataDir: string,
  hash: string,
  repo: string,
  root: string,
  updated_at: number,
  previous: RegistryEntry | undefined,
): RegistryEntry {
  // Canonical `.index.json` form: `sqlitePathFor()` derives the `.db` from it, and the
  // live set is built from these strings.
  const entry: RegistryEntry = { name: repo, root, updated_at, index_path: join(dataDir, `${hash}.index.json`) };
  for (const key of ["symbol_count", "file_count"] as const) {
    const value = previous?.[key];
    if (typeof value === "number" && Number.isFinite(value)) entry[key] = value;
  }
  if (typeof previous?.last_git_commit === "string") entry.last_git_commit = previous.last_git_commit;
  return entry;
}

/** Drop the entries whose directory is gone. True when the registry changed. */
function removeStaleEntries(
  reg: RegistryFile,
  stale: Liveness["stale"],
  protectedNames: ReadonlySet<string>,
): boolean {
  if (stale.length === 0) return false;
  const repos = reg.repos ?? {};
  const removable = new Set(stale.map(({ name }) => name).filter((name) => !protectedNames.has(name)));
  if (Object.keys(repos).every((name) => removable.has(name))) {
    die("prune: every registry entry is stale — aborting before registry or artifacts change.");
  }
  let changed = false;
  for (const name of removable) {
    if (!(name in repos)) continue;
    delete repos[name];
    changed = true;
  }
  return changed;
}
