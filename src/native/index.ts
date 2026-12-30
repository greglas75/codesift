/**
 * Loader for the Rust core (ADR-006).
 *
 * The native module is OPTIONAL by design: every component it accelerates keeps its TypeScript
 * implementation, and an install without a prebuilt binary for its platform must behave exactly
 * as CodeSift did before the core existed. So in the default `auto` mode a missing or unusable
 * binary is a fact to report once, never an error.
 *
 * Switches, modelled on `CODESIFT_INDEX_BACKEND`:
 *   CODESIFT_NATIVE              auto (default) | 0 | 1
 *   CODESIFT_NATIVE_<COMPONENT>  same values, overrides the global one for that component
 *                                (STORE, BM25, PARSER, VECTORS — added with the stage that uses each)
 * `1` means REQUIRED: the parity suites run with it, and a binary that fails to load there must
 * fail the run rather than quietly test the TypeScript path twice.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Must equal `codesift_core::ABI_VERSION`. See the comment there for why a mismatch refuses. */
export const NATIVE_ABI = 28;

/** `SymbolQuery` from storage/sqlite/queries.ts, as the binding receives it. */
export interface NativeSymbolQuery {
  withSource: boolean;
  file?: string;
  name?: string;
  namePrefix?: string;
  kind?: string;
  parent?: string;
  ids?: readonly string[];
  limit?: number;
  kinds?: readonly string[];
  names?: readonly string[];
  sourceContainsAny?: readonly string[];
  minLines?: number;
  fileSuffixAny?: readonly string[];
  hasHeritage?: boolean;
}

export interface NativeIndexMeta {
  repo: string;
  root: string;
  updatedAt?: string | null;
  symbolCount: number;
  fileCount: number;
}

/** One page of a paged read (`SymbolSnapshot.page`). `lastRowid` is null on an empty page. */
export interface NativePage {
  json: string;
  count: number;
  lastRowid?: number | null;
}

/** A read transaction held across pages; `close()` ends it. */
export interface NativeSymbolSnapshot {
  readonly repo: string | null;
  page(query: NativeSymbolQuery, idChunk: readonly string[] | undefined, afterRowid: number, rows: number): Promise<NativePage>;
  close(): void;
}

/** The `CodeSymbol` fields the native BM25 reads; a whole `CodeSymbol` satisfies it. */
export interface NativeBm25Symbol {
  id: string;
  file: string;
  name: string;
  signature?: string;
  docstring?: string;
  source?: string;
}

export interface NativeBm25Hit {
  id: string;
  score: number;
  matches: string[];
}

/** A BM25 index living in Rust memory (ADR-006 stage 2). */
export interface NativeBm25Handle {
  ingest(symbols: readonly NativeBm25Symbol[]): void;
  /** Tokenises the batch off the main thread; batches must be awaited in order. */
  ingestAsync(symbols: readonly NativeBm25Symbol[]): Promise<void>;
  finish(): void;
  /** `weights` in field order: name, signature, docstring, body, comments. */
  search(query: string, topK: number, weights: number[]): NativeBm25Hit[];
  updateFile(file: string, symbols: readonly NativeBm25Symbol[]): void;
  /** `updateFile` for many files in one pass; `symbols` are the new symbols of all of them. */
  updateFiles(files: readonly string[], symbols: readonly NativeBm25Symbol[]): void;
  /** `[file, score]` for every file with a non-zero import centrality. */
  centrality(): Array<[string, number]>;
  readonly docCount: number;
  footprintBytes(): number;
  /** Write the index to `path` off the main thread (temp + rename), `header` up front. */
  saveAsync(path: string, header: string): Promise<void>;
  /** The header a persisted index was saved with, when it came from `loadBm25`; null when built. */
  readonly loadedHeader: string | null;
  /** Free the Rust memory now (V8 cannot see it); the handle answers as an empty index afterwards. */
  release(): void;
}

/** One file's extraction (ADR-006 stage 3). */
export interface NativeExtracted {
  /** The symbols as a JSON array, in `makeSymbol` key order. */
  json: string;
  hasError: boolean;
  timedOut: boolean;
  /** Warnings the TypeScript extractor would have printed (e.g. Python's MAX_WALK_DEPTH). */
  warnings: string[];
}

/** A whole-index replacement in progress (`beginIndexWrite`). */
export interface NativeIndexWriter {
  insertSymbols(symbols: readonly object[], extras: ReadonlyArray<string | null>): Promise<void>;
  insertFiles(files: readonly object[]): Promise<void>;
  commit(meta: Array<{ key: string; value: string }>, sourceComplete: boolean): Promise<void>;
  rollback(): void;
}

/** `DatabaseSync` options the native port reads — node's names. */
export interface NativeSqliteOpenOptions {
  open?: boolean;
  readOnly?: boolean;
  enableForeignKeyConstraints?: boolean;
  enableDoubleQuotedStringLiterals?: boolean;
  timeout?: number;
}

/** The raw binding; `storage/sqlite/native-sqlite.ts` wraps it into a `node:sqlite` lookalike. */
export interface NativeSqliteStatement {
  /** `makeRow(columnNames)` returns the constructor the binding calls once per row. */
  get(named: object | undefined, positional: unknown[], makeRow: (names: string[]) => (...values: unknown[]) => object): unknown;
  all(named: object | undefined, positional: unknown[], makeRow: (names: string[]) => (...values: unknown[]) => object): unknown[];
  run(named: object | undefined, positional: unknown[]): { changes: number; lastInsertRowid: number };
}

export interface NativeSqliteDatabase {
  readonly isOpen: boolean;
  readonly isTransaction: boolean;
  open(): void;
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): NativeSqliteStatement;
}

/** `CallGraph::impact_walk`: node positions, and the dependency graph already as file names. */
export interface NativeImpactWalk {
  changed: number[];
  affected: number[];
  dependencyGraph: Array<{ file: string; dependents: string[] }>;
  /** Flattened (test symbol, callee) pairs. */
  testHits: number[];
  changedExternalCallers: number[];
}

/** A call graph built off the main thread (stage 7); values are node positions in rowid order. */
export interface NativeCallGraphHandle {
  readonly nodeCount: number;
  readonly edgeCount: number;
  idHash(): number[];
  callees(id: string): Uint32Array | null;
  callers(id: string): Uint32Array | null;
  footprintBytes(): number;
  /** Free the graph now; later calls throw. */
  release(): void;
  idsAt(positions: Uint32Array): string[];
  filesAt(positions: Uint32Array): string[];
  /** `impact_analysis`'s walks, off the main thread (impact-tools.ts `nativeImpactFrom`). */
  impactWalk(changedFiles: string[], maxDepth: number, maxAffected: number, maxDependencyFiles: number): Promise<NativeImpactWalk>;
  degrees(ids: string[]): Uint32Array;
  symbolsJson(positions: Uint32Array, withSource: boolean): Promise<string[]>;
}

export interface NativeVectorHit {
  id: string;
  score: number;
}

/** A repo's embedding vectors in Rust memory (stage 11, `loadVectors`). */
export interface NativeVectorsHandle {
  readonly count: number;
  readonly dims: number;
  /** Lines skipped on load: `[other width, malformed]`. */
  skipped(): number[];
  footprintBytes(): number;
  /** The file of every symbol in the index, ids and files each joined with "\0" in the same order;
   *  replaces the previous set, off the main thread. Ids not listed — symbols deleted since the
   *  embedding run — stop being candidates. */
  attachFilesAsync(ids: string, files: string): Promise<void>;
  /** `searchSemantic` over attached files passing the filter (`file` contains `contains`; not a test
   *  file when `excludeTests`), off the main thread. Rejects before `attachFiles`. */
  searchAsync(query: Float32Array, topK: number, contains: string | null, excludeTests: boolean): Promise<NativeVectorHit[]>;
  /** `computeRRFScores` over `queries`, then the extras added in order (a hybrid query's text
   *  matches; an id without a vector ranks after every candidate on ties), top `topK`. */
  searchRrfAsync(
    queries: Float32Array[],
    topK: number,
    contains: string | null,
    excludeTests: boolean,
    extraIds: string[],
    extraScores: number[],
  ): Promise<NativeVectorHit[]>;
  /** Free the Rust memory now; the handle answers as empty afterwards. */
  release(): void;
}

export interface NativeCore {
  version(): string;
  abiVersion(): number;
  /** Matching symbols as JSON arrays to concatenate in order — chunked so no single string nears
   *  V8's ~512 MB limit — built off the main thread (ADR-006 stage 1). */
  findSymbols(dbPath: string, query: NativeSymbolQuery): Promise<string[]>;
  indexMeta(dbPath: string): Promise<NativeIndexMeta | null>;
  openSnapshot(dbPath: string): Promise<NativeSymbolSnapshot>;
  NativeBm25: new () => NativeBm25Handle;
  /** A persisted native BM25 index (`saveAsync`); rejects a missing, damaged or other-format file. */
  loadBm25(path: string): Promise<NativeBm25Handle>;
  /** Open a transaction that replaces the whole index (stage 1, write half). */
  beginIndexWrite(dbPath: string): Promise<NativeIndexWriter>;
  /** Parse and extract one file off the main thread (every language with a tree-sitter grammar: TS/TSX/JS, Python, Go, Rust, PHP, Kotlin, Gradle KTS, Java, Ruby, CSS). */
  extractSymbols(source: string, file: string, repo: string, language: string, timeoutMs: number): Promise<NativeExtracted>;
  /** `node:sqlite`'s `DatabaseSync`, ported onto the core's SQLite copy (stage 1: one copy per process). */
  SqliteDatabase: new (location: string, options?: NativeSqliteOpenOptions) => NativeSqliteDatabase;
  buildCallGraph(dbPath: string, skipTests: boolean, filterReactHooks: boolean): Promise<NativeCallGraphHandle>;
  /** `extractTypeScriptImports` for a batch of `.ts`/`.tsx` sources, parsed in parallel off the main
   *  thread (stage 4): a JSON array with one entry per source — its `TsImportEdge[]`, or `null` where
   *  the parse failed. */
  extractTsImports(sources: string[], tsx: boolean[], timeoutMs: number): Promise<string>;
  /** An embeddings ndjson file parsed off the main thread; `rebaseFrom`/`rebaseTo` rewrite an id
   *  prefix (`EmbeddingMeta.id_rebase`). Rejects a missing or unreadable file. */
  loadVectors(path: string, rebaseFrom: string | null, rebaseTo: string | null): Promise<NativeVectorsHandle>;
}

export type NativeMode = "auto" | "off" | "required";

export interface NativeStatus {
  mode: NativeMode;
  loaded: boolean;
  /** Core crate version, when loaded. */
  version?: string;
  /** Where the binary came from: a platform package name or a file path. */
  source?: string;
  /** Why it is not loaded. Absent when loaded or switched off. */
  reason?: string;
}

export class NativeCoreUnavailableError extends Error {
  constructor(reason: string) {
    super(`CODESIFT_NATIVE=1 but the native core is unavailable: ${reason}`);
    this.name = "NativeCoreUnavailableError";
  }
}

function parseMode(raw: string | undefined): NativeMode | undefined {
  if (raw === undefined || raw === "") return undefined;
  switch (raw.trim().toLowerCase()) {
    case "auto":
      return "auto";
    case "0":
    case "false":
    case "off":
      return "off";
    case "1":
    case "true":
    case "on":
      return "required";
    default:
      return undefined;
  }
}

/*
 * The store used to be opt-in only. It opens the index databases with the core's OWN copy of SQLite,
 * and while `node:sqlite` — a second copy — had the same files open in the same process, a Rust
 * connection's last-connection checkpoint deleted `-wal`/`-shm` node still held (SQLite's fcntl locks
 * never conflict within one process). Since `loadSqliteCtor()` hands every caller the core's own
 * `DatabaseSync` when the store is on, one copy owns every index database a process opens (the lone
 * exception, `daemon-lock.db`, is a file nothing else opens), and the choice is made once per process;
 * tests/storage/single-sqlite-owner.test.ts fails on a new direct `node:sqlite` load. A monitored daemon run (ADR-006 stage 5: 24 h, 0 crashes, 0 SQLite errors)
 * cleared it for `auto` like every other component; `CODESIFT_NATIVE_STORE=0` still turns it off.
 */

/**
 * The mode for one component. An unrecognised value falls back to `auto` rather than `required`:
 * a typo must not turn a working install into a refusing one.
 */
export function nativeMode(component?: string, env: NodeJS.ProcessEnv = process.env): NativeMode {
  if (component) {
    const own = parseMode(env[`CODESIFT_NATIVE_${component.toUpperCase()}`]);
    if (own) return own;
  }
  return parseMode(env["CODESIFT_NATIVE"]) ?? "auto";
}

/**
 * The napi-rs platform tag, which names both the platform package (`@codesift/core-<tag>`) and the
 * locally built file (`native/codesift-core.<tag>.node`). `scripts/build-native.mjs` carries its own
 * copy because it runs before `dist/` exists; `tests/native/loader.test.ts` holds the two equal.
 */
export function platformTag(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  isMusl: () => boolean = detectMusl,
): string | null {
  switch (platform) {
    case "darwin":
      return arch === "arm64" || arch === "x64" ? `darwin-${arch}` : null;
    case "win32":
      return arch === "x64" || arch === "arm64" ? `win32-${arch}-msvc` : null;
    case "linux":
      if (arch !== "x64" && arch !== "arm64") return null;
      return `linux-${arch}-${isMusl() ? "musl" : "gnu"}`;
    default:
      return null;
  }
}

function detectMusl(): boolean {
  // `ldd` is a script on glibc and a symlink to the musl loader on Alpine; reading it is how
  // napi-rs's own loader decides, and it is cheaper than `process.report.getReport()`, which
  // enumerates network interfaces and has been measured slow on hosts with many of them.
  try {
    return readFileSync("/usr/bin/ldd", "utf8").includes("musl");
  } catch {
    return false;
  }
}

/** Repo / package root: this file is `src/native/index.ts` or `dist/native/index.js`. */
function packageRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export interface NativeCandidate {
  source: string;
  load: () => unknown;
}

export function defaultCandidates(tag: string, root: string = packageRoot()): NativeCandidate[] {
  const require = createRequire(import.meta.url);
  const pkg = `@codesift/core-${tag}`;
  // The local build wins over the platform package: a developer who just ran `build:native` is
  // testing THAT binary, and a published one shadowing it would make the run test something else.
  const local = join(root, "native", `codesift-core.${tag}.node`);
  return [
    { source: local, load: () => (existsSync(local) ? require(local) : undefined) },
    { source: pkg, load: () => require(pkg) },
  ];
}

function isNativeCore(mod: unknown): mod is NativeCore {
  if (typeof mod !== "object" || mod === null) return false;
  const m = mod as Record<string, unknown>;
  return typeof m["version"] === "function" && typeof m["abiVersion"] === "function";
}

/**
 * Try each candidate in order; the first that loads AND speaks our ABI wins. Pure apart from the
 * candidates' own `load`, so tests drive it without a binary on disk.
 */
export function loadFromCandidates(
  candidates: NativeCandidate[],
): { core: NativeCore; source: string } | { core: null; reason: string } {
  const failures: string[] = [];
  for (const c of candidates) {
    let mod: unknown;
    try {
      mod = c.load();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Absence is not a failure worth naming per candidate; a broken binary is.
      if (code !== "MODULE_NOT_FOUND" && code !== "ERR_MODULE_NOT_FOUND") {
        failures.push(`${c.source}: ${(err as Error).message.split("\n")[0]}`);
      }
      continue;
    }
    if (mod === undefined) continue;
    if (!isNativeCore(mod)) {
      failures.push(`${c.source}: not a codesift core module`);
      continue;
    }
    const abi = mod.abiVersion();
    if (abi !== NATIVE_ABI) {
      failures.push(`${c.source}: ABI ${abi}, this build needs ${NATIVE_ABI} — rebuild with \`npm run build:native\``);
      continue;
    }
    return { core: mod, source: c.source };
  }
  return { core: null, reason: failures.length > 0 ? failures.join("; ") : "no binary for this platform" };
}

type Attempt = { core: NativeCore; source: string } | { core: null; reason: string };

let attempt: Attempt | undefined;
let warned = false;

/** One load per process, whatever the mode: the modes decide what to DO with the result. */
function attemptLoad(): Attempt {
  if (attempt) return attempt;
  const tag = platformTag();
  attempt = tag
    ? loadFromCandidates(defaultCandidates(tag))
    : { core: null, reason: `unsupported platform ${process.platform}-${process.arch}` };
  return attempt;
}

/**
 * The core, or `null` when it is off or unavailable in `auto` mode.
 * @throws NativeCoreUnavailableError when the mode is `required` and it did not load.
 */
export function getNativeCore(component?: string): NativeCore | null {
  const mode = nativeMode(component);
  if (mode === "off") return null;
  const a = attemptLoad();
  if (a.core) return a.core;
  if (mode === "required") throw new NativeCoreUnavailableError(a.reason);
  if (!warned) {
    warned = true;
    // Once per process: today most installs have no binary, and that is the expected state, not news.
    process.stderr.write(`[codesift] native core not loaded (${a.reason}) — using the TypeScript implementation\n`);
  }
  return null;
}

/** For `/health`. Loads the core if nothing has yet, so the answer is about this process. */
export function nativeStatus(): NativeStatus {
  const mode = nativeMode();
  if (mode === "off") return { mode, loaded: false };
  const a = attemptLoad();
  return a.core
    ? { mode, loaded: true, version: a.core.version(), source: a.source }
    : { mode, loaded: false, reason: a.reason };
}

export function resetNativeForTesting(): void {
  attempt = undefined;
  warned = false;
}
