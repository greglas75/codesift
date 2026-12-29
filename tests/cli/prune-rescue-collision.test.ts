// `prune` rescues an index database whose registry entry was lost, by reading the database's own
// `meta` table and re-registering it. Two ways that collided with the rest of the command:
//
//  1. `stale[]` — the dead-root entries to de-register — is computed BEFORE the rescue runs. When
//     the rescued database carries the same NAME as one of those dead entries (exactly the state
//     the rescue exists for: a repo re-registered onto a worktree that was later deleted), the
//     de-registration at the end deleted the entry the rescue had just written. Prune reported
//     `rescued_repos: 1` and left nothing behind — and on the NEXT run the artifacts, now
//     unregistered again, were sweepable.
//
//  2. The rescue's guard is keyed by HASH (`live.has(hash)`), but `registerRepo` writes by NAME and
//     replaces the whole entry. A hash absent from the live set says nothing about whether that
//     name is already owned by a healthy repo, so a rescue could repoint a working repo at a
//     different tree and discard its metadata.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { COMMAND_MAP } from "../../src/cli/commands.js";
import { resetConfigCache } from "../../src/config.js";
import { HAS_NODE_SQLITE } from "../helpers/node-sqlite.js";

const DatabaseSync = HAS_NODE_SQLITE
  ? (await import("node:sqlite")).DatabaseSync
  : undefined;
const describeWithSqlite = HAS_NODE_SQLITE ? describe : describe.skip;

const HASH_LIVE = "aaaaaaaaaaaa";   // on disk, tree exists, NOT in the registry
const HASH_DEAD = "bbbbbbbbbbbb";   // in the registry, tree deleted
const HASH_OTHER = "cccccccccccc";  // an unrelated live repo, so the "0 repos" guard never fires

function makeDb(path: string, repo: string, root: string, updatedAt?: number): void {
  const db = new DatabaseSync!(path);
  db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
  const ins = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
  ins.run("repo", repo);
  ins.run("root", root);
  if (updatedAt !== undefined) ins.run("updated_at", String(updatedAt));
  db.close();
}

let dir: string;
let liveRoot: string;
let stdout: string;

function writeRegistry(repos: Record<string, unknown>): void {
  writeFileSync(join(dir, "registry.json"), JSON.stringify({ repos, updated_at: 1 }));
}

async function runPrune(): Promise<Record<string, unknown>> {
  stdout = "";
  await COMMAND_MAP["prune"]!([], { json: true });
  return JSON.parse(stdout) as Record<string, unknown>;
}

const registry = () =>
  JSON.parse(readFileSync(join(dir, "registry.json"), "utf-8")) as {
    repos: Record<string, { root?: string; index_path?: string; last_git_commit?: string }>;
  };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codesift-prune-"));
  liveRoot = mkdtempSync(join(tmpdir(), "codesift-livetree-"));
  process.env["CODESIFT_DATA_DIR"] = dir;
  resetConfigCache();
  stdout = "";
  vi.spyOn(process.stdout, "write").mockImplementation((c: unknown) => {
    stdout += String(c);
    return true;
  });
  writeFileSync(join(dir, `${HASH_OTHER}.index.json`), "{}");
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env["CODESIFT_DATA_DIR"];
  resetConfigCache();
  rmSync(dir, { recursive: true, force: true });
  rmSync(liveRoot, { recursive: true, force: true });
});

describeWithSqlite("prune rescue vs stale de-registration", () => {
  it.each(["updated_at", "mtime"])("rescues the newest database by %s even when it is listed second", async (clock) => {
    writeRegistry({ other: { root: dir, index_path: join(dir, `${HASH_OTHER}.index.json`) } });
    writeFileSync(join(dir, `${HASH_LIVE}.index.db`), "");
    writeFileSync(join(dir, `${HASH_DEAD}.index.db`), "");
    const [older, newer] = readdirSync(dir).filter((name) => name.endsWith(".index.db"));
    const old = new Date(Date.now() - 20 * 60 * 1000);
    const recent = new Date(Date.now() - 10 * 60 * 1000);
    // A WAL update can leave the newest index with the oldest main file.
    const byMeta = clock === "updated_at";
    makeDb(join(dir, older!), "local/foo", liveRoot, byMeta ? old.getTime() : undefined);
    makeDb(join(dir, newer!), "local/foo", liveRoot, byMeta ? recent.getTime() : undefined);
    const firstTime = byMeta ? recent : old;
    const secondTime = byMeta ? old : recent;
    utimesSync(join(dir, older!), firstTime, firstTime);
    utimesSync(join(dir, newer!), secondTime, secondTime);

    expect((await runPrune())["rescued_repos"]).toBe(1);
    expect(registry().repos["local/foo"]?.index_path).toBe(join(dir, newer!.replace(/\.db$/, ".json")));
    expect(existsSync(join(dir, newer!))).toBe(true);
  });

  // Bug it catches: which of the older databases survived depended on the order of the directory.
  it("keeps the newest database of each root when two roots claim one name", async () => {
    writeRegistry({ other: { root: dir, index_path: join(dir, `${HASH_OTHER}.index.json`) } });
    const now = Date.now();
    const hashes = ["111111111111", "222222222222", "333333333333", "444444444444"];
    hashes.forEach((hash, i) => {
      const db = join(dir, `${hash}.index.db`);
      makeDb(db, "local/foo", i % 2 ? liveRoot : dir, now - (10 - i) * 60_000);
      utimesSync(db, new Date(now - 20 * 60_000), new Date(now - 20 * 60_000));
    });

    await runPrune();
    expect(hashes.map((hash) => existsSync(join(dir, `${hash}.index.db`)))).toEqual([false, false, true, true]);
    expect(registry().repos["local/foo"]?.index_path).toBe(join(dir, "444444444444.index.json"));
  });

  it("keeps the entry it just rescued, and its artifacts, across two runs", async () => {
    writeRegistry({
      "local/foo": {
        name: "local/foo",
        root: join(tmpdir(), "gone-worktree"),
        index_path: join(dir, `${HASH_DEAD}.index.json`),
        last_git_commit: "abc123",
      },
      "local/other": { name: "local/other", root: dir, index_path: join(dir, `${HASH_OTHER}.index.json`) },
    });
    makeDb(join(dir, `${HASH_LIVE}.index.db`), "local/foo", liveRoot);
    makeDb(join(dir, `${HASH_DEAD}.index.db`), "local/foo", join(tmpdir(), "gone-worktree"));
    writeFileSync(join(dir, `${HASH_LIVE}.embeddings.ndjson`), "vectors\n");

    const first = await runPrune();
    expect(first["rescued_repos"]).toBe(1);

    // The rescue must SURVIVE the de-registration in the same run.
    expect(registry().repos["local/foo"]?.root).toBe(liveRoot);
    expect(registry().repos["local/foo"]?.last_git_commit).toBe("abc123");

    // And a second run must not undo it — the failure mode was that run 2 saw the artifacts as
    // orphaned and deleted them, which is how a live index becomes garbage.
    await runPrune();
    expect(registry().repos["local/foo"]?.root).toBe(liveRoot);
    expect(existsSync(join(dir, `${HASH_LIVE}.embeddings.ndjson`))).toBe(true);
    expect(existsSync(join(dir, `${HASH_LIVE}.index.db`))).toBe(true);
  });

  it("does not repoint a healthy repo that already owns the rescued name", async () => {
    const healthyRoot = mkdtempSync(join(tmpdir(), "codesift-healthy-"));
    try {
      writeRegistry({
        "local/foo": { name: "local/foo", root: healthyRoot, index_path: join(dir, `${HASH_DEAD}.index.json`) },
        "local/other": { name: "local/other", root: dir, index_path: join(dir, `${HASH_OTHER}.index.json`) },
      });
      // A different database claiming the same name, with a tree that also exists.
      makeDb(join(dir, `${HASH_LIVE}.index.db`), "local/foo", liveRoot);

      await runPrune();

      // The healthy entry keeps its own root; the rescue must not have overwritten it.
      expect(registry().repos["local/foo"]?.root).toBe(healthyRoot);
    } finally {
      rmSync(healthyRoot, { recursive: true, force: true });
    }
  });

  it("does not roll a healthy repo back to an older database for the same root", async () => {
    writeRegistry({
      "local/foo": {
        name: "local/foo",
        root: liveRoot,
        index_path: join(dir, `${HASH_DEAD}.index.json`),
      },
      "local/other": { name: "local/other", root: dir, index_path: join(dir, `${HASH_OTHER}.index.json`) },
    });
    makeDb(join(dir, `${HASH_LIVE}.index.db`), "local/foo", liveRoot);

    await runPrune();

    expect(registry().repos["local/foo"]?.index_path).toBe(join(dir, `${HASH_DEAD}.index.json`));
  });

  it("protects a database whose metadata is incomplete", async () => {
    const path = join(dir, `${HASH_LIVE}.index.db`);
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
    db.close();
    writeRegistry({
      "local/other": { name: "local/other", root: dir, index_path: join(dir, `${HASH_OTHER}.index.json`) },
    });

    await runPrune();

    expect(existsSync(path)).toBe(true);
  });

  it("still de-registers a dead entry nobody rescued", async () => {
    const deadDb = join(dir, `${HASH_DEAD}.index.db`);
    writeRegistry({
      "local/dead": { name: "local/dead", root: join(tmpdir(), "gone-for-good"), index_path: join(dir, `${HASH_DEAD}.index.json`) },
      "local/other": { name: "local/other", root: dir, index_path: join(dir, `${HASH_OTHER}.index.json`) },
    });
    makeDb(deadDb, "local/dead", join(tmpdir(), "gone-for-good"));
    const old = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(deadDb, old, old);

    const out = await runPrune();

    expect(out["stale_repos"]).toBe(1);
    expect(registry().repos["local/dead"]).toBeUndefined();
    expect(registry().repos["local/other"]).toBeDefined();
    expect(existsSync(deadDb)).toBe(true); // protected for the run that removed its registry row

    await runPrune();
    expect(existsSync(deadDb)).toBe(false);
  });
});
