# Rust core (ADR-006)

Background, measurements and incident history. The binding rules are summarised in `CLAUDE.md`.

## Rust core (ADR-006 — stages 0–7, 9 and 11 done, store on by default since 2026-10-10; 8, 10 no-go)

Storage, BM25 and parsing are moving into `crates/codesift-core` (plain Rust) behind
`crates/codesift-napi` (thin `#[napi]` layer). The MCP layer and the tools stay TypeScript. Every
component keeps its TS implementation; the binary is OPTIONAL.

- Build: `npm run build:native` → `native/codesift-core.<tag>.node` (gitignored). Not part of
  `npm run build`, so installs and CI without Rust keep working. It installs by RENAME: copying over
  the file a running daemon has mapped makes macOS SIGKILL every process that pages code from it
  ("CODESIGNING Invalid Page", exit 137, no message) — never `cp` a new build over the old one.
- Loader `src/native/index.ts`: local `native/` build first, then `@codesift/core-<tag>`.
  `CODESIFT_NATIVE=auto|0|1` + per-component `CODESIFT_NATIVE_<STORE|BM25|PARSER>`; `1` = required
  (a load failure throws — parity suites and the CI `native` job run with it). `/health` → `native`.
- **ABI guard:** `codesift_core::ABI_VERSION` must equal `NATIVE_ABI` in the loader; bump both on any
  change to an exported function, or a stale `.node` gets called with arguments it does not know.
- Toolchain pinned to **1.99.0** (`rust-toolchain.toml`). On the farm it is the standalone tarball at
  `/home/tf/runtimes/rust-1.99.0` (i9-farma `server/tf-rust-install.sh`), put on PATH by `.tf.json`;
  installed on waw-tf, ryzen-tf, hz2/3/4-tf. **hz1-tf has no `tf` user** (not a working farm host).
  Dev hosts use rustup for `greglas`, pinned straight to 1.99.0: the Mac and ryzen-dev (ryzen-old-1).
- Rustup treats `1.99.0` and `stable` as DIFFERENT toolchains even when they are the same build — a
  fresh `rustup` install plus this repo's pin downloads the compiler twice. `rustup default 1.99.0`.
- ⛔ **Two SQLite copies must never open one file in one process.** node:sqlite and rusqlite's bundle
  are two copies; POSIX locks never conflict within a process, so a closing Rust connection deleted
  `-wal`/`-shm` node still had open (SQLITE_IOERR; in the field, lost writes). With the store on,
  `loadSqliteCtor()` returns the core's own `DatabaseSync` (`storage/sqlite/native-sqlite.ts` over
  `sqlite_compat.rs`), so ONE copy owns everything opened through it. **Never `import("node:sqlite")`
  for a database in `src/`** — go through `loadSqliteCtor()` (the one exception: `daemon-lock.db`,
  which nothing else opens). The store follows `auto` like every component since stage 5 (a 24 h
  monitored daemon run: 0 crashes, 0 SQLite errors); `CODESIFT_NATIVE_STORE=0` turns it off for a process.
  Parity of the port is `tests/native/sqlite-compat-parity.test.ts` (ADR-006).
- **SQLite build features.** The native addon uses `rusqlite` with `bundled` for the shared engine
  and `cache` for `prepare_cached` in `store.rs`. The default `ffi-sqlite-wasm-rs` feature pulled
  12 additional packages into `Cargo.lock` for WebAssembly. Disabling it on rusqlite 0.41.1 left
  `cargo tree --locked -p codesift-napi --target <triple> --edges normal,build` unchanged in package
  names and versions on all five release targets. Revisit the SQLite backend if a WebAssembly
  build is added. The parser's separate WASM grammars are unaffected.
- **Stage 1 (store, default since stage 5):** `findSymbolsSqlite`/`getIndexMetaSqlite` go native when enabled — query off the
  main thread, results as ≤4 MB JSON chunks parsed with yields. Parity: `node --max-old-space-size=12288
  --import tsx scripts/native-parity.ts <copy of an index.db>` (0 diffs on 5 real indexes);
  benchmark: `scripts/bench-store.ts`. Measurements in ADR-006. Never one JSON string per result — a
  conversation index here hits V8's ~512 MB string limit.
- **Stage 2 (BM25):** `buildBM25IndexYielding` → `NativeBM25Index` (postings in Rust, `symbols` Map
  in JS). Heap retained on a 353k-symbol repo 400 → 14 MB, conversation index 870 → 7 MB. Parity:
  `scripts/native-bm25-parity.ts <copy.db>` (0 diffs on 5 indexes). Conversation persistence keeps the
  TS engine (`{ engine: "ts" }`) because incremental passes amend its sidecar.
  **Stage 9 (reopened 2026-10-11):** the native index persists as `<hash>.bm25n.bin` (`Bm25::to_bytes`,
  `bm25-native-store.ts`), staleness per file (mtime + symbol count, changed files re-applied with
  `update_file`), rebuilt on another codesift version or extractor. A native CODE index is store-backed:
  no JS map of symbols, hits read from the store by id (`searchBM25Async`; the sync `searchBM25` throws on
  such an index), builds streamed from the store. 1.43M-symbol index: 285 MB, cold first search 1.9 s and
  2.2 GB RSS instead of 27.5 s and 4.6 GB.
- **Stage 3 (parser: TS/TSX/JS, Python, Go, Rust, PHP, Kotlin, Gradle KTS — every tree-sitter extractor):** `runTreeSitterParse` → `extractSymbols` in Rust
  (`crates/codesift-core/src/extract/ts.rs`, a 1:1 port). tree-sitter `=0.26.11` (= web-tree-sitter),
  grammars `=0.23.2`/`=0.23.1` (= the shipped .wasm, verified by hash). Everything positional is UTF-16
  code units. Parity: `scripts/native-extract-parity.ts <dir>` (0 diffs on 3.39M symbols). The
  `parse_utf16_le_with_options` callback gets a CODE-UNIT offset — do not halve it again.
- **Stage 4 (import graph, `.ts`/`.tsx`):** `collectImportEdges` sends each 1,024-file chunk's uncached
  files to `extractTsImports` (`extract/imports.rs`, a 1:1 port of `extractTypeScriptImports`), parsed
  in parallel off the main thread; path resolution stays in TS. A file the core gives up on is absent
  from the result and takes the web-tree-sitter path — never "no imports". Parity:
  `scripts/native-imports-parity.ts <copy.db>` (per file + whole graph; 0 diffs on 73k files).
- **Stage 11 (vectors):** `vectors.rs` holds a repo's symbol and chunk vectors as one `f32` matrix and
  ranks them bit-identically to `searchSemantic` / `computeRRFScores` (f64 parse then cast, f64 cosine,
  stable sort, Map semantics). Files: `<hash>.embeddings.vec` (CRC-32 trailer), which ALWAYS wins over
  the ndjson. Each writer removes the other kind; a stale `.vec` goes before an ndjson is published.
  Rollback: `CODESIFT_VECTOR_FORMAT=ndjson`. The daemon cache is `search/native-vectors.ts`, keyed by
  path + mtime + size. Files are re-attached on in-process invalidation and on a `data_version` move.
  Parity: `scripts/native-vectors-parity.ts <.vec|.ndjson> <index.db copy>` (0 diffs on rdesigner,
  463k vectors; query 650 → 50 ms, load 51.8 → 1.2 s).
- **Distribution:** `@codesift/core-<tag>` per platform, templates in `npm/`, built by the `native`
  matrix in `release.yml`, published by `scripts/publish-native-packages.mjs` BEFORE the main package,
  which then gets `optionalDependencies` for the platforms that made it (never committed). One-time
  owner bootstrap (npm org + 0.0.0 placeholders + trusted publishers): `docs/release-native.md`.
  A build from a git checkout never has the core (the dependency exists only in the published
  package): install `@codesift/core-<tag>@<version>` beside it, as ryzen-dev's `cc-update` does, or
  `/health` says `no binary for this platform` and everything runs on the TypeScript fallback.
- Rust checks run on the farm, not the Mac: `rt rust` (profile in `.tf.json`), or `rt --light bash -c 'export PATH=/home/tf/runtimes/rust-1.99.0/bin:$PATH && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace'`.
  The darwin addon can only be built on a Mac (`TF_ALLOW_LOCAL=1 npm run build:native`).
