// Seeding a linked worktree's index from its parent instead of parsing the tree.
//
// Measured on tgm-survey-platform: the parent index holds 14,891 files, a worktree holds 14,405,
// and they differ by eleven — 0.08%. End to end, the seeded path indexed a real worktree in
// **4,300 ms** (2,809 of them the copy) against **over ten minutes** for the full parse it replaces,
// and afterwards zero of its 237,900 symbol ids still named the parent.
//
// These use a REAL git repository and a REAL `git worktree add`, because every hazard here lives in
// that relationship: what `findWorkingTree` reports, what the id prefix looks like, and what git
// does and does not include in a diff. A mocked worktree would test the mock.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { parsePorcelainZ, seedWorktreeIndexFromParent } from "../../src/tools/index-tools/worktree-seed.js";
import { EXTRACTOR_VERSIONS } from "../../src/tools/index-shared.js";
import { resetConfigCache } from "../../src/config.js";
import { getRepoName } from "../../src/storage/registry.js";
import { canonicalPath } from "../../src/utils/worktree.js";
import { getNativeCore } from "../../src/native/index.js";
import { HAS_NODE_SQLITE } from "../helpers/node-sqlite.js";
import { HAS_OVERLAY_WRITES } from "../helpers/overlay-sqlite.js";

const itWithOverlay = HAS_OVERLAY_WRITES ? it : it.skip;

let dataDir: string;
let parentRoot: string;
let worktreeRoot: string;
let prevDataDir: string | undefined;

const git = (args: string[], cwd: string) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });

// Derived from the real namer, not hard-coded: getRepoName builds the name from the checkout
// basename, and a worktree gets the "@<worktree>" suffix. Guessing it would test the guess.
let PARENT_NAME: string;
let WT_NAME: string;
const PARENT_HASH = "aaaaaaaaaaaa";

/** A minimal but REAL index database, in the shape the seeder copies. */
function makeParentIndex(dbPath: string, symbolFiles: Array<[string, string]>): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE files (path TEXT PRIMARY KEY, language TEXT NOT NULL, symbol_count INTEGER NOT NULL,
                        last_modified INTEGER NOT NULL, mtime_ms INTEGER, stale INTEGER);
    CREATE TABLE symbols (id TEXT NOT NULL, file TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
                          start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, start_col INTEGER,
                          end_col INTEGER, start_byte INTEGER, end_byte INTEGER, signature TEXT,
                          docstring TEXT, source TEXT, parent TEXT, is_async INTEGER,
                          is_exported INTEGER, extras TEXT);
  `);
  const m = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
  m.run("repo", PARENT_NAME);
  m.run("root", parentRoot);
  m.run("schema_version", "2");
  m.run("extractor_version", JSON.stringify(EXTRACTOR_VERSIONS));
  const f = db.prepare("INSERT INTO files VALUES (?,?,?,?,?,?)");
  const s = db.prepare("INSERT INTO symbols (id,file,name,kind,start_line,end_line) VALUES (?,?,?,?,?,?)");
  for (const [path, name] of symbolFiles) {
    f.run(path, "typescript", 1, 0, 0, 0);
    s.run(`${PARENT_NAME}:${path}:${name}:1`, path, name, "function", 1, 2);
  }
  db.close();
}

function registry(repos: Record<string, unknown>): void {
  writeFileSync(join(dataDir, "registry.json"), JSON.stringify({ repos, updated_at: 1 }));
}

function readRegistry(): Record<string, { root?: string; last_git_commit?: string | null; symbol_count?: number }> {
  return JSON.parse(execFileSync("cat", [join(dataDir, "registry.json")], { encoding: "utf-8" })).repos;
}

/** Rows of the seeded index as every reader sees them: through the overlay's views. */
async function viewRows<T>(sql: string, dbName = "bbbbbbbbbbbb.index.db"): Promise<T[]> {
  const { loadSqliteCtor } = await import("../../src/storage/sqlite/runtime.js");
  const { attachOverlay } = await import("../../src/storage/sqlite/overlay.js");
  const Ctor = (await loadSqliteCtor())!;
  const path = join(dataDir, dbName);
  const db = new Ctor(path);
  try {
    attachOverlay(db, path);
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
}

function baseFilesPath(): string {
  return join(dataDir, baseFiles()[0]!);
}

function baseFiles(): string[] {
  return readdirSync(dataDir).filter((n) => /^base-[0-9a-f]{16}\.db$/.test(n));
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "codesift-seed-data-"));
  parentRoot = mkdtempSync(join(tmpdir(), "codesift-seed-parent-"));
  prevDataDir = process.env["CODESIFT_DATA_DIR"];
  process.env["CODESIFT_DATA_DIR"] = dataDir;
  resetConfigCache();

  git(["init", "-q", "-b", "main"], parentRoot);
  mkdirSync(join(parentRoot, "src"), { recursive: true });
  writeFileSync(join(parentRoot, "src", "a.ts"), "export function a() {}\n");
  git(["add", "-A"], parentRoot);
  git(["commit", "-q", "-m", "init"], parentRoot);

  worktreeRoot = join(parentRoot, "..", `codesift-seed-wt-${process.pid}`);
  git(["worktree", "add", "-q", "-b", "task", worktreeRoot], parentRoot);

  PARENT_NAME = getRepoName(parentRoot);
  WT_NAME = getRepoName(worktreeRoot);
});

afterEach(() => {
  try { git(["worktree", "remove", "--force", worktreeRoot], parentRoot); } catch { /* already gone */ }
  if (prevDataDir === undefined) delete process.env["CODESIFT_DATA_DIR"];
  else process.env["CODESIFT_DATA_DIR"] = prevDataDir;
  resetConfigCache();
  for (const d of [dataDir, parentRoot, worktreeRoot]) rmSync(d, { recursive: true, force: true });
});

const WT_INDEX = () => join(dataDir, "bbbbbbbbbbbb.index.json");

describe("seedWorktreeIndexFromParent", () => {
  // Bug it catches: the seed copying the donor's whole database again, or an overlay whose reads miss
  // the shared rows.
  itWithOverlay("seeds an overlay that reads the parent's rows through a shared base", async () => {
    writeFileSync(join(worktreeRoot, "src", "PARENT_NAME_MARKER-helpers.ts"), "export function helper() {}\n");
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [
      ["src/a.ts", "a"],
      ["src/PARENT_NAME_MARKER-helpers.ts", "helper"],
    ]);
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot,
        index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: git(["rev-parse", "HEAD"], parentRoot).trim(),
      },
    });

    const result = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

    expect(result.seeded).toBe(true);
    expect(result.files).toBe(2);
    expect(result.symbols).toBe(2);
    // Shared rows keep the repository's prefix: rewriting ids in the view stops SQLite merging the
    // two halves in rowid order (overlay.ts). The worktree's own rows carry its name.
    const ids = (await viewRows<{ id: string }>("SELECT id FROM symbols ORDER BY id")).map((r) => r.id);
    expect(ids).toEqual([
      `${PARENT_NAME}:src/PARENT_NAME_MARKER-helpers.ts:helper:1`,
      `${PARENT_NAME}:src/a.ts:a:1`,
    ]);
    const meta = Object.fromEntries(
      (await viewRows<{ key: string; value: string }>("SELECT key, value FROM meta")).map((r) => [r.key, r.value]),
    );
    expect(meta["repo"]).toBe(WT_NAME);
    expect(meta["root"]).toBe(worktreeRoot);
    const own = new DatabaseSync(`file:${join(dataDir, "bbbbbbbbbbbb.index.db")}?mode=ro`, { open: true });
    const ownRows = (own.prepare("SELECT COUNT(*) AS n FROM symbols").get() as { n: number }).n;
    own.close();
    expect(ownRows).toBe(0);
    expect(baseFiles()).toHaveLength(1);
  });

  // Bug it catches: each worktree of one commit taking its own snapshot of the donor — the disk cost
  // the overlay exists to remove, merely moved into base files.
  itWithOverlay("gives a second worktree of the same commit the same base", async () => {
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"]]);
    const head = git(["rev-parse", "HEAD"], parentRoot).trim();
    registry({
      [PARENT_NAME]: { name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`), last_git_commit: head },
    });
    await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());
    const second = join(parentRoot, "..", `codesift-seed-wt2-${process.pid}`);
    git(["worktree", "add", "-q", "-b", "task2", second], parentRoot);
    try {
      const result = await seedWorktreeIndexFromParent(second, getRepoName(second), join(dataDir, "dddddddddddd.index.json"));
      expect(result.seeded).toBe(true);
      expect(baseFiles()).toHaveLength(1);
      expect((await viewRows<{ name: string }>("SELECT name FROM symbols", "dddddddddddd.index.db")).map((r) => r.name)).toEqual(["a"]);
    } finally {
      try { git(["worktree", "remove", "--force", second], parentRoot); } catch { /* already gone */ }
      rmSync(second, { recursive: true, force: true });
    }
  });

  // Bug it catches: a base reused after its donor cleaned up, with the donor's then-uncommitted
  // content still in it and nothing left to say so — the worktree would search a version of a file
  // that exists in no checkout.
  itWithOverlay("revisits the files the base's donor had uncommitted, even after the donor committed nothing", async () => {
    const head = git(["rev-parse", "HEAD"], parentRoot).trim();
    // The parent's index was taken while src/a.ts held uncommitted work.
    writeFileSync(join(parentRoot, "src", "a.ts"), "export function draft() {}\n");
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "draft"]]);
    registry({
      [PARENT_NAME]: { name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`), last_git_commit: head },
    });
    await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());
    git(["checkout", "--", "src/a.ts"], parentRoot);

    const second = join(parentRoot, "..", `codesift-seed-wt3-${process.pid}`);
    git(["worktree", "add", "-q", "-b", "task3", second], parentRoot);
    try {
      const name = getRepoName(second);
      const seed = await seedWorktreeIndexFromParent(second, name, join(dataDir, "eeeeeeeeeeee.index.json"));
      expect(seed.revisit).toContain("src/a.ts");
      const { catchUpSeededWorktree } = await import("../../src/tools/index-tools/worktree-seed.js");
      const caught = await catchUpSeededWorktree(second, name, seed.seeded_at_commit ?? null, seed.files, seed.donor_root, seed.revisit);
      expect(caught.caught_up).toBe(true);
      const names = (await viewRows<{ name: string }>("SELECT name FROM symbols WHERE file = 'src/a.ts'", "eeeeeeeeeeee.index.db"))
        .map((r) => r.name);
      expect(names).toEqual(["a"]);
    } finally {
      try { git(["worktree", "remove", "--force", second], parentRoot); } catch { /* already gone */ }
      rmSync(second, { recursive: true, force: true });
    }
  });

  // Bug it catches: a seed from a sibling overlay that drops the sibling's own changes, or leaves them
  // under the sibling's name.
  itWithOverlay("copies a sibling overlay's changes under the new worktree's name", async () => {
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"]]);
    const parentHead = git(["rev-parse", "HEAD"], parentRoot).trim();
    registry({
      [PARENT_NAME]: { name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`), last_git_commit: parentHead },
    });
    writeFileSync(join(worktreeRoot, "src", "b.ts"), "export function b() {}\n");
    git(["add", "-A"], worktreeRoot);
    git(["commit", "-q", "-m", "b"], worktreeRoot);
    const seed = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());
    const { catchUpSeededWorktree } = await import("../../src/tools/index-tools/worktree-seed.js");
    const caught = await catchUpSeededWorktree(worktreeRoot, WT_NAME, seed.seeded_at_commit ?? null, seed.files, seed.donor_root, seed.revisit);
    expect(caught.caught_up).toBe(true);

    const second = join(parentRoot, "..", `codesift-seed-wt4-${process.pid}`);
    git(["worktree", "add", "-q", "-b", "task4", second, "task"], parentRoot);
    try {
      const name = getRepoName(second);
      const result = await seedWorktreeIndexFromParent(second, name, join(dataDir, "ffffffffffff.index.json"));
      expect(result.parent_repo).toBe(WT_NAME);
      expect(baseFiles()).toHaveLength(1);
      const ids = (await viewRows<{ id: string }>("SELECT id FROM symbols WHERE file = 'src/b.ts'", "ffffffffffff.index.db"))
        .map((r) => r.id);
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.every((id) => id.startsWith(`${name}:`))).toBe(true);
      expect(statSync(join(dataDir, "ffffffffffff.index.db")).size).toBeLessThan(statSync(baseFilesPath()).size * 4);
    } finally {
      try { git(["worktree", "remove", "--force", second], parentRoot); } catch { /* already gone */ }
      rmSync(second, { recursive: true, force: true });
    }
  });

  // Bug it catches: a donor's gitignored files reaching every worktree seeded from it. No git diff or
  // status names them, so the catch-up never removed them: 75% of an rdesigner worktree's index
  // described files that were not on its disk (2026-12-24).
  itWithOverlay("drops donor files this tree neither has nor tracks, from the base and from a sibling's own rows", async () => {
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"], ["scratch/copy.ts", "copy"], ["scratch/dir.ts", "dir"]]);
    mkdirSync(join(worktreeRoot, "scratch", "dir.ts"), { recursive: true });
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: git(["rev-parse", "HEAD"], parentRoot).trim(),
      },
    });

    const first = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

    expect(first).toMatchObject({ seeded: true, files: 1, symbols: 1, pruned: 2 });
    expect(await viewRows("SELECT file FROM symbols")).toEqual([{ file: "src/a.ts" }]);

    // A commit of its own makes the first worktree the second one's donor.
    // Its own file name: indexFile remembers path + content per process, and other tests here reuse the path.
    writeFileSync(join(worktreeRoot, "src", "kept.ts"), "export function kept() {}\n");
    git(["add", "-A"], worktreeRoot);
    git(["commit", "-q", "-m", "kept"], worktreeRoot);
    // Untracked, so the catch-up indexes it into this worktree's own rows.
    writeFileSync(join(worktreeRoot, "src", "own.ts"), "export function own() {}\n");
    const { catchUpSeededWorktree } = await import("../../src/tools/index-tools/worktree-seed.js");
    await catchUpSeededWorktree(worktreeRoot, WT_NAME, first.seeded_at_commit ?? null, first.files, first.donor_root, first.revisit);
    const second = join(parentRoot, "..", `codesift-seed-wt5-${process.pid}`);
    git(["worktree", "add", "-q", "-b", "task5", second, "task"], parentRoot);
    try {
      const result = await seedWorktreeIndexFromParent(second, getRepoName(second), join(dataDir, "abababababab.index.json"));
      expect(result).toMatchObject({ seeded: true, parent_repo: WT_NAME, files: 2, pruned: 1 });
      expect(await viewRows("SELECT DISTINCT file FROM symbols ORDER BY file", "abababababab.index.db"))
        .toEqual([{ file: "src/a.ts" }, { file: "src/kept.ts" }]);
    } finally {
      try { git(["worktree", "remove", "--force", second], parentRoot); } catch { /* already gone */ }
      rmSync(second, { recursive: true, force: true });
    }
  });

  // Bug it catches: an index built during `git worktree add` losing every file not checked out yet; no
  // later diff would bring them back.
  itWithOverlay("keeps a tracked file that is not on disk yet", async () => {
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"]]);
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: git(["rev-parse", "HEAD"], parentRoot).trim(),
      },
    });
    rmSync(join(worktreeRoot, "src", "a.ts"));
    // git publishes the new worktree's index only once the checkout is done.
    rmSync(git(["rev-parse", "--path-format=absolute", "--git-path", "index"], worktreeRoot).trim());

    expect(await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX())).toMatchObject({ seeded: true, files: 1 });
  });

  // Bug it catches: a failed listing read as "nothing is tracked", which would drop every file not on disk.
  itWithOverlay("drops nothing when git cannot list the tracked files", async () => {
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"], ["scratch/copy.ts", "copy"]]);
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: git(["rev-parse", "HEAD"], parentRoot).trim(),
      },
    });
    writeFileSync(git(["rev-parse", "--path-format=absolute", "--git-path", "index"], worktreeRoot).trim(), "not an index");

    const result = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

    expect(result).toMatchObject({ seeded: true, files: 2 });
    expect(result.pruned).toBeUndefined();
  });

  // Bug it catches: after an upgrade that bumps an extractor, a new worktree copying an index of the old
  // version. index_folder reported success and every tool then refused the index as stale.
  itWithOverlay("does not seed from an index of an older extractor, nor from the base taken of it", async () => {
    const parentDb = join(dataDir, `${PARENT_HASH}.index.db`);
    const stamp = (versions: Record<string, string>) => {
      const db = new DatabaseSync(parentDb);
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('extractor_version', ?)").run(JSON.stringify(versions));
      db.close();
    };
    const seedAgain = async () => {
      rmSync(join(dataDir, "bbbbbbbbbbbb.index.db"), { force: true });
      return seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());
    };
    makeParentIndex(parentDb, [["src/a.ts", "a"]]);
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: git(["rev-parse", "HEAD"], parentRoot).trim(),
      },
    });
    // The base this index left behind before the upgrade.
    const { baseForDonor } = await import("../../src/tools/index-tools/worktree-overlay.js");
    stamp({ ...EXTRACTOR_VERSIONS, typescript: "0.0.1" });
    await baseForDonor(
      parentDb,
      { name: PARENT_NAME, root: parentRoot, commit: git(["rev-parse", "HEAD"], parentRoot).trim() },
      PARENT_NAME,
      dataDir,
    );

    expect(await seedAgain()).toMatchObject({ seeded: false, reason: expect.stringContaining("another extractor version") });

    // The parent is re-extracted at the same commit.
    stamp({ ...EXTRACTOR_VERSIONS });
    expect(await seedAgain()).toMatchObject({ seeded: true, files: 1 });
    const [row] = await viewRows<{ value: string }>("SELECT value FROM meta WHERE key = 'extractor_version'");
    expect(JSON.parse(row!.value)).toEqual({ ...EXTRACTOR_VERSIONS });
  });

  // Bug it catches: after an upgrade the only current index is a scoped one of a few files. Copied, it would
  // pass for the whole tree, since the catch-up adds only what differs between the two commits.
  itWithOverlay.each(["sibling", "parent", "only index"])("does not seed from a scoped %s when no full index is current", async (scoped) => {
    for (const name of ["b", "c", "d"]) writeFileSync(join(parentRoot, "src", `${name}.ts`), `export const ${name} = 1;\n`);
    git(["add", "-A"], parentRoot);
    git(["commit", "-q", "-m", "more"], parentRoot);
    git(["merge", "-q", "--ff-only", "main"], worktreeRoot);
    const commit = git(["rev-parse", "HEAD"], parentRoot).trim();
    const parentDb = join(dataDir, `${PARENT_HASH}.index.db`);
    makeParentIndex(parentDb, [["src/a.ts", "a"], ["src/b.ts", "b"], ["src/c.ts", "c"], ["src/d.ts", "d"]]);
    const db = new DatabaseSync(parentDb);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'extractor_version'")
      .run(JSON.stringify({ ...EXTRACTOR_VERSIONS, typescript: "0.0.1" }));
    db.close();
    makeParentIndex(join(dataDir, "cccccccccccc.index.db"), [["src/a.ts", "a"]]);
    const full = { root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`), last_git_commit: commit, file_count: 4 };
    const partial = { root: parentRoot, index_path: join(dataDir, "cccccccccccc.index.json"), last_git_commit: commit, file_count: 1 };
    const sibling = `${PARENT_NAME}@sibling`;
    registry({
      [PARENT_NAME]: { name: PARENT_NAME, ...(scoped === "sibling" ? full : partial) },
      ...(scoped === "only index" ? {} : { [sibling]: { name: sibling, ...(scoped === "parent" ? full : partial) } }),
    });

    expect((await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX())).seeded).toBe(false);
  });

  itWithOverlay("records the PARENT's commit, not the worktree's HEAD", async () => {
    const parentCommit = git(["rev-parse", "HEAD"], parentRoot).trim();
    // Move the worktree on, so the two commits genuinely differ.
    writeFileSync(join(worktreeRoot, "src", "b.ts"), "export function b() {}\n");
    git(["add", "-A"], worktreeRoot);
    git(["commit", "-q", "-m", "work"], worktreeRoot);
    expect(git(["rev-parse", "HEAD"], worktreeRoot).trim()).not.toBe(parentCommit);

    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"]]);
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot,
        index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: parentCommit,
      },
    });

    const result = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

    expect(result.seeded).toBe(true);
    // The copied content describes the parent at that commit. Recording the worktree's HEAD would
    // make every later diff start from a state the index does not match — and silently miss the
    // very files this worktree exists to change.
    expect(result.seeded_at_commit).toBe(parentCommit);
    expect(readRegistry()[WT_NAME]?.last_git_commit).toBe(parentCommit);
  });

  it("declines when the parent is not indexed", async () => {
    registry({});
    const result = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

    expect(result.seeded).toBe(false);
    expect(result.reason).toMatch(/not indexed/);
    expect(existsSync(join(dataDir, "bbbbbbbbbbbb.index.db"))).toBe(false);
  });

  it("declines for a directory that is not a linked worktree", async () => {
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"]]);
    registry({
      [PARENT_NAME]: { name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`) },
    });

    // The parent checkout itself is a working tree, but not a LINKED one.
    const result = await seedWorktreeIndexFromParent(parentRoot, PARENT_NAME, WT_INDEX());

    expect(result.seeded).toBe(false);
    expect(result.reason).toMatch(/not a linked worktree/);
  });

  it("declines when the registry entry describes a different directory", async () => {
    // The name resolves, but to some other tree — copying that index would produce exactly the
    // "confidently describes the wrong repo" state this feature exists to end.
    const elsewhere = mkdtempSync(join(tmpdir(), "codesift-elsewhere-"));
    try {
      makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"]]);
      registry({
        [PARENT_NAME]: { name: PARENT_NAME, root: elsewhere, index_path: join(dataDir, `${PARENT_HASH}.index.json`) },
      });

      const result = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

      expect(result.seeded).toBe(false);
      expect(result.reason).toMatch(/points at/);
      expect(existsSync(join(dataDir, "bbbbbbbbbbbb.index.db"))).toBe(false);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("refuses a worktree that has been DELETED, without copying anything first", async () => {
    // Measured 2026-08-30 on the live daemon: three worktrees of tgm-survey-platform were each
    // copied for 42 SECONDS (15,422 files, 243,870 symbols) and the result thrown away, because the
    // catch-up check ran afterwards. All three had been created by an agent and deleted while
    // indexing was running. The caller then fell back to a FULL index — which is what blew through
    // an agent's 120 s ceiling. The check has to happen before the copy, not after it.
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"]]);
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot,
        index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: git(["rev-parse", "HEAD"], parentRoot).trim(),
      },
    });
    rmSync(worktreeRoot, { recursive: true, force: true });

    const result = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

    expect(result.seeded).toBe(false);
    // The wording is the point: "not a git checkout" sent a reader looking for a git fault that did
    // not exist. A vanished tree and a broken checkout need different answers.
    expect(result.reason).toContain("gone");
    expect(existsSync(join(dataDir, "bbbbbbbbbbbb.index.db"))).toBe(false);
  });

  it("refuses a tree git cannot answer for, before copying", async () => {
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"]]);
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot,
        index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: git(["rev-parse", "HEAD"], parentRoot).trim(),
      },
    });
    // Break the gitdir link the worktree needs for `git rev-parse` to answer, keeping the directory
    // itself in place — this is the "not a git checkout" case, distinct from a vanished tree.
    writeFileSync(join(worktreeRoot, ".git"), "gitdir: /nowhere/that/exists\n");

    const result = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

    expect(result.seeded).toBe(false);
    expect(existsSync(join(dataDir, "bbbbbbbbbbbb.index.db"))).toBe(false);
  });

  // Bugs it catches: the donor's untracked files staying searchable here, since its index holds its
  // working tree and no commit diff mentions them; and those files, already left out of the copy, still
  // counting against the catch-up ceiling (100 for a tree this small), so the copy was thrown away.
  itWithOverlay("drops the donor's untracked files, and keeps the copy however many there were", async () => {
    const ghosts = Array.from({ length: 101 }, (_, i) => `src/ghost${i}.ts`);
    for (const ghost of ghosts) writeFileSync(join(parentRoot, ghost), "export function ghost() {}\n");
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"], ...ghosts.map((g): [string, string] => [g, "ghost"])]);
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot,
        index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: git(["rev-parse", "HEAD"], parentRoot).trim(),
      },
    });

    const seed = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());
    expect(seed.seeded).toBe(true);
    expect(seed.donor_root).toBe(parentRoot);

    const { catchUpSeededWorktree } = await import("../../src/tools/index-tools/worktree-seed.js");
    const caught = await catchUpSeededWorktree(
      worktreeRoot, WT_NAME, seed.seeded_at_commit ?? null, seed.files, seed.donor_root, seed.revisit,
    );

    expect(caught).toMatchObject({ caught_up: true, changed_total: 0 });
    const files = (await viewRows<{ file: string }>("SELECT DISTINCT file FROM symbols ORDER BY file")).map((r) => r.file);
    expect(files).toEqual(["src/a.ts"]);
  });

  // Bug it catches: the catch-up skipping a removal it does have to make. The seed keeps a tracked file
  // that is missing on disk, so only the catch-up can drop one deleted here and not committed.
  itWithOverlay("drops a tracked file deleted in this tree", async () => {
    writeFileSync(join(parentRoot, "src", "gone.ts"), "export function gone() {}\n");
    git(["add", "-A"], parentRoot);
    git(["commit", "-q", "-m", "gone"], parentRoot);
    git(["merge", "-q", "--ff-only", "main"], worktreeRoot);
    rmSync(join(worktreeRoot, "src", "gone.ts"));
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"], ["src/gone.ts", "gone"]]);
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot,
        index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: git(["rev-parse", "HEAD"], parentRoot).trim(),
      },
    });

    const seed = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());
    expect(seed.files).toBe(2);
    const { catchUpSeededWorktree } = await import("../../src/tools/index-tools/worktree-seed.js");
    const caught = await catchUpSeededWorktree(
      worktreeRoot, WT_NAME, seed.seeded_at_commit ?? null, seed.files, seed.donor_root, seed.revisit,
    );

    expect(caught).toMatchObject({ caught_up: true, removed: 1 });
    expect(await viewRows("SELECT file FROM symbols")).toEqual([{ file: "src/a.ts" }]);
  });

  // Bug: without -z git QUOTES a path holding a space or a non-ASCII byte, so the donor's untracked
  // file matched nothing in this tree and its symbols stayed in the seeded index.
  itWithOverlay("drops a donor file whose name git would quote", async () => {
    const ghost = "src/ghost file é.ts";
    writeFileSync(join(parentRoot, ghost), "export function ghost() {}\n");
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"], [ghost, "ghost"]]);
    registry({
      [PARENT_NAME]: {
        name: PARENT_NAME, root: parentRoot,
        index_path: join(dataDir, `${PARENT_HASH}.index.json`),
        last_git_commit: git(["rev-parse", "HEAD"], parentRoot).trim(),
      },
    });

    const seed = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());
    const { catchUpSeededWorktree } = await import("../../src/tools/index-tools/worktree-seed.js");
    await catchUpSeededWorktree(worktreeRoot, WT_NAME, seed.seeded_at_commit ?? null, seed.files, seed.donor_root);

    const files = (await viewRows<{ file: string }>("SELECT DISTINCT file FROM symbols ORDER BY file")).map((r) => r.file);
    expect(files).toEqual(["src/a.ts"]);
  });

  itWithOverlay("takes vectors from the nearest checkout that HAS them when the index donor has none", async () => {
    // Measured 2026-10-12: a fresh develop worktree seeded its index from a sibling 0 commits back
    // with no vectors, while one 60 commits back held all 462,980 — and got no vectors at all.
    const prevProvider = process.env["CODESIFT_EMBEDDING_PROVIDER"];
    const prevModel = process.env["CODESIFT_OLLAMA_MODEL"];
    process.env["CODESIFT_EMBEDDING_PROVIDER"] = "ollama";
    // The donor's vectors are embeddinggemma's; only a donor of the configured model is cloned.
    process.env["CODESIFT_OLLAMA_MODEL"] = "embeddinggemma";
    resetConfigCache();
    try {
      const head = git(["rev-parse", "HEAD"], parentRoot).trim();
      makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"]]);
      const other = join(dataDir, "cccccccccccc.index.json");
      writeFileSync(other.replace(".index.json", ".embeddings.ndjson"), JSON.stringify({ id: "local/other:src/a.ts:a:1", vec: [1, 0] }) + "\n");
      writeFileSync(other.replace(".index.json", ".embeddings.meta.json"), JSON.stringify({
        model: "embeddinggemma", provider: "ollama", dimensions: 2, symbol_count: 1, updated_at: 1,
      }));
      registry({
        [PARENT_NAME]: { name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`), last_git_commit: head },
        // Counts are how a donor shows its vectors cover its index; an entry without them donates nothing.
        "local/other": { name: "local/other", root: join(dataDir, "other"), index_path: other, last_git_commit: head, symbol_count: 1, file_count: 1 },
      });

      const result = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

      expect(result.seeded).toBe(true);
      // Either cloned, or — on a filesystem without copy-on-write — declined for THAT reason, not
      // because the index donor had none.
      if (result.embeddings && "vectors" in result.embeddings) expect(result.embeddings.vectors).toBe(1);
      else expect(result.embeddings).toEqual({ skipped: expect.stringMatching(/cannot clone/) });
    } finally {
      if (prevProvider === undefined) delete process.env["CODESIFT_EMBEDDING_PROVIDER"];
      else process.env["CODESIFT_EMBEDDING_PROVIDER"] = prevProvider;
      if (prevModel === undefined) delete process.env["CODESIFT_OLLAMA_MODEL"];
      else process.env["CODESIFT_OLLAMA_MODEL"] = prevModel;
      resetConfigCache();
    }
  });

  itWithOverlay("leaves no half-copied database when the parent index is empty", async () => {
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), []);
    registry({
      [PARENT_NAME]: { name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`) },
    });

    const result = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

    expect(result.seeded).toBe(false);
    expect(result.reason).toMatch(/empty/);
    expect(existsSync(join(dataDir, "bbbbbbbbbbbb.index.db"))).toBe(false);
    expect(existsSync(`${join(dataDir, "bbbbbbbbbbbb.index.db")}.seeding.${process.pid}`)).toBe(false);
  });

  // Bug it catches: a seed on a SQLite that refuses `main.` in a TEMP trigger (3.51, Node 22)
  // writing an overlay no write can reach, or failing with "qualified table names are not allowed".
  it.runIf(HAS_NODE_SQLITE && !HAS_OVERLAY_WRITES)("declines on a SQLite that cannot write through an overlay", async () => {
    makeParentIndex(join(dataDir, `${PARENT_HASH}.index.db`), [["src/a.ts", "a"]]);
    registry({
      [PARENT_NAME]: { name: PARENT_NAME, root: parentRoot, index_path: join(dataDir, `${PARENT_HASH}.index.json`) },
    });

    const result = await seedWorktreeIndexFromParent(worktreeRoot, WT_NAME, WT_INDEX());

    expect(result).toEqual({ seeded: false, reason: expect.stringMatching(/cannot write through an overlay/) });
    expect(existsSync(join(dataDir, "bbbbbbbbbbbb.index.db"))).toBe(false);
  });
});

/**
 * A subdirectory of a linked worktree used to become its own repo, named after the basename:
 * `local/src`, `local/apps`, `local/lib`. Two consequences, both measured on this repo:
 *
 *  - the name collides across every checkout on the machine, and each call adds a registry entry
 *    that outlives the tree (the accumulation that once left 1,585 of 1,895 entries pointing at
 *    directories that no longer exist);
 *  - the parent lookup keys off the WORKTREE ROOT, so a subdirectory missed the seed entirely and
 *    fell through to a full parse — 12.0s against 2.0s for the same content.
 *
 * Redirecting beats refusing: the caller wanted their tree indexed, and the worktree root is a
 * superset of the subdirectory, so nothing they asked for is lost.
 */
describe("indexing a subdirectory of a linked worktree", () => {
  it("resolves to the worktree root, not a basename-named repo", async () => {
    const { indexFolder } = await import("../../src/tools/index-tools/folder-indexer.js");

    const base = mkdtempSync(join(tmpdir(), "cs-subdir-"));
    const parent = join(base, "proj");
    mkdirSync(join(parent, "src"), { recursive: true });
    writeFileSync(join(parent, "src", "a.ts"), "export function alpha(): void {}\n");
    git(["init", "-q", "-b", "main"], base);
    git(["init", "-q", "-b", "main"], parent);
    git(["config", "user.email", "t@t"], parent);
    git(["config", "user.name", "t"], parent);
    git(["add", "-A"], parent);
    git(["commit", "-qm", "init"], parent);

    const wt = join(base, "wt");
    git(["worktree", "add", "-q", "-b", "task", wt], parent);

    try {
      const result = await indexFolder(join(wt, "src"), { watch: false });

      // The name is the worktree's, so it groups under the parent and cannot collide with any
      // other repo's `src/`.
      expect(result.repo).toBe(getRepoName(wt));
      expect(result.repo).not.toMatch(/\/src$/);
      // Indexed the tree, not the subdirectory. Compared CANONICALLY: findWorkingTree resolves
      // symlinks, and on macOS the temp dir lives under /var -> /private/var, so the raw strings
      // differ while naming the same directory — the same trap the seed itself documents.
      expect(canonicalPath(result.root)).toBe(canonicalPath(wt));
      // Never silent: the caller asked for a different directory than the one indexed.
      expect(canonicalPath((result as { redirected_from?: string }).redirected_from ?? "")).toBe(
        canonicalPath(join(wt, "src")),
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 60_000);

  it("leaves a subdirectory of an ORDINARY checkout alone", async () => {
    // Someone indexing `~/DEV/monorepo/packages/foo` may mean exactly that. Widening it to the
    // whole monorepo would be a surprise, not a fix — the redirect is for linked worktrees only.
    const { indexFolder } = await import("../../src/tools/index-tools/folder-indexer.js");

    const base = mkdtempSync(join(tmpdir(), "cs-plain-"));
    mkdirSync(join(base, "packages", "foo"), { recursive: true });
    writeFileSync(join(base, "packages", "foo", "b.ts"), "export function beta(): void {}\n");
    git(["init", "-q", "-b", "main"], base);
    git(["config", "user.email", "t@t"], base);
    git(["config", "user.name", "t"], base);
    git(["add", "-A"], base);
    git(["commit", "-qm", "init"], base);

    try {
      const result = await indexFolder(join(base, "packages", "foo"), { watch: false });
      expect(result.root).toBe(join(base, "packages", "foo"));
      expect((result as { redirected_from?: string }).redirected_from).toBeUndefined();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("parsePorcelainZ", () => {
  // Bug it catches: a rename read as one path "old -> new", so the old path never left the index.
  it.each([
    ["an untracked file with a space", "?? src/a b.ts\0", [{ code: "??", path: "src/a b.ts" }]],
    ["a rename, source after target", "R  src/new.ts\0src/old.ts\0", [{ code: "R ", path: "src/new.ts", from: "src/old.ts" }]],
    ["a deletion", " D src/gone.ts\0", [{ code: " D", path: "src/gone.ts" }]],
    ["a copy, source after target", "C  src/copy.ts\0src/orig.ts\0", [{ code: "C ", path: "src/copy.ts", from: "src/orig.ts" }]],
    ["a nested checkout directory", "?? .worktrees/x/\0", []],
    ["no output", "", []],
  ])("parses %s", (_case, output, expected) => {
    expect(parsePorcelainZ(output)).toEqual(expected);
  });
});

describe("the text index of a seeded worktree", () => {
  const WEIGHTS = { name: 3, signature: 1, docstring: 1.5, body: 1, comments: 0.5 };
  const itWithNative = HAS_OVERLAY_WRITES && getNativeCore("bm25") ? it : it.skip;

  // Bugs it catches: the first search in every new worktree building the text index from all symbols
  // (174 s on rdesigner), and a reused one that still answers with the donor's files or misses this tree's.
  itWithNative("comes from the donor and answers like one built here", async () => {
    const { indexFolder } = await import("../../src/tools/index-tools/folder-indexer.js");
    const { getBM25Index, openStoreBackedBM25 } = await import("../../src/tools/index-tools/registry.js");
    const { searchBM25Async, isNativeBM25 } = await import("../../src/search/bm25.js");
    const { nativeBm25PathFor, saveNativeBM25 } = await import("../../src/search/bm25-native-store.js");
    const { loadIndexSummary, getIndexPath } = await import("../../src/storage/index-store.js");
    const write = (root: string, name: string, fn: string) =>
      writeFileSync(join(root, "src", `${name}.ts`), `export function ${fn}() { return shared; }\n`);

    for (const name of ["edited", "deleted", "kept", "other"]) write(parentRoot, name, `${name}Original`);
    git(["add", "-A"], parentRoot);
    git(["commit", "-q", "-m", "files"], parentRoot);
    write(parentRoot, "untracked", "untrackedInDonor");
    await indexFolder(parentRoot, { watch: false });
    const donor = await getBM25Index(PARENT_NAME);
    if (!donor || !isNativeBM25(donor)) throw new Error("expected a native index");
    const donorPath = getIndexPath(dataDir, canonicalPath(parentRoot));
    await saveNativeBM25(donor, donorPath, (await loadIndexSummary(donorPath))!);

    git(["merge", "-q", "--ff-only", "main"], worktreeRoot);
    write(worktreeRoot, "edited", "editedHere");
    write(worktreeRoot, "added", "addedHere");
    rmSync(join(worktreeRoot, "src", "deleted.ts"));
    const result = await indexFolder(worktreeRoot, { watch: false });
    expect(result.seeded_from).toBe(PARENT_NAME);

    const indexPath = getIndexPath(dataDir, canonicalPath(worktreeRoot));
    const answers = async () => {
      const index = (await openStoreBackedBM25(getNativeCore("bm25")!, WT_NAME, indexPath))!;
      const hits = await searchBM25Async(index, "shared original here donor", 50, WEIGHTS);
      return hits.map((h) => `${h.symbol.name} ${h.score.toFixed(9)}`).sort();
    };
    expect(existsSync(nativeBm25PathFor(indexPath))).toBe(true);
    const reused = await answers();
    rmSync(nativeBm25PathFor(indexPath));
    expect(reused).toEqual(await answers());
    expect(reused.map((r) => r.split(" ")[0])).toEqual(["addedHere", "editedHere", "keptOriginal", "otherOriginal"]);
  });

  // Bug it catches: a failed reuse ending the preparation, so the first search builds the index after all.
  itWithNative("is built when reusing the donor's fails", async () => {
    const { indexFolder } = await import("../../src/tools/index-tools/folder-indexer.js");
    const { getBM25Index } = await import("../../src/tools/index-tools/registry.js");
    const { isNativeBM25 } = await import("../../src/search/bm25.js");
    const { saveNativeBM25 } = await import("../../src/search/bm25-native-store.js");
    const { loadIndexSummary, getIndexPath } = await import("../../src/storage/index-store.js");
    const { seedTextIndex } = await import("../../src/tools/index-tools/worktree-seed-bm25.js");
    await indexFolder(parentRoot, { watch: false });
    const indexPath = getIndexPath(dataDir, canonicalPath(parentRoot));
    const seeded = (await loadIndexSummary(indexPath))!;
    const donor = await getBM25Index(PARENT_NAME);
    if (!donor || !isNativeBM25(donor)) throw new Error("expected a native index");
    await saveNativeBM25(donor, indexPath, seeded);

    // A plain index has no overlay tables, so asking for its own files throws.
    const prepare = (buildIfMissing: boolean) =>
      seedTextIndex({ repo: PARENT_NAME, indexPath, donorIndexPath: indexPath, seeded, buildIfMissing });
    expect(await prepare(false)).toBe("none");
    expect(await prepare(true)).toBe("built");
  });
});
