import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  saveIndexSqlite,
  loadIndexSqlite,
  saveIncrementalSqlite,
  removeFileFromIndexSqlite,
  getFileMtimeSqlite,
  getSymbolsForFileSqlite,
  getDataVersion,
  openIndexDb,
  closeIndexDb,
  closeAllIndexDbs,
  isSqliteAvailable,
  SCHEMA_VERSION,
} from "../../src/storage/sqlite-index-store.js";
import type { CodeIndex, CodeSymbol, FileEntry } from "../../src/types.js";
import { HAS_NODE_SQLITE } from "../helpers/node-sqlite.js";

const describeWithSqlite = HAS_NODE_SQLITE ? describe : describe.skip;

function makeFile(path: string, language: string, mtime = 1000): FileEntry {
  return {
    path,
    language,
    symbol_count: 1,
    last_modified: mtime,
    mtime_ms: mtime,
  };
}

function makeSymbol(file: string, name: string, line: number): CodeSymbol {
  return {
    id: `test:${file}:${name}:${line}`,
    repo: "test/repo",
    name,
    kind: "function",
    file,
    start_line: line,
    end_line: line + 5,
  };
}

function makeIndex(overrides?: Partial<CodeIndex>): CodeIndex {
  return {
    repo: "test/repo",
    root: "/tmp/test-root",
    symbols: [],
    files: [],
    created_at: 111,
    updated_at: 222,
    symbol_count: 0,
    file_count: 0,
    ...overrides,
  };
}

let dir: string;
let dbPath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "codesift-sqlite-"));
  dbPath = join(dir, "index.db");
});

afterEach(async () => {
  closeAllIndexDbs();
  await rm(dir, { recursive: true, force: true });
});

describe("sqlite availability", () => {
  it("reports availability on this runtime", async () => {
    expect(await isSqliteAvailable()).toBe(HAS_NODE_SQLITE);
  });
});

describeWithSqlite("whole-index round trip", () => {
  it("returns null before anything is written", async () => {
    expect(await loadIndexSqlite(dbPath)).toBeNull();
  });

  it("round-trips a minimal index", async () => {
    const index = makeIndex({
      symbols: [makeSymbol("a.ts", "foo", 1)],
      files: [makeFile("a.ts", "typescript")],
      symbol_count: 1,
      file_count: 1,
    });
    await saveIndexSqlite(dbPath, index);

    const loaded = await loadIndexSqlite(dbPath);
    expect(loaded).not.toBeNull();
    expect(loaded!.repo).toBe("test/repo");
    expect(loaded!.root).toBe("/tmp/test-root");
    expect(loaded!.created_at).toBe(111);
    expect(loaded!.symbols).toEqual(index.symbols);
    expect(loaded!.files).toEqual(index.files);
    expect(loaded!.symbol_count).toBe(1);
    expect(loaded!.file_count).toBe(1);
  });

  it("preserves every optional symbol field, including language-specific extras", async () => {
    const rich: CodeSymbol = {
      id: "test:x.py:Thing:3",
      repo: "test/repo",
      name: "Thing",
      kind: "class",
      file: "x.py",
      start_line: 3,
      end_line: 40,
      start_col: 2,
      end_col: 9,
      start_byte: 55,
      end_byte: 900,
      signature: "(a: int, b: str) -> None",
      docstring: "Does a thing.",
      source: "class Thing:\n    pass",
      parent: "test:x.py:Outer:1",
      is_async: true,
      is_exported: false,
      tokens: ["thing", "does"],
      decorators: ["@dataclass"],
      extends: ["Base"],
      implements: ["Proto"],
      meta: { nested: { deep: [1, 2, 3] }, flag: true },
    };

    await saveIndexSqlite(
      dbPath,
      makeIndex({ symbols: [rich], files: [makeFile("x.py", "python")] }),
    );

    const loaded = await loadIndexSqlite(dbPath);
    expect(loaded!.symbols[0]).toEqual(rich);
  });

  it("does not invent optional fields that were absent", async () => {
    const bare = makeSymbol("a.ts", "foo", 1);
    await saveIndexSqlite(dbPath, makeIndex({ symbols: [bare] }));

    const loaded = await loadIndexSqlite(dbPath);
    const got = loaded!.symbols[0]!;
    // exactOptionalPropertyTypes is on: an absent field must stay absent, not become
    // undefined/null, or deep-equality against a freshly built index breaks.
    expect(Object.hasOwn(got, "signature")).toBe(false);
    expect(Object.hasOwn(got, "meta")).toBe(false);
    expect(Object.hasOwn(got, "is_async")).toBe(false);
    expect(got).toEqual(bare);
  });

  it("preserves false and 0 rather than dropping them as falsy", async () => {
    const sym: CodeSymbol = {
      ...makeSymbol("a.ts", "foo", 1),
      is_async: false,
      is_exported: false,
      start_col: 0,
      start_byte: 0,
    };
    await saveIndexSqlite(dbPath, makeIndex({ symbols: [sym] }));

    const got = (await loadIndexSqlite(dbPath))!.symbols[0]!;
    expect(got.is_async).toBe(false);
    expect(got.is_exported).toBe(false);
    expect(got.start_col).toBe(0);
    expect(got.start_byte).toBe(0);
  });

  it("round-trips extractor_version and workspaces", async () => {
    await saveIndexSqlite(
      dbPath,
      makeIndex({ extractor_version: { typescript: "2.1.0", python: "1.4.0" } }),
    );
    const loaded = await loadIndexSqlite(dbPath);
    expect(loaded!.extractor_version).toEqual({ typescript: "2.1.0", python: "1.4.0" });
    expect(Object.hasOwn(loaded!, "workspaces")).toBe(false);
  });

  it("replaces prior contents instead of appending on re-save", async () => {
    await saveIndexSqlite(
      dbPath,
      makeIndex({ symbols: [makeSymbol("a.ts", "foo", 1)], files: [makeFile("a.ts", "typescript")] }),
    );
    await saveIndexSqlite(
      dbPath,
      makeIndex({ symbols: [makeSymbol("b.ts", "bar", 1)], files: [makeFile("b.ts", "typescript")] }),
    );

    const loaded = await loadIndexSqlite(dbPath);
    expect(loaded!.symbols).toHaveLength(1);
    expect(loaded!.symbols[0]!.name).toBe("bar");
    expect(loaded!.files).toHaveLength(1);
    expect(loaded!.files[0]!.path).toBe("b.ts");
  });

  it("preserves a file entry whose stale flag is set", async () => {
    const entry: FileEntry = { ...makeFile("a.ts", "typescript"), stale: true };
    await saveIndexSqlite(dbPath, makeIndex({ files: [entry] }));
    expect((await loadIndexSqlite(dbPath))!.files[0]).toEqual(entry);
  });
});

describeWithSqlite("incremental update", () => {
  beforeEach(async () => {
    await saveIndexSqlite(
      dbPath,
      makeIndex({
        symbols: [
          makeSymbol("a.ts", "aOne", 1),
          makeSymbol("a.ts", "aTwo", 10),
          makeSymbol("b.ts", "bOne", 1),
        ],
        files: [makeFile("a.ts", "typescript"), makeFile("b.ts", "typescript")],
        symbol_count: 3,
        file_count: 2,
      }),
    );
  });

  it("replaces only the touched file's symbols", async () => {
    await saveIncrementalSqlite(dbPath, "a.ts", [makeSymbol("a.ts", "aRenamed", 2)]);

    const loaded = await loadIndexSqlite(dbPath);
    const names = loaded!.symbols.map((s) => s.name).sort();
    expect(names).toEqual(["aRenamed", "bOne"]);
    expect(loaded!.symbol_count).toBe(2);
  });

  it("does not mutate index rows if the repo disappears before the write transaction begins", async () => {
    const db = await openIndexDb(dbPath);
    const exec = db.exec.bind(db);
    // Put a committed change in the precise window between the old guard and BEGIN.
    const begin = vi.spyOn(db, "exec").mockImplementation((sql) => {
      if (sql.startsWith("BEGIN")) exec("DELETE FROM meta WHERE key = 'repo'");
      exec(sql);
    });
    try {
      await expect(saveIncrementalSqlite(dbPath, "a.ts", [])).rejects.toThrow(/index not found/i);
      db.prepare("INSERT INTO meta(key, value) VALUES ('repo', 'test/repo')").run();
      await removeFileFromIndexSqlite(dbPath, "a.ts");
    } finally {
      begin.mockRestore();
    }
    db.prepare("INSERT INTO meta(key, value) VALUES ('repo', 'test/repo')").run();
    const loaded = await loadIndexSqlite(dbPath);
    expect(loaded?.files.map((file) => file.path)).toEqual(["a.ts", "b.ts"]);
    expect(loaded?.symbols.map((symbol) => symbol.name)).toEqual(["aOne", "aTwo", "bOne"]);
  });

  it("updates the file entry when one is supplied", async () => {
    const entry = makeFile("a.ts", "typescript", 9999);
    await saveIncrementalSqlite(dbPath, "a.ts", [makeSymbol("a.ts", "x", 1)], entry);

    const loaded = await loadIndexSqlite(dbPath);
    expect(loaded!.files.find((f) => f.path === "a.ts")!.mtime_ms).toBe(9999);
    expect(loaded!.files).toHaveLength(2);
  });

  it("can empty a file's symbols without removing the file", async () => {
    await saveIncrementalSqlite(dbPath, "a.ts", []);
    const loaded = await loadIndexSqlite(dbPath);
    expect(loaded!.symbols.map((s) => s.name)).toEqual(["bOne"]);
    expect(loaded!.files).toHaveLength(2);
  });

  it("throws when the index does not exist yet", async () => {
    const missing = join(dir, "absent.db");
    await expect(
      saveIncrementalSqlite(missing, "a.ts", [makeSymbol("a.ts", "x", 1)]),
    ).rejects.toThrow(/index not found/i);
  });

  it("bumps updated_at", async () => {
    const before = (await loadIndexSqlite(dbPath))!.updated_at;
    await saveIncrementalSqlite(dbPath, "a.ts", [makeSymbol("a.ts", "x", 1)]);
    const after = (await loadIndexSqlite(dbPath))!.updated_at;
    expect(after).toBeGreaterThan(before);
  });
});

describeWithSqlite("removal", () => {
  beforeEach(async () => {
    await saveIndexSqlite(
      dbPath,
      makeIndex({
        symbols: [makeSymbol("a.ts", "aOne", 1), makeSymbol("b.ts", "bOne", 1)],
        files: [makeFile("a.ts", "typescript"), makeFile("b.ts", "typescript")],
      }),
    );
  });

  it("drops the file's symbols and its files[] entry", async () => {
    await removeFileFromIndexSqlite(dbPath, "a.ts");
    const loaded = await loadIndexSqlite(dbPath);
    expect(loaded!.symbols.map((s) => s.name)).toEqual(["bOne"]);
    expect(loaded!.files.map((f) => f.path)).toEqual(["b.ts"]);
  });

  it("is a no-op for an unknown file", async () => {
    await removeFileFromIndexSqlite(dbPath, "never-existed.ts");
    const loaded = await loadIndexSqlite(dbPath);
    expect(loaded!.symbols).toHaveLength(2);
  });

  it("does not throw against a missing index", async () => {
    await expect(
      removeFileFromIndexSqlite(join(dir, "absent.db"), "a.ts"),
    ).resolves.toBeUndefined();
  });
});

describeWithSqlite("narrow accessors", () => {
  beforeEach(async () => {
    await saveIndexSqlite(
      dbPath,
      makeIndex({
        symbols: [makeSymbol("a.ts", "aOne", 1), makeSymbol("b.ts", "bOne", 1)],
        files: [makeFile("a.ts", "typescript", 4242), makeFile("b.ts", "typescript", 7)],
      }),
    );
  });

  it("getFileMtime returns the stored mtime", async () => {
    expect(await getFileMtimeSqlite(dbPath, "a.ts")).toBe(4242);
  });

  it("getFileMtime returns undefined for an unknown file", async () => {
    expect(await getFileMtimeSqlite(dbPath, "nope.ts")).toBeUndefined();
  });

  it("getSymbolsForFile returns only that file's symbols", async () => {
    const syms = await getSymbolsForFileSqlite(dbPath, "a.ts");
    expect(syms.map((s) => s.name)).toEqual(["aOne"]);
    expect(syms[0]!.repo).toBe("test/repo");
  });

  it("getSymbolsForFile is empty for an unknown file", async () => {
    expect(await getSymbolsForFileSqlite(dbPath, "nope.ts")).toEqual([]);
  });
});

describeWithSqlite("schema guard", () => {
  it("refuses an index written by a newer schema", async () => {
    await saveIndexSqlite(dbPath, makeIndex());
    const db = await openIndexDb(dbPath);
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(
      String(SCHEMA_VERSION + 1),
    );
    closeIndexDb(dbPath);

    await expect(openIndexDb(dbPath)).rejects.toThrow(/newer CodeSift/i);
  });
});

describeWithSqlite("cross-process change signal", () => {
  it("exposes a data_version that a second connection's commit advances", async () => {
    await saveIndexSqlite(dbPath, makeIndex({ symbols: [makeSymbol("a.ts", "foo", 1)] }));
    const before = await getDataVersion(dbPath);

    // A separate connection stands in for the postindex-file hook process, which is the
    // case a plain JSON file gave us no way to detect.
    const { DatabaseSync } = await import("node:sqlite");
    const other = new DatabaseSync(dbPath);
    other.exec("PRAGMA journal_mode = WAL");
    other.prepare("UPDATE meta SET value = ? WHERE key = 'updated_at'").run("999");
    other.close();

    expect(await getDataVersion(dbPath)).toBeGreaterThan(before);
  });
});

describeWithSqlite("symbol ids are not unique, and the store must not pretend they are", () => {
  // `id` is `repo:file:name:line`. A minified bundle puts hundreds of distinct symbols on
  // line 1 of one file; PHPDoc `@method` synthesis emits a `field` and a `method` at the
  // same line. Under a PRIMARY KEY with ON CONFLICT DO UPDATE each collision silently
  // overwrote the previous row: 73,165 rows vanished across 16 real indexes here, 7,514 of
  // them in real source, and re-indexing reproduced the loss rather than repairing it.
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "cs-dupid-")); });
  afterEach(async () => { closeAllIndexDbs(); await rm(dir, { recursive: true, force: true }); });

  function collidingIndex(): CodeIndex {
    const at = (name: string, kind: string, sig: string): CodeSymbol => ({
      id: "r:min.js:i:1", repo: "r", name, kind: kind as CodeSymbol["kind"],
      file: "min.js", start_line: 1, end_line: 1, signature: sig, is_exported: false,
    } as CodeSymbol);
    return {
      repo: "r", root: "/r", version: "1", created_at: 1, updated_at: 1,
      files: [makeFile("min.js", "javascript")],
      symbols: [at("i", "function", "(a)"), at("i", "variable", "(b)"), at("i", "function", "(c)")],
    } as CodeIndex;
  }

  it("keeps every colliding symbol instead of the last one written", async () => {
    const p = join(dir, "x.index.db");
    await saveIndexSqlite(p, collidingIndex());
    const loaded = await loadIndexSqlite(p);
    expect(loaded?.symbols.length).toBe(3);
    expect(loaded?.symbols.map((s) => s.signature).sort()).toEqual(["(a)", "(b)", "(c)"]);
  });

  it("keeps them on the incremental path too", async () => {
    const p = join(dir, "y.index.db");
    await saveIndexSqlite(p, { ...collidingIndex(), symbols: [], files: [] } as CodeIndex);
    const idx = collidingIndex();
    await saveIncrementalSqlite(p, "min.js", idx.symbols, idx.files[0]!);
    expect((await getSymbolsForFileSqlite(p, "min.js")).length).toBe(3);
  });

  it("upgrades a v1 database in place without losing what it already holds", async () => {
    // Most repos no longer have the JSON they were migrated from, so the db IS the index:
    // the upgrade has to preserve it rather than drop it and force a reindex.
    const p = join(dir, "z.index.db");
    await saveIndexSqlite(p, collidingIndex());
    closeAllIndexDbs();

    const { DatabaseSync } = await import("node:sqlite");
    const raw = new DatabaseSync(p);
    raw.exec("UPDATE meta SET value = '1' WHERE key = 'schema_version'");
    const before = (raw.prepare("select count(*) c from symbols").get() as { c: number }).c;
    raw.close();

    const db = await openIndexDb(p);
    expect((db.prepare("select value from meta where key='schema_version'").get() as { value: string }).value)
      .toBe(String(SCHEMA_VERSION));
    expect((db.prepare("select count(*) c from symbols").get() as { c: number }).c).toBe(before);
    // The scratch table must not survive holding the only copy of anything.
    expect(db.prepare("select name from sqlite_master where name='symbols_v1'").get()).toBeUndefined();
  });
});

describeWithSqlite("loading an index does not freeze the process", () => {
  // Under the shared daemon a cold load is not the caller's own time — every other
  // client waits behind it. Measured on the largest index here (240,133 symbols), a
  // plain .map() blocked the event loop for 4.8s with ZERO timer ticks, so /health
  // stopped answering and the daemon looked dead to everyone else.
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "cs-yield-")); });
  afterEach(async () => { closeAllIndexDbs(); await rm(dir, { recursive: true, force: true }); });

  it("lets timers run while it materializes a large index", async () => {
    const p = join(dir, "big.index.db");
    const symbols: CodeSymbol[] = [];
    for (let i = 0; i < 40_000; i++) {
      symbols.push({
        id: `r:f${i % 50}.ts:s${i}:${i}`, repo: "r", name: `s${i}`, kind: "function",
        file: `f${i % 50}.ts`, start_line: i, end_line: i, signature: "()", is_exported: false,
        source: "x".repeat(80),
      } as CodeSymbol);
    }
    const files = Array.from({ length: 50 }, (_, i) => makeFile(`f${i}.ts`, "typescript"));
    await saveIndexSqlite(p, {
      repo: "r", root: "/r", version: "1", created_at: 1, updated_at: 1, files, symbols,
    } as CodeIndex);
    closeAllIndexDbs();

    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 5);
    try {
      const loaded = await loadIndexSqlite(p);
      expect(loaded?.symbols.length).toBe(40_000);
    } finally {
      clearInterval(timer);
    }
    // The load yields 8 times at 5k rows; a blocking .map() lets the timer run zero times.
    expect(ticks).toBeGreaterThan(0);
  }, 60_000);

  it("does not pay for yielding on an index small enough not to matter", async () => {
    const p = join(dir, "small.index.db");
    await saveIndexSqlite(p, {
      repo: "r", root: "/r", version: "1", created_at: 1, updated_at: 1,
      files: [makeFile("a.ts", "typescript")],
      symbols: [{ id: "r:a.ts:x:1", repo: "r", name: "x", kind: "function", file: "a.ts",
                  start_line: 1, end_line: 1, is_exported: true } as CodeSymbol],
    } as CodeIndex);
    const loaded = await loadIndexSqlite(p);
    expect(loaded?.symbols.length).toBe(1);
  });
});
