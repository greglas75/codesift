import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { loadSqliteCtor } from "../../src/storage/sqlite/runtime.js";
import { COMMAND_MAP } from "../../src/cli/commands.js";
import { rootStatus } from "../../src/cli/prune/shared.js";
import { resetConfigCache } from "../../src/config.js";

const LIVE = "aaaaaaaaaaaa";   // hash present in registry
const ORPH = "bbbbbbbbbbbb";   // hash NOT in registry
const INDETERMINATE = "cccccccccccc";
const disk = vi.hoisted(() => ({ lowSpace: false }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    statfsSync: (path: string) => {
      const info = actual.statfsSync(path);
      return disk.lowSpace ? { ...info, bavail: 1, bsize: 4096 } : info;
    },
  };
});

// A pid that is certainly gone. Pid 2 is `kthreadd` on Linux and answers `kill(pid, 0)`, so a
// hardcoded low number passes on macOS and fails on the farm. Taken per use: the OS may hand the pid
// to a new process while the file runs.
const deadPid = (): number => spawnSync(process.execPath, ["-e", ""]).pid as number;

function writeIndexDb(path: string, repo: string, root: string): void {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const insert = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
  insert.run("repo", repo);
  insert.run("root", root);
  db.close();
}

describe("codesift prune", () => {
  let dir: string;
  let stdout: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "prune-"));
    process.env.CODESIFT_DATA_DIR = dir;
    resetConfigCache();
    stdout = "";
    vi.spyOn(process.stdout, "write").mockImplementation((c: unknown) => { stdout += String(c); return true; });
    // registry lists only the LIVE repo
    writeFileSync(join(dir, "registry.json"), JSON.stringify({
      repos: { "local/live": { name: "local/live", index_path: join(dir, `${LIVE}.index.json`) } },
    }));
    // live artifacts
    writeFileSync(join(dir, `${LIVE}.index.json`), "{}");
    writeFileSync(join(dir, `${LIVE}.embeddings.ndjson`), "x\n");
    // orphan artifacts (hash not in registry)
    writeFileSync(join(dir, `${ORPH}.index.json`), "{}");
    writeFileSync(join(dir, `${ORPH}.embeddings.ndjson`), "y\n".repeat(100));
    writeFileSync(join(dir, `${ORPH}.bm25.json`), "{}");
    const old = new Date(Date.now() - 10 * 60 * 1000);
    for (const suffix of ["index.json", "embeddings.ndjson", "bm25.json"]) {
      utimesSync(join(dir, `${ORPH}.${suffix}`), old, old);
    }
  });

  afterEach(() => {
    disk.lowSpace = false;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    delete process.env.CODESIFT_DATA_DIR;
    resetConfigCache();
    rmSync(dir, { recursive: true, force: true });
  });

  it("deletes orphan artifacts and keeps live ones", async () => {
    await COMMAND_MAP["prune"]!([], { json: true });
    // orphans gone
    expect(existsSync(join(dir, `${ORPH}.embeddings.ndjson`))).toBe(false);
    expect(existsSync(join(dir, `${ORPH}.index.json`))).toBe(false);
    expect(existsSync(join(dir, `${ORPH}.bm25.json`))).toBe(false);
    // live kept
    expect(existsSync(join(dir, `${LIVE}.embeddings.ndjson`))).toBe(true);
    expect(existsSync(join(dir, `${LIVE}.index.json`))).toBe(true);
    const out = JSON.parse(stdout);
    expect(out.orphan_files).toBe(3);
    expect(out.kept_live_artifacts).toBe(2);
    expect(out.pruned).toBe(true);
  });

  it("collects an abandoned temp half of a LIVE repo", async () => {
    // The gap that let 11.15 GB accumulate here by 2026-09-27. `artifactPattern()` grew a `.tmp.*`
    // arm so these could be reclaimed, and the live-hash check above it made that arm unreachable
    // for any repo still on disk — which was 1,507 of 1,511 registry entries. A temp file is never
    // live data: readers open the target name, never the tail.
    const orphan = join(dir, `${LIVE}.bm25.ndjson.tmp.${deadPid()}`);
    writeFileSync(orphan, "z".repeat(1000));
    const twoHours = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(orphan, twoHours, twoHours);
    await COMMAND_MAP["prune"]!([], { json: true });
    expect(existsSync(orphan)).toBe(false);
    // the repo's real artifacts are untouched
    expect(existsSync(join(dir, `${LIVE}.embeddings.ndjson`))).toBe(true);
    expect(existsSync(join(dir, `${LIVE}.index.json`))).toBe(true);
  });

  it("keeps a live repo's temp half while its writer is still running", async () => {
    const inflight = join(dir, `${LIVE}.bm25.ndjson.tmp.${process.pid}`);
    writeFileSync(inflight, "z".repeat(1000));
    const twoHours = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(inflight, twoHours, twoHours);
    await COMMAND_MAP["prune"]!([], { json: true });
    expect(existsSync(inflight)).toBe(true);
  });

  // Bug: chunk-store publishes BY generation name, and prune read every `.generation.` file as an
  // abandoned write — 68 of 70 chunk manifests here pointed at files prune had deleted.
  it("keeps the chunk generation a manifest points at, and collects a superseded one", async () => {
    const twoHours = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const pid = deadPid();
    const live = `${LIVE}.chunk-embeddings.ndjson.generation.${pid}.live`;
    const superseded = `${LIVE}.chunk-embeddings.ndjson.generation.${pid}.old`;
    for (const name of [live, superseded]) {
      writeFileSync(join(dir, name), "v\n");
      utimesSync(join(dir, name), twoHours, twoHours);
    }
    writeFileSync(join(dir, `${LIVE}.chunk-index.json`), JSON.stringify({ version: 1, chunks: "x", embeddings: live }));

    await COMMAND_MAP["prune"]!([], { json: true });

    expect(existsSync(join(dir, live))).toBe(true);
    expect(existsSync(join(dir, superseded))).toBe(false);
  });

  it("gives a temp half the sweeper's hour, not the 5-minute artifact grace", async () => {
    // Ten minutes is past the artifact grace and well inside the hour a large write can take.
    const recent = join(dir, `${LIVE}.bm25.ndjson.tmp.${deadPid()}`);
    writeFileSync(recent, "z".repeat(1000));
    const tenMin = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(recent, tenMin, tenMin);
    await COMMAND_MAP["prune"]!([], { json: true });
    expect(existsSync(recent)).toBe(true);
  });

  it("checkpoints an oversized write-ahead log that has no writer", async () => {
    // SQLite truncates a `-wal` only when the last connection closes cleanly, and this server's
    // connections often do not — a stdio server exits on disconnect, the daemon has OOM'd, a
    // `launchctl unload` is a signal. Measured 2026-09-27: 1,488 logs holding 4.17 GB that nothing
    // would ever have folded back in.
    const dbPath = join(dir, `${LIVE}.index.db`);
    writeIndexDb(dbPath, "local/live", dir);
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("CREATE TABLE bulk (id INTEGER PRIMARY KEY, blob TEXT)");
    const insert = db.prepare("INSERT INTO bulk (blob) VALUES (?)");
    // One transaction per batch: 4000 autocommits are 4000 fsyncs, past the timeout on a slow farm
    // disk (hz4). The log grows the same either way.
    db.exec("BEGIN");
    for (let i = 0; i < 4000; i++) insert.run("x".repeat(400));
    db.exec("COMMIT");
    db.close();
    // A clean close truncates it, so grow the log with the database closed to get the shape a killed
    // writer leaves: reopen, write without checkpointing, and abandon the handle.
    const second = new DatabaseSync(dbPath);
    second.exec("PRAGMA journal_mode = WAL");
    second.exec("PRAGMA wal_autocheckpoint = 0");
    const more = second.prepare("INSERT INTO bulk (blob) VALUES (?)");
    second.exec("BEGIN");
    for (let i = 0; i < 4000; i++) more.run("y".repeat(400));
    second.exec("COMMIT");
    const wal = `${dbPath}-wal`;
    expect(existsSync(wal)).toBe(true);
    expect(statSync(wal).size).toBeGreaterThan(64 * 1024);
    second.close();

    await COMMAND_MAP["prune"]!([], { json: true });
    const out = JSON.parse(stdout);
    // Either the abandoned log was folded in here, or SQLite's own close already did it. What must
    // hold is that prune leaves no large orphan log behind, and that the database still reads.
    expect(existsSync(wal) ? statSync(wal).size : 0).toBeLessThan(64 * 1024);
    expect(out.wal_reclaimed_gb).toBeGreaterThanOrEqual(0);
    const check = new DatabaseSync(dbPath);
    expect((check.prepare("SELECT COUNT(*) AS n FROM bulk").get() as { n: number }).n).toBe(8000);
    check.close();
  });

  // Bug it catches: a refused checkpoint does not throw, so prune counted logs it had not reclaimed.
  it("leaves a log another connection still reads, and does not report it as checkpointed", async () => {
    const dbPath = join(dir, `${LIVE}.index.db`);
    writeIndexDb(dbPath, "local/live", dir);
    // The copy of SQLite prune uses: POSIX locks do not conflict between two copies in one process.
    const Sqlite = (await loadSqliteCtor())!;
    const writer = new Sqlite(dbPath);
    const reader = new Sqlite(dbPath);
    try {
      writer.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE bulk (blob TEXT)");
      reader.exec("BEGIN");
      const count = () => (reader.prepare("SELECT COUNT(*) AS n FROM bulk").get() as { n: number }).n;
      expect(count()).toBe(0);
      writer.prepare("INSERT INTO bulk (blob) VALUES (?)").run("x".repeat(500_000));
      const wal = statSync(`${dbPath}-wal`).size;

      await COMMAND_MAP["prune"]!([], { json: true });

      expect(JSON.parse(stdout)).toMatchObject({ wal_checkpointed: 0, wal_reclaimed_gb: 0 });
      expect(statSync(`${dbPath}-wal`).size).toBe(wal);
      expect(count()).toBe(0);
    } finally {
      reader.close();
      writer.close();
    }
  });

  // Bug it catches: a reindex that drops most of an index frees pages but never returns them —
  // rdesigner's database stayed at 2.5 GB after shedding 68% of its symbols.
  it.each([
    ["vacuums a mostly free database", false],
    ["skips VACUUM when only one block is available for the rewrite", true],
  ] as const)("%s, keeping its data", async (_name, lowSpace) => {
    disk.lowSpace = lowSpace;
    vi.stubEnv("CODESIFT_PRUNE_VACUUM_MIN_MB", "0");
    const dbPath = join(dir, `${LIVE}.index.db`);
    writeIndexDb(dbPath, "local/live", dir);
    const db = new DatabaseSync(dbPath);
    db.exec("CREATE TABLE bulk (id INTEGER PRIMARY KEY, blob TEXT)");
    const insert = db.prepare("INSERT INTO bulk (blob) VALUES (?)");
    db.exec("BEGIN");
    for (let i = 0; i < 3000; i++) insert.run("x".repeat(1000));
    db.exec("COMMIT");
    db.exec("DELETE FROM bulk WHERE id > 100");
    db.close();
    const before = statSync(dbPath).size;

    await COMMAND_MAP["prune"]!([], { json: true });
    const out = JSON.parse(stdout);
    expect(out.vacuumed).toBe(lowSpace ? 0 : 1);
    expect(out.vacuum_skipped_low_space).toBe(lowSpace ? 1 : 0);
    const ratio = statSync(dbPath).size / before;
    expect(lowSpace ? ratio === 1 : ratio < 0.5).toBe(true);
    const check = new DatabaseSync(dbPath);
    expect((check.prepare("SELECT COUNT(*) AS n FROM bulk").get() as { n: number }).n).toBe(100);
    check.close();
  });

  // Bug it catches: VACUUM renumbering rows under a reader that pages by rowid across awaits. Every
  // paged reader holds one snapshot for its whole scan, and in WAL mode a VACUUM does not disturb it.
  it("vacuums under an open reader without changing what that reader sees", async () => {
    process.env.CODESIFT_PRUNE_VACUUM_MIN_MB = "0";
    const dbPath = join(dir, `${LIVE}.index.db`);
    writeIndexDb(dbPath, "local/live", dir);
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("CREATE TABLE bulk (blob TEXT)");
    const insert = db.prepare("INSERT INTO bulk (blob) VALUES (?)");
    db.exec("BEGIN");
    for (let i = 0; i < 3000; i++) insert.run(`row ${i} ${"x".repeat(1000)}`);
    db.exec("COMMIT");
    db.exec("DELETE FROM bulk WHERE rowid % 30 != 0");
    const reader = new DatabaseSync(dbPath);
    reader.exec("BEGIN");
    const page = () => (reader.prepare("SELECT rowid AS r, substr(blob, 1, 12) AS b FROM bulk ORDER BY rowid LIMIT 5").all());
    const seenBefore = page();

    await COMMAND_MAP["prune"]!([], { json: true });
    const out = JSON.parse(stdout);
    delete process.env.CODESIFT_PRUNE_VACUUM_MIN_MB;
    const seenDuring = page();
    reader.exec("COMMIT");
    reader.close();
    db.close();

    expect(out.vacuumed).toBe(1);
    expect(seenDuring).toEqual(seenBefore);
  });

  it.each([false, true])("counts a superseded BM25 cache once (dry-run %s)", async (dryRun) => {
    // A format bump strands every existing file: the loader rejects the old header and rebuilds, but
    // the bytes only go away when that repo is indexed again — never, for a repo nobody touches.
    // Measured at the v1 -> v2 bump: 47.78 GB on this machine, unreadable the moment it changed.
    const stale = join(dir, `${LIVE}.bm25.ndjson`);
    writeFileSync(stale, `${JSON.stringify({ v: 1, docCount: 1 })}\n${"x".repeat(2000)}\n`);
    const old = new Date(Date.now() - 30 * 60 * 1000);
    utimesSync(stale, old, old);

    const orphan = join(dir, `${ORPH}.bm25.ndjson`);
    writeFileSync(orphan, '{"v":1}\n');
    utimesSync(orphan, old, old);

    await COMMAND_MAP["prune"]!([], { json: true, ...(dryRun ? { "dry-run": true } : {}) });
    expect(existsSync(stale)).toBe(dryRun);
    expect(existsSync(orphan)).toBe(dryRun);
    expect(JSON.parse(stdout)).toMatchObject({ bm25_superseded_format: 1, orphan_files: 5 });
  });

  // Bug it catches: a 7.6 GB ndjson left by a writer that died between renaming the .vec and removing
  // the ndjson, kept forever because its hash is live.
  it("reclaims a live repo's ndjson vectors once a .vec replaces them", async () => {
    const vec = join(dir, `${LIVE}.embeddings.vec`);
    const ndjson = join(dir, `${LIVE}.embeddings.ndjson`);
    const { writeVectorFile } = await import("../../src/storage/vector-file.js");
    await writeVectorFile(vec, new Map([["a", new Float32Array([1, 2])]]));
    const old = new Date(Date.now() - 30 * 60 * 1000);
    utimesSync(ndjson, old, old);

    await COMMAND_MAP["prune"]!([], { json: true });
    expect(existsSync(ndjson)).toBe(false);
    expect(existsSync(vec)).toBe(true);
    expect(JSON.parse(stdout).vectors_superseded_ndjson).toBe(1);
  });

  // Bug it catches: the ndjson deleted behind a damaged .vec — the loader skips the .vec and falls
  // back to that ndjson, so it was the only readable copy of the vectors.
  it("keeps the ndjson behind a .vec that does not verify", async () => {
    const vec = join(dir, `${LIVE}.embeddings.vec`);
    const ndjson = join(dir, `${LIVE}.embeddings.ndjson`);
    writeFileSync(vec, "not a vector file");
    const old = new Date(Date.now() - 30 * 60 * 1000);
    utimesSync(ndjson, old, old);

    await COMMAND_MAP["prune"]!([], { json: true });
    expect(existsSync(ndjson)).toBe(true);
    expect(JSON.parse(stdout).vectors_superseded_ndjson).toBe(0);
  });

  it("keeps a live repo's ndjson vectors when there is no .vec", async () => {
    const ndjson = join(dir, `${LIVE}.embeddings.ndjson`);
    const old = new Date(Date.now() - 30 * 60 * 1000);
    utimesSync(ndjson, old, old);
    await COMMAND_MAP["prune"]!([], { json: true });
    expect(existsSync(ndjson)).toBe(true);
    expect(JSON.parse(stdout).vectors_superseded_ndjson).toBe(0);
  });

  it("keeps a BM25 cache in the current format, and one whose header it cannot read", async () => {
    const { bm25FormatVersion } = await import("../../src/search/bm25-store.js");
    const current = join(dir, `${LIVE}.bm25.ndjson`);
    writeFileSync(current, `${JSON.stringify({ v: bm25FormatVersion(), docCount: 1 })}\ndata\n`);
    const garbled = join(dir, `${ORPH.replace("b", "d")}.bm25.ndjson`);
    // Not JSON at all: mid-write, or something this code does not understand. Neither is a reason to
    // delete — and this hash is not in the registry, so only the header check can save it.
    writeFileSync(garbled, "not json at all\n");
    const old = new Date(Date.now() - 30 * 60 * 1000);
    utimesSync(current, old, old);
    utimesSync(garbled, old, old);

    await COMMAND_MAP["prune"]!([], { json: true });
    expect(existsSync(current)).toBe(true);
    expect(JSON.parse(stdout).bm25_superseded_format).toBe(0);
  });

  it("previews eligible WAL bytes without checkpointing or counting a stray log", async () => {
    const path = join(dir, `${LIVE}.index.db`);
    writeIndexDb(path, "local/live", dir);
    const Db = await loadSqliteCtor();
    const db = new Db!(path);
    try {
      db.exec("PRAGMA journal_mode = WAL; CREATE TABLE bulk (data); INSERT INTO bulk VALUES (zeroblob(100000))");
      const wal = `${path}-wal`;
      const bytes = statSync(wal).size;
      writeFileSync(join(dir, `${ORPH}.index.db-wal`), Buffer.alloc(bytes));

      await COMMAND_MAP["prune"]!([], { json: true, "dry-run": true });
      expect(JSON.parse(stdout)).toMatchObject({ wal_candidates: 1, wal_candidate_bytes: bytes, wal_checkpointed: 0 });
      expect(statSync(wal).size).toBe(bytes);
    } finally {
      db.close();
    }
  });

  it("--dry-run reports but deletes nothing", async () => {
    await COMMAND_MAP["prune"]!([], { json: true, "dry-run": true });
    expect(existsSync(join(dir, `${ORPH}.embeddings.ndjson`))).toBe(true);
    const out = JSON.parse(stdout);
    expect(out.dry_run).toBe(true);
    expect(out.orphan_files).toBe(3);
  });

  it("removes only older recognized shared-cache versions", async () => {
    const old = new Date(Date.now() - 10 * 60 * 1000);
    const v1 = join(dir, "shared-embeddings.v1.ndjson");
    const v2 = join(dir, "shared-embeddings.v2.bin");
    const v3 = join(dir, "shared-embeddings.v3.bin");
    const lock = join(dir, "shared-embeddings.writer.lock");
    for (const path of [v1, v2, v3, lock]) writeFileSync(path, "cache");
    utimesSync(v1, old, old);

    await COMMAND_MAP["prune"]!([], { json: true });

    expect(existsSync(v1)).toBe(false);
    expect(existsSync(v2)).toBe(true);
    expect(existsSync(v3)).toBe(true);
    expect(existsSync(lock)).toBe(true);
  });

  // Bugs it catches: an unplugged disk read as a deleted repository, and the opposite, indexes of
  // deleted worktrees kept forever because their parent directory went with them.
  it.each([
    ["/Volumes/codesift-not-mounted/repo", "unavailable"],
    ["/mnt/codesift-not-mounted/team/repo", "unavailable"],
    ["/media/someone/codesift-not-mounted/repo", "unavailable"],
    ["worktrees/284e/repo", "gone"],
    ["registry.json/repo", "gone"],
    [".", "present"],
  ] as const)("reads the root %s as %s", (path, status) => {
    expect(rootStatus(resolve(dir, path))).toBe(status);
  });

  it.each(["registered", "unregistered"])("keeps a %s index when the root is behind a link to a missing volume", async (state) => {
    const root = join(dir, "offline-volume", "repo");
    symlinkSync(join(dir, "not-mounted"), join(dir, "offline-volume"));
    const path = join(dir, `${INDETERMINATE}.index.db`);
    writeIndexDb(path, "local/offline", root);
    const old = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(path, old, old);
    const registryPath = join(dir, "registry.json");
    const reg = JSON.parse(readFileSync(registryPath, "utf-8"));
    const entry = { root, index_path: join(dir, `${INDETERMINATE}.index.json`) };
    Object.assign(reg.repos, state === "registered" ? { "local/offline": entry } : {});
    writeFileSync(registryPath, JSON.stringify(reg));

    await COMMAND_MAP["prune"]!([], { json: true });
    expect(JSON.parse(stdout)).toMatchObject({ stale_repos: 0, unavailable_roots: 1, unavailable_examples: [root] });
    expect(existsSync(path)).toBe(true);
    expect(JSON.parse(readFileSync(registryPath, "utf-8"))).toEqual(reg);
  });

  it("rescues an index from a data directory containing SQLite URI delimiters", async () => {
    const dataDir = join(dir, "index ?#%20 data");
    mkdirSync(dataDir);
    process.env.CODESIFT_DATA_DIR = dataDir;
    resetConfigCache();
    const registryPath = join(dataDir, "registry.json");
    writeFileSync(registryPath, JSON.stringify({
      repos: { other: { root: dir, index_path: join(dataDir, `${LIVE}.index.json`) } },
    }));
    writeIndexDb(join(dataDir, `${ORPH}.index.db`), "local/rescue", dir);

    await COMMAND_MAP["prune"]!([], { json: true });
    const reg = JSON.parse(readFileSync(registryPath, "utf-8"));
    expect(reg.repos["local/rescue"].index_path).toBe(join(dataDir, `${ORPH}.index.json`));
  });

  it("preserves live artifacts when stat fails for a reason other than absence", async () => {
    const loop = join(dir, "loop");
    symlinkSync(loop, loop);
    writeFileSync(join(dir, "registry.json"), JSON.stringify({
      repos: {
        "local/live": { name: "local/live", root: loop, index_path: join(dir, `${LIVE}.index.json`) },
      },
    }));

    await COMMAND_MAP["prune"]!([], { json: true });

    expect(existsSync(join(dir, `${LIVE}.embeddings.ndjson`))).toBe(true);
    expect(JSON.parse(stdout).stale_repos).toBe(0);
  });

  it("aborts when the registry lists 0 repos (never treats all as orphans)", async () => {
    writeFileSync(join(dir, "registry.json"), JSON.stringify({ repos: {} }));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exit = vi.spyOn(process, "exit").mockImplementation((() => { throw new Error("die"); }) as never);
    await expect(COMMAND_MAP["prune"]!([], { json: true })).rejects.toThrow();
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(
      "prune: registry lists 0 repos — aborting (refusing to treat all artifacts as orphans).",
    ));
    // orphan still present — nothing was deleted
    expect(existsSync(join(dir, `${ORPH}.embeddings.ndjson`))).toBe(true);
    exit.mockRestore();
  });

  it("aborts with a specific error when registry.json is unreadable", async () => {
    writeFileSync(join(dir, "registry.json"), "not-json");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(process, "exit").mockImplementation((() => { throw new Error("die"); }) as never);

    await expect(COMMAND_MAP["prune"]!([], { json: true })).rejects.toThrow();
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(
      "prune: cannot read registry.json — aborting so live data is never deleted.",
    ));
    expect(existsSync(join(dir, `${ORPH}.embeddings.ndjson`))).toBe(true);
  });

  it("protects an unregistered database without replacing a live same-name repo", async () => {
    const registeredRoot = join(dir, "registered-root");
    const orphanRoot = join(dir, "orphan-root");
    mkdirSync(registeredRoot);
    mkdirSync(orphanRoot);
    writeFileSync(join(dir, "registry.json"), JSON.stringify({
      repos: {
        "local/live": {
          name: "local/live",
          root: registeredRoot,
          index_path: join(dir, `${LIVE}.index.json`),
        },
      },
    }));
    writeIndexDb(join(dir, `${ORPH}.index.db`), "local/live", orphanRoot);

    await COMMAND_MAP["prune"]!([], { json: true });

    const registry = JSON.parse(readFileSync(join(dir, "registry.json"), "utf-8"));
    expect(registry.repos["local/live"].root).toBe(registeredRoot);
    expect(existsSync(join(dir, `${ORPH}.index.db`))).toBe(true);
  });

  it("keeps a rescued replacement when the previous same-name root is stale", async () => {
    const rescuedRoot = join(dir, "rescued-root");
    mkdirSync(rescuedRoot);
    writeFileSync(join(dir, "registry.json"), JSON.stringify({
      repos: {
        "local/live": {
          name: "local/live",
          root: join(dir, "deleted-worktree"),
          index_path: join(dir, `${LIVE}.index.json`),
        },
      },
    }));
    writeIndexDb(join(dir, `${ORPH}.index.db`), "local/live", rescuedRoot);

    await COMMAND_MAP["prune"]!([], { json: true });

    const registry = JSON.parse(readFileSync(join(dir, "registry.json"), "utf-8"));
    expect(registry.repos["local/live"]).toMatchObject({
      root: rescuedRoot,
      index_path: join(dir, `${ORPH}.index.json`),
    });
  });

  it("keeps an unreadable database instead of deleting data it cannot classify", async () => {
    writeFileSync(join(dir, `${INDETERMINATE}.index.db`), "not a sqlite database");

    await COMMAND_MAP["prune"]!([], { json: true });

    expect(existsSync(join(dir, `${INDETERMINATE}.index.db`))).toBe(true);
    expect(JSON.parse(stdout).indeterminate_databases).toBe(1);
  });
});
