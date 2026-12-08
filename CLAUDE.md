## Tech Stack
TypeScript | Vitest | tree-sitter | BM25F + semantic search | LSP bridge | Rust core via napi-rs (ADR-006, optional)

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

## Response Hint Codes

| Code | Meaning | Action |
|------|---------|--------|
| `H1(n)` | n matches returned | Add `group_by_file=true` |
| `H2(n,tool)` | n consecutive identical calls | Batch into one `tool` call |
| `H3(n)` | `list_repos` called n times | Reuse cached value |
| `H4` | `include_source` without `file_pattern` | Add `file_pattern` |
| `H5(path)` | Duplicate `get_file_tree` | Use cached result |
| `H6(n)` | n results without `detail_level` | Add `detail_level='compact'` |
| `H7` | `get_symbol` after `search_symbols` | Use `get_context_bundle` |
| `H8(n)` | n× `get_symbol` calls | Use `assemble_context(level='L1')` |
| `H9` | Question-word text query | Use semantic search |
| `H10` | 50+ tool calls this session | Call `get_session_snapshot` to preserve context |
| `H19` | Answer comes from a DIFFERENT git working tree than your CWD | Results describe other files — `index_folder(path=<your worktree>)` |

### H19 fires on a BARE name only, and once per repo per session (2026-09-23)

The hint's premise is "you were handed a tree you did not ask for", and it used to fire whenever the
resolved root differed from the CWD's tree — including when the caller had named the tree by its own
suffixed registry name. Measured over 14 days: **2,721 firings, 2,678 of them (98.4%) on a
`local/x@worktree` name**, none on a path, and `search_text` calls carrying H19 came back empty LESS
often than calls without it (19.1% vs 23.8%) — the opposite of a wrong-tree answer. The advice was
wrong too: `index_folder(path=<cwd>)` names the caller's tree, not the one it asked about.

A `@` suffix now suppresses it (`callerNamedThisWorktree`), and the warning is emitted **once per
repo per session** (`SessionState.h19EmittedFor`, capped at 200 names because the daemon outlives
every session). One 26-hour session had collected **932 copies**, all after its own first
`index_folder` — it was working across several trees of one repo on purpose. What still warns, and
is the whole point: a **bare** name resolving to the main checkout while the CWD is a linked
worktree, and an absolute path binding to a registered ancestor.

### Worktrees get their own registry name (2026-08-06)

The registry is keyed by repo NAME, and all three name sources collapse a repo's worktrees onto one:
the `.codesift.json` override is TRACKED so git checks it into every worktree, `remote.origin.url` is
shared by definition, and the basename fallback collides across parents. Measured here:
`tgm-survey-platform` has **36 worktrees**, so 35 registry entries were being silently overwritten and
resolving by name returned whichever tree indexed last — H19 as a permanent condition rather than a
transient one. `getRepoName` now suffixes a LINKED worktree with git's own worktree name
(`local/tgm-survey-platform@ci-docker-cache`), taking the base from the MAIN checkout because a
worktree has no `.git/config` of its own. Submodules also use a `.git` file but point at
`.git/modules/<name>` and are deliberately left alone — a submodule is a different repository.
Bare-name input (`tgm-survey-platform`) still resolves to the main checkout, since a suffixed name
does not end in `/<input>`.

## Tool Discovery (NEW — agents read this)

Non-core tools are **hidden** from ListTools (via SDK `disable()`). Only 51 core tools are visible (out of 150 total).
To find hidden tools: `discover_tools(query="dead code")` → keyword search.
To get full schema: `describe_tools(names=["find_dead_code"])` → returns params with types.
To reveal in ListTools: `describe_tools(names=["find_dead_code"], reveal=true)`.

### Framework tool auto-loading (NEW)
Framework-specific tools are auto-enabled at startup when a signal file is detected at CWD:
- `composer.json` → enables 6 PHP/Yii2 tools (resolve_php_namespace,
  trace_php_event, find_php_views, resolve_php_service, php_security_scan, php_project_audit)
- `build.gradle.kts` / `settings.gradle.kts` / `build.gradle` → enables 5 Kotlin tools
  (find_extension_functions, analyze_sealed_hierarchy, trace_hilt_graph,
  trace_suspend_chain, analyze_kmp_declarations)
- `package.json` with `react`/`next`/`@remix-run/react` dep + `.tsx` files present →
  enables React tools (trace_component_tree, analyze_hooks, analyze_renders)
- `package.json` with `next` dep → enables hidden Next.js tools. The 3 core Next.js
  tools (nextjs_route_map, nextjs_metadata_audit, framework_audit) are always visible.
  The 7 former sub-tools (analyze_nextjs_components, nextjs_audit_server_actions,
  nextjs_api_contract, nextjs_boundary_analyzer, nextjs_link_integrity, nextjs_data_flow,
  nextjs_middleware_coverage) are now accessed via `framework_audit(checks=...)`.
- `package.json` with `hono` / `@hono/zod-openapi` / `@hono/node-server` / `hono-openapi` /
  `chanfana` dep → enables 9 hidden Hono tools (trace_context_flow, extract_api_contract,
  trace_rpc_types, audit_hono_security, visualize_hono_routes, analyze_inline_handler,
  extract_response_types, detect_hono_modules, find_dead_hono_routes). The 2 core Hono
  tools (trace_middleware_chain, analyze_hono_app) are always visible — total 11 Hono
  tools. Phase 2 polish consolidation merged trace_conditional_middleware into
  trace_middleware_chain (only_conditional=true param) and detect_middleware_env_regression
  into audit_hono_security (env-regression rule).

Agents working in framework-specific projects see relevant tools in ListTools from the
first call — no need to run `discover_tools`/`describe_tools` first. Filename-based
config lives in `FRAMEWORK_TOOL_GROUPS`; content-based detection (React, Hono) lives
in `detectAutoLoadTools` at `src/register-tools.ts`.

### search_text ranked mode (NEW)
`search_text(repo, query, ranked=true)` classifies each hit by its containing function, deduplicates (max 2 per function), and ranks by symbol centrality. Returns `TextMatch` with `containing_symbol` field. Saves 1-3 follow-up get_symbol calls. Takes precedence over `auto_group`.

### `codesift dup-check` — duplicated-code gate for new code (2026-10-28)

CLI-only (`src/cli/commands-dup-check.ts`, `src/tools/dup-check-tools.ts`, `dup-check-git.ts`), for
pre-push hooks and review skills. Checks only symbols touching lines ADDED since
`git merge-base <base> HEAD` (working tree, so uncommitted and untracked files count), so existing
clones need no baseline. Reuses `find_clones`' normalisation/hash/similarity (exported from
`clone-tools.ts`; keep them shared — two definitions of "clone" would disagree). Touched files are
re-parsed with `parseOneFile` and REPLACE their index copy in the comparison pool, which is what keeps
an edited or moved function from matching its own previous version. Exit 0 clean / 1 findings / 2
cannot run; unindexed warns + 0 (`--strict` → 2). `cli.ts` now keeps a handler's `process.exitCode`
(it used to force 0). Measured on rdesigner (450k symbols): 6.7–8.8 s wall, ~0.3–0.4 GB RSS.

### Indexing honours .gitignore (2026-10-11)

The walker knew only `IGNORE_DIRS`, never `.gitignore`. On rdesigner **1,147,279 of 1,429,034 symbols
(80%)** were gitignored copies of the source under `zuvo/` — in every worktree's index, its BM25 index and
its call graph (230M edges with tests). `src/utils/walk/gitignore.ts` asks
`git ls-files --others --ignored --exclude-standard --directory` (~0.15 s there); the walker prunes the
result, `index_file` refuses and prunes an ignored file (`excluded_by: ".gitignore"`), the watcher adds it
to its native ignore list, and the partial-walk guard counts now-ignored old files as explained. Tracked
files always stay; no git checkout, no change; `CODESIFT_RESPECT_GITIGNORE=0` turns it off.

### A linked worktree's index is an overlay on a shared base (2026-10-14)

On the sessions host every caretaker worktree of tgm-survey-platform held a **2.5 GB copy** of the
same index (14 of them, 35 GB, ~35 GB more an hour) while each differed from its donor by a handful of
files. The seed (`worktree-seed.ts`) used `VACUUM INTO` a full copy; now `worktree-overlay.ts` writes
an OVERLAY and `storage/sqlite/overlay.ts` makes it read as one index:

- **Base:** a plain donor is snapshotted ONCE per (family, donor commit, donor db) into
  `base-<16hex>.db` beside the indexes — read-only (0444), `journal_mode=DELETE`, never written again.
  Its meta records `base_commit` and `base_dirty` (the donor's git status around the copy), which every
  overlay on it revisits in its catch-up. A donor that is itself an overlay hands over its base and its
  small delta (ids renamed donor → worktree).
- **Views:** on open (`attachOverlay` in TS, `overlay::attach` in Rust — same SQL, a test fails if the
  copies differ) the base is ATTACHed as `ovbase` and TEMP views `symbols` / `files` merge it with
  `main`. SQLite resolves unqualified names in `temp` first, so every reader and writer works unchanged.
- **Copy-on-touch:** the first write to a path copies its base rows into `main` with the SAME rowid and
  masks the path (`overlay_masked`); new rows get rowids from 2^40. A file row written ALONE (a new
  mtime) masks only the file row (`overlay_masked_files`) — otherwise recording mtimes would copy every
  file's symbols.

Constraints the views are shaped by, each measured on a 548,954-symbol index: columns pass through raw
(a computed `id` broke SQLite's rowid merge: a keyset page 2.8 → 236 ms, a full stream 28.7 s), so base
rows keep the base's id prefix and `findSymbolsByRequestedIdsSqlite` tries both prefixes; aggregates
are computed per branch (`countIndexRows`, 12 ms instead of 205); UPSERT on a view is refused, so the
trigger does the upsert. Result: 5.2 MB instead of 802 MB, 0 diffs on every read path including the
native call graph (`scripts/overlay-parity.ts`), `loadIndex` ~2.0 → ~2.1 s.

**Two ways a worktree stops being an overlay, both deliberate:** a whole-index `saveIndex` (masks all
base paths and drops `overlay_base`), and a re-walk that changed more than a quarter of the files
(`deltaFits`). Any smaller re-walk goes through `planOverlayDelta` + `applyIndexDelta` — without that a
second `index_folder` turned a 77 KB overlay into a 13 MB copy. A re-parsed file whose symbols match the
stored ones ids aside keeps the STORED rows, in the index and in the BM25 build, so search hits name
ids the store holds.

**The seed records this tree's own mtimes, after the catch-up, never before.** The base carries the
donor's mtimes, so without them every walk re-parsed the whole tree and `index_file` never
short-circuited. They are observed during the seed (before the catch-up) and written by the catch-up
after its re-reads, skipping the files it re-read: written earlier, `index_file` in the catch-up saw a
matching mtime and kept the donor's symbols for an uncommitted edit (found end to end, AP2).

The base is ATTACHed as a read-only `file:` URI (`mode=ro`): a plain ATTACH re-creates a vanished base
EMPTY (and every later open then takes it for the base) and leaves it writable to root. A base that
cannot be opened, is not an index, or is itself an overlay is `OVERLAY_BASE_MISSING` (TS) /
`CANTOPEN` (Rust), never an empty index; `index_folder` discards such an overlay and seeds again. New
rows are numbered above the base's largest rowid as well as 2^40 (a former overlay used as a donor
already has rows up there). A base is published with `link()`, never `rename()`, so a concurrent seed
cannot replace one overlays already read; reusing a base touches its mtime so `prune`'s one-hour guard
covers the seed in flight; and a donor whose `git status` fails gets no base at all (its dirty list
would be baked in empty). The base renames `parent` ids along with `id`. `prune` keeps a base while any `*.index.db`
points at it, for 1 h after it is written, and deletes nothing if an index database cannot be read.
Vectors cloned into a seeded worktree are rebased to the BASE prefix (most rows carry it). The Rust
store embeds the SQL — after changing it, rebuild the addon (`npm run build:native`).

**The triggers need a SQLite that accepts `main.<table>` in a TEMP trigger: 3.53 does (Node 24, the
Rust store), 3.51 does not (node:sqlite on Node 22: "qualified table names are not allowed …").**
`overlayWritesSupported` probes it once per SQLite. Without it the seed declines (a full index runs),
a re-walk writes the whole index (the overlay becomes plain), and an overlay another process made
opens with its views only. CI runs Node 24 (since 2026-10-15; it was 22, where the overlay suites
skipped). The one seed test for the decline path runs only on a Node 22 SQLite — run it on the farm
with Node 22 when touching that path.

### index_folder sanity check is now visible + self-healing (NEW)
When a re-walk finds <50% of the previously indexed file count, index_folder keeps the old index — but now returns `status: "rejected_partial"` + `reason` + `hint` instead of silently echoing the old counts as success (pre-fix this skipped saveIndex AND registerRepo, so the repo could vanish from the registry while the tool reported OK). Before rejecting, it samples the old index's paths on disk: if ≥50% no longer exist (e.g. deleted `.worktrees/` swept by an older walker), the old index is treated as stale and the new one is accepted (auto-heal — breaks the poisoned-baseline deadlock where every honest reindex was rejected forever).

### Anonymous retro rollups ride the codesift telemetry channel (0.14.0)

`/ingest/zuvo` is token-gated and its sender ships over SSH to a tailnet address, so it has exactly
ONE reporting install; `/ingest/codesift` is open and anonymous and has eleven. Retros therefore ride
the codesift L1 payload (`retros[]`, built in `telemetry/retro-aggregator.ts`, allowlisted in
`sanitizer.ts`). Five of the 17 retro columns — project, branch, commit sha, and the free-text note —
are **never read**, not read-then-scrubbed; anonymity by omission survives a format change, scrubbing
does not. Non-enum-shaped values collapse to `"other"` (retros.log is a plain text file anything can
append to). Medians, not sums, so total workload does not leak. The key is OMITTED when empty —
absent means "no zuvo installed", `[]` would mean "zuvo ran and produced nothing". The first-run
notice is the consent and `tests/storage/telemetry-retros.test.ts` fails if the payload can emit a
dimension the notice does not name.

### Multi-host usage telemetry (NEW)
Every usage.jsonl entry now carries `host` (os.hostname(), override via `CODESIFT_HOST_TAG`). Logs pulled from other machines into `~/.codesift/usage-remote/<host>.jsonl` (see `scripts/sync-usage-remote.sh` + cron) are merged by `usage_stats` (new `host` filter param, `hosts` breakdown in stats/report) and by the dashboard (Usage by Host section on /analytics). Entries predating the field inherit the local hostname or the remote file's name stem.

**Pulling is not enough once work moves to a second machine (2026-10-01).** Measured here: the
sessions host had 2,358 entries of its own (host-id `ryzen-dev`, 1,684 of them that day) and the Mac
had **no `usage-remote/` directory at all** — nothing was scheduled anywhere, so every analysis of
"what this fleet does" was silently one machine's. `--both` (or `CODESIFT_SYNC_BOTH=1`) adds the push
direction: this machine's log lands on the peer as `usage-remote/<our host-id>.jsonl`.

One scheduler does both directions on purpose. The pair cannot be symmetric — the Mac runs no sshd
(the sessions host gets `connection refused` on :22), so only the machine that can reach the other
can initiate. The push writes **only** into the peer's `usage-remote/`, never its `usage.jsonl`, and
refuses a peer whose `host-id` equals ours, because a host appearing in its own remote dir makes
every reader count those calls twice. Verified after the first run: 0 duplicate
`(ts, tool, session_id)` between the local log and the pulled file.

Cost is in the delta, not the file: a repeat push of a 44.8 MB log sent **66 bytes in 6.4 s**, so no
append-mode optimisation is warranted (`--append` measured 5.2 s — the difference is the SSH
handshake, and it would trade atomicity for nothing).

**The hub also relays.** Pushing only our own log makes a star that only the hub can read: measured
2026-10-01, the Mac saw 4 hosts and the sessions host saw 2, because the farm hosts' logs reach the
hub and stop there. `--both` therefore fans out every file already pulled into `usage-remote/`,
skipping the one belonging to that peer (the double-count guard, applied to the filename). After it,
all four machines report the same fleet; the two farm hosts have no `codesift` on PATH for `tf`, so
verify those by their `usage-remote/` contents rather than by `codesift stats`.

**The peer list is the ssh ALIAS, and on a farm host the alias decides whether you find the data at
all.** codesift runs as `tf` on waw-tf and ryzen-tf — `/home/tf/.codesift`, 160 and 63 entries — and
root's home there has no `.codesift` whatsoever, so syncing through the `waw` / `ryzen` (root)
aliases finds nothing and reports success. Measured 2026-10-01:

| alias | login | tailnet | log | host tag |
|---|---|---|---|---|
| `ryzen-dev` | `greglas@ryzen-old-1` | 100.126.186.15 | `~/.codesift` | `ryzen-dev` |
| `ryzen-tf` | `tf@ryzen-tf` | 100.108.105.19 | `/home/tf/.codesift` | `ryzen-tf` |
| `waw-tf` | `tf@waw-tf` | 100.88.49.119 | `/home/tf/.codesift` | `waw-tf` |

**Identify these boxes by tailnet address, never by `hostname`:** ryzen-old-1 still answers
`ryzen-tf` after the hardware swap, so two different machines report one name — and the one whose
name is wrong is the one most sessions run on. Its codesift rows are correct only because
`<dataDir>/host-id` there says `ryzen-dev`; anything deriving a tag from `hostname` (zuvo's retro
sender does) labels it `ryzen-tf`.

### Progressive response shortening (NEW)
Large responses auto-cascade: >52.5K chars → compact format, >87.5K → counts only, >105K → hard truncate. Skipped when `detail_level` or `token_budget` is explicitly set. Annotation `[compact]` or `[counts]` prepended.

### CLI hooks (NEW)
`codesift setup claude --hooks` installs PreToolUse (redirect Read on large code files to CodeSift; `precheck-write`: a new production file needs a lookup of specific words of 3+ characters from its name or folder since the last prompt; the CLI launcher fails open on a 1 s wall-clock budget, including process startup and synchronous work; the existing-code hint has a separate 400 ms cap, `src/cli/hooks/search-first.ts`), PostToolUse (auto index-file after Edit/Write), SessionStart (inject CodeSift availability prompt + wiki project overview), and PreCompact (inject session snapshot before context compaction). `codesift setup codex --hooks` installs only the `apply_patch` entry for `precheck-write` in `~/.codex/hooks.json` (Codex creates files through patches; its hook payload carries the patch in `tool_input.command` and `transcript_path` is the rollout; Codex asks the owner to trust a new hook once). Hooks go to `~/.claude/settings.json` (user-level `settings.local.json` is NOT read by Claude Code — versions ≤0.8.9 wrote there, leaving all hooks dead; setup now migrates legacy entries out).

The `precheck-bash` hook lexes the command instead of regex-matching the raw string
(`lexShellSegments` in `src/cli/hooks/pre-tool-use.ts`). Two false positives it used to hit: quoted
text was read as shell code, so any command that merely *mentioned* a search tool was redirected
(`echo "use rg instead"`, a python/node script passed via `-c` or a heredoc whose source contains
`'rg'`); and flags were matched line-wide, so `grep -ic x "$f" | sort -rn` read as a recursive grep
because of `sort`'s `-rn`. Quoted regions are now inert for splitting but keep their text (so
`"rg" "TODO"` is still ripgrep), heredoc bodies are skipped, `$(...)` still splits into its own
segment, and flags only count on unquoted tokens of the invocation that owns them.

### Wiki auto-update + agent access (NEW)
The wiki is kept fresh and surfaced to agents automatically — no manual `wiki-generate` needed once a wiki exists:
- **Auto-update**: `handlePostindexFile` (PostToolUse Write|Edit) spawns a detached, throttled `wiki-generate` after re-indexing — never blocks the agent. Gated to keep CPU cost negligible: (1) wiki manifest must already exist (never auto-creates), (2) **structural trigger** — only regenerates when the edited file is NOT in the manifest's `file_to_community` (a new file = structure changed); edits to known files skip regen since the overview won't change, so the common case costs nothing, (3) **size gate** — skips repos with > `CODESIFT_WIKI_AUTO_REGEN_MAX_FILES` files (default 5000; huge repos are manual-only), (4) throttle `WIKI_REGEN_DEBOUNCE_MS` = 30 min/repo via `wiki-regen-debounce.json`. Opt out: `CODESIFT_WIKI_AUTO_REGEN=0`. `git_commit` in the manifest is now captured from real HEAD (was hardcoded "unknown") to power the staleness hint.
- **SessionStart overview**: `handleSessionStart` appends a compact project overview (stack, entry points, modules + one-line descriptions, top gotchas, staleness hint) built from the v2 manifest `project`/`modules` blocks via `tryLoadProjectOverview`. v1/missing manifest → static prompt only. Budget `CODESIFT_WIKI_OVERVIEW_MAX_CHARS` (default 1800). Opt out: `CODESIFT_WIKI_OVERVIEW=0`.
- **Per-file summary**: `precheck-read` still injects the community `.summary.md` when an agent reads a small file (unchanged).
- **Telemetry**: both hooks log to `usage.jsonl` (same shape as MCP tool events) — `wiki_overview_injected` (SessionStart, with module count + char budget) and `wiki_auto_regen` (PostToolUse, with trigger file). Surfaces in `usage_stats` / `grep`, so wiki adoption is measurable. Opt out: `CODESIFT_WIKI_TELEMETRY=0`.
- `codesift wiki-generate` now auto-resolves the repo from CWD when no repo id is passed (the hook relies on this).

## Release & Install

### Building and publishing a new version
```bash
npm run build                    # compile TypeScript → dist/
npm version patch                # or: minor / major (bumps package.json + git tag)
npm publish --ignore-scripts     # publish to npm (requires OTP)
git push origin main --tags      # push commits + tag to GitHub
```

### Installing (for users)
```bash
npm install -g codesift-mcp      # install globally (always gets latest)
codesift setup all               # configure all platforms (Claude, Codex, Cursor, Gemini, Antigravity)
```

Or per-platform: `codesift setup claude`, `codesift setup codex`, `codesift setup cursor`, `codesift setup gemini`.

No version number needed — `npm install -g codesift-mcp` always installs latest. MCP configs use `npx -y codesift-mcp` which also auto-updates.

## After adding/changing features — update checklist

When you add a new tool, change tool count, update benchmarks, or modify behavior:

1. **This repo (codesift-mcp):**
   - `src/instructions.ts` — update if ALWAYS/NEVER rules or hint codes changed
   - `rules/codesift.md` + `rules/codesift.mdc` + `rules/codex.md` + `rules/gemini.md` — update tool mapping
   - `CLAUDE.md` — update architecture section, tool count
   - `README.md` — update tool count, benchmarks, feature table
   - `src/register-tools/annotations.ts` — classify the tool (read-only, writer, destructive, open
     world). An unclassified tool sends no MCP annotations and fails
     `tests/tools/register/tool-annotations.test.ts`. A tool that writes anything (a profile file, the
     tool list via `enableToolByName`) is not read-only; one that calls a network service is open world.
   - Bump version + publish: see "Release & Install" above

2. **Website (../codesift-website):**
   - `public/llms.txt` — update features, install instructions, tool count
   - `public/llms-full.txt` — update header, add new articles
   - Components with tool count: Hero, FeatureGrid, Footer, Problem, Nav, Pricing, BaseLayout
   - Pages: index, tools/index, how-it-works, benchmarks, articles/index
   - Build + deploy: `npm run build && wrangler pages deploy dist --project-name codesift-website --commit-dirty=true`

3. **Quick grep to find all places with a number (e.g., tool count):**
   ```bash
   grep -rn "150 tools\|150 MCP" src/ ../codesift-website/src/
   ```

## Architecture

**146 MCP tools** (51 core + 95 discoverable; see "Host compatibility" below for the 12 front-loaded on frozen-list hosts) | **`analyze_complexity` language gating (2026-07-30)**: branch/nesting patterns are selected per file language — Kotlin's Elvis `?:` and PHP's `foreach`/`match(` used to be matched in every language, so a 126-field NestJS DTO scored `cyclomatic_complexity=82` with `max_nesting_depth=0` (one branch per `field?: T`) and was queued for a refactor it did not need. The ternary regex now also excludes `??`, `?.` and `?->`. | **43 React patterns + Tier 8 (May 2026)**: `preprocess: "strip-comments-strings"` declarative field on `BUILTIN_PATTERNS` entries — opted in for `dangerously-set-html`, `direct-dom-access`, `react19-useoptimistic-no-transition`, `empty-catch`, `any-type`, `console-log`. Single-pass 7-state-machine source stripper in `src/utils/source-stripper.ts` strips comments, string/template/regex literals before regex match (preserves character positions, keyword-aware regex context for `return /x/`/`throw /x/`/`case /x/`). Closes Tier 7 R-2.1 known limit (comment-embedded transition tokens). | Tier 7 May 2026: 3 regex bugfixes (useOptimistic, setstate-loop, server-action) + cross-file Suspense ancestor walker (`findSuspenseAncestor`, `findLazyComponentsWithoutSuspense`). | Tier 6 May 2026 added 9 patterns (derived-state-reducer, derived-state-custom-setter, stale-closure-toggle, stale-closure-broken-functional, context-provider-value-via-variable, context-provider-value-inline-destructured, react-lazy-no-suspense-same-file, rsc-non-serializable-prop-deep, error-boundary-incomplete) + full severity migration on existing 29 patterns. | Tier 5 May 2026 added derived-state, stale-closure-setstate, context-provider-value-inline, jsx-no-target-blank, button-no-type + `prop_chain_depth` render-tree-depth metric on `analyze_renders` + severity-aware `react_quickstart` bucketing + declarative `postFilter` field | tree-sitter AST + BM25F + semantic search + LSP bridge + conversation search + secret detection + session-aware context + **hybrid tool routing** (`plan_turn` — 5-signal WRR ranker: BM25 + identity + semantic + usage-freq + framework boost; first MCP tool to combine data-first routing with tool recommendations) + **Python deep intelligence** (11 Python tools: `get_model_graph` Django/SQLAlchemy ORM, `get_test_fixtures` pytest fixture graph, `find_framework_wiring` Django signals/Celery tasks/middleware, `run_ruff` with symbol correlation, `parse_pyproject`, `find_python_callers` cross-module tracing, `analyze_django_settings` 15 security checks, `run_mypy`/`run_pyright` type checking, `analyze_python_deps` PyPI+OSV; `trace_celery_chain` and `find_python_circular_imports` absorbed into `python_audit`; plus 17 anti-patterns in search_patterns + Flask/FastAPI/Django in trace_route) + **NestJS intelligence** (`nest_audit` composite — 14 sub-tools consolidated into single meta-tool with `checks=` parameter) + **Astro deep intelligence** (7 core tools: island hydration audit with AH01-AH12 scoring, route map, config analysis, actions audit, migration check, content collections, template parsing) + **Next.js Tier-1 intelligence** (route map, metadata audit, `framework_audit` meta-tool — 7 sub-tools consolidated into `framework_audit(checks=...)`) + **Hono Phase 2 intelligence** (11 tools after polish consolidation: `analyze_hono_app` meta-tool, `trace_middleware_chain` with `only_conditional` filter, `trace_context_flow`, `extract_api_contract`, `trace_rpc_types`, `audit_hono_security` with env-regression rule, `visualize_hono_routes`, `analyze_inline_handler`, `extract_response_types`, `detect_hono_modules`, `find_dead_hono_routes`) + **PHP/Yii2 intelligence** (6 tools: PSR-4 edges, PHPDoc synthesis, security scan, project audit with N+1/god-model/ActiveRecord checks via `php_project_audit(checks=...)`) + **SQL intelligence** (schema analysis, schema complexity, migration linting, DML safety scanner, orphan tables, query tracing, drift detection) + **Kotlin Wave 2** (Kotest DSL, Gradle KTS, Hilt DI graph, coroutine chain, KMP expect/actual) + **Kotlin Wave 3** (Compose component tree `trace_compose_tree`, recomposition analysis `analyze_compose_recomposition`, Room schema graph `trace_room_schema`, kotlinx.serialization contract `extract_kotlin_serialization_contract`, Flow operator chain `trace_flow_chain`, 3 Compose anti-patterns) + **Dependency audit** (`dependency_audit` composite: vulns + licenses + freshness + lockfile) + **Prisma schema analysis** (`analyze_prisma_schema` via @mrleebo/prisma-ast — FK index coverage, soft-delete detection, status-as-String warnings)

## Tool breakdown by category (150 total)

| Category | Count | Examples |
|----------|------:|----------|
| analysis | 70 | find_dead_code, find_perf_hotspots, audit_scan, dependency_audit, analyze_prisma_schema, migration_lint, Python/SQL/React/Hono/Next.js/Astro/Kotlin tools |
| meta | 11 | index_status, analyze_project, get_extractor_versions, discover_tools, describe_tools, usage_stats, session tools |
| architecture | 7 | detect_communities, check_boundaries, fan_in_fan_out, co_change_analysis, architecture_summary, classify_roles, ast_query |
| search | 6 | search_text, search_symbols, codebase_retrieval, semantic_search, suggest_queries, find_and_show |
| graph | 6 | trace_call_chain, impact_analysis, trace_route, find_references, find_circular_deps, get_call_hierarchy |
| conversations | 6 | index_conversations, search_conversations, search_all_conversations, find_conversations_for_symbol |
| security | 6 | scan_secrets, taint_trace, php_security_scan, audit_hono_security |
| indexing | 5 | index_folder, index_file, index_repo, list_repos, invalidate_cache |
| outline | 4 | get_file_outline, get_file_tree, get_repo_outline, get_symbols_overview |
| symbols | 4 | get_symbol, get_symbols, get_context_bundle, get_type_info |
| lsp | 4 | go_to_definition, get_type_info, rename_symbol, get_call_hierarchy |
| diff | 3 | diff_outline, changed_symbols, review_diff |
| reporting | 3 | generate_report, generate_claude_md, usage_stats |
| context | 2 | assemble_context, get_knowledge_map |
| patterns | 2 | search_patterns, list_patterns |
| session | 2 | get_session_snapshot, get_session_context |
| nestjs | 1 | nest_audit (14 sub-tools consolidated into single meta-tool with `checks=` param) |
| navigation | 1 | go_to_definition |
| **discovery** | **1** | **`plan_turn` — hybrid data+tool routing concierge** |

## Source layout

**src/tools/** (103 files) — MCP tool handlers. Key composites: `plan-turn-tools.ts` (query parser + planTurn handler + formatPlanTurnResult), `audit-tools.ts` (5-gate composite audit_scan), `review-diff-tools.ts` (10-check composite), `architecture-tools.ts` (communities + coupling + circular deps + LOC + entry points), `coupling-tools.ts` (fan_in_fan_out + co_change_analysis + shared computeCoChangePairs), `perf-tools.ts` (6 perf anti-pattern scanners with balanced-brace loop body extraction), `query-tools.ts` (Prisma→SQL explain), `status-tools.ts` (index status check), `dependency-audit-tools.ts` (4-check composite: vulns + licenses + freshness + lockfile), `migration-lint-tools.ts` (squawk wrapper), `prisma-schema-tools.ts` (AST-based schema analysis), `agent-config-tools.ts` (CLAUDE.md stale-ref auditor), `test-impact-tools.ts` (changed files → tests with confidence), `nextjs-*.ts` (13 Next.js files), `hono-*.ts` (13 Hono files), `php-tools.ts` (6 PHP/Yii2 tools), `python-*.ts` (13 Python deep-intelligence files), `astro-*.ts` (7 Astro files), `react-tools.ts`, `kotlin-tools.ts`, `compose-tools.ts`, `room-tools.ts`, `sql-tools.ts`.
**src/lsp/** (4 files) — LSP bridge (6 languages)
**src/parser/extractors/** (17 files) — Language extractors: `_shared.ts`, `typescript.ts` (shared TS+JS walker — handles `field_definition` for JS class fields incl. `#private`/`static`, `class_static_block` as `<static>` method, `generator_function_declaration` with `meta.generator: true`, object-literal methods + arrow pairs, CommonJS exports: `module.exports = X / { foo, bar } / fn`, `module.exports.X = …`, `exports.X = …`), `javascript.ts` (delegates to TS walker — covers same JS-specific node types since v2.1.0), `python.ts` (full — async def, @dataclass/@property/@classmethod/@staticmethod/@abstractmethod, dunder methods tagged via meta, module constants, __all__ exports, superclasses, dataclass fields, nested class walk, iterative walk with depth cap 200), `go.ts`, `rust.ts`, `prisma.ts`, `markdown.ts`, `astro.ts`, `conversation.ts`, `kotlin.ts` (with Kotest DSL + KMP expect/actual + @Annotation surfacing), `gradle-kts.ts` (structured plugins/dependencies/config extraction for `*.gradle.kts`), `php.ts`, `hono.ts`, `hono-model.ts`, `hono-inline-analyzer.ts`, `sql.ts`. **Kotlin is NOT a stub** — it has a tree-sitter grammar and a real extractor, like TS/Python/Go/Rust/PHP; see "Which languages actually have symbols" below. Text-stub languages indexed without symbol extraction (the authoritative list is `EXTENSION_LANGUAGE_MAP` in `parser-manager.ts`): swift, dart, scala, clojure/cljs, elixir, lua, zig, nim, `.gradle`, sbt, html.
**src/storage/** (16 files + `sqlite/` 8) — Index persistence, embeddings, usage tracker, watcher, session-state (compaction survival), **per-language `extractor_version` cache invalidation** (mismatch vs current EXTRACTOR_VERSIONS forces reindex so schema bumps don't leave stale symbols behind). `sqlite-index-store.ts` is a **re-export facade only** (22 named exports, explicit list — never `export *`); the SQLite backend lives in `src/storage/sqlite/`: `runtime.ts` (is node:sqlite present + the memoised ctor), `errors.ts` (operational fault vs "nothing indexed"), `schema.ts` (DDL + v1→v2 migration as inert SQL), `rows.ts` (row↔domain mapping + byte accounting), `connection.ts` (open/close/cache, migration, meta k/v), `meta.ts` (optional meta fields + `IndexSummary`), `index-io.ts` (whole-index read/write), `accessors.ts` (narrow reads). **Two bindings must stay single-instance**: `sqliteCtor` only in `runtime.ts`, `connections` only in `connection.ts` — ESM gives one instance per module, so re-exporting is safe and re-declaring forks the state into a `closeIndexDb` that closes a handle someone else still hands out. `tests/storage/sqlite-module-state.test.ts` fails on exactly that fork (its cross-module cases; the same-module ones only bite if `connection.ts` is split further).
**src/retrieval/** (5 files) — codebase_retrieval batch engine, semantic/hybrid search
**src/search/** (6 files) — BM25F index with centrality bonus, semantic embeddings, chunker, cross-encoder reranker; **`tool-ranker.ts`** — 5-signal WRR ranker (lexical W=1.0, identity W=2.0, semantic W=0.8, structural W=0.4, framework W=0.6) for `plan_turn`, with SHA-1 fingerprint cache + graceful BM25-only fallback when no embedding API key. **Local embeddings default** (May 2026): `LocalProvider` in `src/search/semantic.ts` uses `nomic-ai/nomic-embed-text-v1.5` via `@huggingface/transformers` v3 ONNX pipeline (`dtype: "q8"`, 768d, mean pooled, normalized) — zero-config, no API key required. Provider precedence: explicit `CODESIFT_EMBEDDING_PROVIDER` → Voyage key → OpenAI key → Ollama URL → local. Opt-out via `CODESIFT_DISABLE_LOCAL_EMBEDDINGS=true`. **Task-aware prefixes**: `EmbeddingMode = "document" | "query"` propagates through `provider.embed()` callers; nomic + E5 families auto-prepend `search_document:`/`search_query:` (or `passage:`/`query:`) per HF model card so retrieval quality matches remote providers
**src/utils/** (9 files) — Import graph (TS/JS/PHP/Kotlin/**Python**), glob, walk, git validation; python-imports.ts (tree-sitter AST extraction) + python-import-resolver.ts (package-aware resolution with `src/` layout detection) + language-detect.ts (startup file-tree scan for language-gated tool registration)
**src/cli/** (5 files) — CLI commands + hooks.ts (PreToolUse/PostToolUse/PreCompact)
**src/formatters-shortening.ts** — Compact/counts formatters for progressive cascade
**src/instructions.ts** — CODESIFT_INSTRUCTIONS (~1.5K tok) sent via MCP instructions field
**rules/** — Platform-specific rules (codesift.md, codesift.mdc, codex.md, gemini.md)
**tests/** (431 files, 5859 tests — 5851 pass, 8 skipped; measured 2026-08-18) — Vitest with `exactOptionalPropertyTypes: true`

## Which languages actually have symbols — and the two ways agents get this wrong (2026-09-18)

Both failure modes below were observed in one external agent run on a Kotlin/Android repo. Neither
is a tool fault: in both cases CodeSift reported the truth and the agent drew the opposite
conclusion from documentation that was stale or silent. Both end the same way — the agent announces
it is "skipping CodeSift" and falls back to reading files by hand, which is the expensive path this
whole server exists to remove.

**"Kotlin is only a stub" is false.** The authoritative source is `EXTENSION_LANGUAGE_MAP` in
`parser-manager.ts` plus the `switch` in `symbol-extractor.ts`, not any prose:

| tier | languages | what you get |
|---|---|---|
| tree-sitter grammar + dedicated extractor | TypeScript/TSX, JavaScript, Python, Go, Rust, **Kotlin** (`.kt`/`.kts`), Gradle KTS (`.gradle.kts`), PHP | full symbols, call graph, references, `analyze_complexity`, language tools |
| grammar, generic extractor | Java, Ruby, CSS | symbols via `extractGenericSymbols` |
| regex / custom extractor, no grammar | Astro, Prisma, Markdown, SQL, Hono model, conversations | symbols, narrower |
| `text_stub` / `config` — **no symbol extraction** | swift, dart, scala, clojure, elixir, lua, zig, nim, `.gradle`, sbt, html, json/yaml/toml/ini/env | file is indexed: `get_file_tree`, `search_text`, `scan_secrets` work; `search_symbols` does not |

Kotlin additionally has ~10 dedicated tools (Compose tree + recomposition, Room, Hilt, Flow chain,
KMP, Kotest, 6 anti-patterns) that auto-enable on `build.gradle.kts`. **Never infer the tier from a
heading, a rules file, or this table alone — `index_status` returns the per-repo language breakdown
and the `text_stub` list for the repo in front of you.** That is the check, and it costs one call.

**A stale index is a reindex trigger, not a reason to skip CodeSift.** `index_status` reports
`commit.indexed`, `commit.head`, `commit.matches` and `commit.files_changed` precisely so an agent
can tell "index is from another commit" from "index cannot be established" (`e6b1d33`). Reading
`files_changed: 235` as "CodeSift is unusable here" inverts the intent: the fix is
`index_folder(path=<root>)` once — seconds to minutes — after which every answer is current. Falling
back to `grep` instead costs more, on every subsequent question, and gives up the call graph
entirely. The one case where an old index is genuinely unusable is a **linked worktree**, and there
the fix is also `index_folder`, not a fallback (see ALWAYS/NEVER in `rules/codesift.md`).

**`analyze_complexity` IS regex over each symbol's source**, in every language — not AST, not
Kotlin-specific (`complexity-tools.ts:49`, language-gated pattern sets since 2026-07-30). Reporting
that as a Kotlin caveat implies the other languages are AST-scored; they are not. It is a ranking
signal, and the docs should keep calling it that.

## Host compatibility — frozen tool lists (Codex)

`describe_tools(reveal=true)` enables a hidden tool and emits `notifications/tools/list_changed`.
Claude Code honours that; the **Codex MCP bridge does not** — the reveal succeeds, the tool appears
in discovery, and it is still not callable. Measured 2026-07-30 across 13 Codex sessions: 35 reveal
calls, zero revealed tools ever invoked, runs falling back to 318 `rg` + 75 `find` shell calls and
reporting `BLOCKED_INFRA` / `INCOMPLETE`.

Fix (`server.ts` `oninitialized` → `frontLoadHiddenToolsForFrozenHost`): on such hosts the **entire
language-appropriate surface** is enabled inside the `initialized` notification — the last window
before the client's first `tools/list`. Not just a shortlist: on a host that cannot reveal, any tool
left disabled is unreachable for the whole session. It is affordable precisely there because Codex
defers MCP tool schemas *and names*, surfacing them only through ToolSearch, so they never enter the
prompt (verified in the 2026-07-30 logs: codesift tool names appear only in `tool_search_output`).
`FROZEN_LIST_FALLBACK_TOOL_NAMES` remains as the must-be-reachable set a narrowing regression fails
against. `describe_tools(reveal=true)` returns `reveal_ineffective` + `reveal_note` there, and
`plan_turn` returns an empty `reveal_required` with no `[hidden]` marks (`isToolHiddenForHost`).

Handshake probe (spawn `dist/server.js`, initialize as a given client, read the first `tools/list`):
claude-code 60 · unknown-client 60 · codex-mcp-client 181 · TypeScript-only project on codex 148.

**Run that probe with `env -u CLAUDE_CODE_ENTRYPOINT` or it lies.** `oninitialized` computes
`envPlatform !== "unknown" ? envPlatform : clientPlatform` (`server.ts:476`), so the ENV wins over
`clientInfo`. A probe launched from inside a Claude Code session inherits `CLAUDE_CODE_ENTRYPOINT`,
`detectPlatform()` returns `claude`, and `codex-mcp-client` answers **60** — the exact signature of
"front-loading is broken", from a build where it works. Measured 2026-08-17: 60 with the variable
present, 181 with `env -u`, on the same binary minutes apart. The stderr line names the platform it
decided on (`[codesift] claude does not refresh…`), so read it before trusting a probe's count.
Two more artifacts of probing by hand: piping stdout into `head` closes the pipe and the server
reports `transport error … EPIPE` / `parent gone` — that is the harness, not a fault; and forced
front-loading emits one `notifications/tools/list_changed` per revealed tool (179 of them), which
trips `MaxListenersExceededWarning` on the socket.

**These names are deliberately NOT in `CORE_TOOL_NAMES`.** Commit 3e1ec6c ("revert agent-visible
changes that broke CodeSift adoption (>90% drop)") found that growing the default ListTools
depressed adoption on Claude Code, so the core list stays byte-identical there. Host detection is an
explicit allowlist (`FROZEN_TOOL_LIST_PLATFORMS`); unknown hosts are assumed to honour the
notification. Override for undetectable hosts: `CODESIFT_STATIC_TOOL_LIST=1|0`.

Note: Codex's `ToolSearch(query="select:<names>")` answers with a semantic sample of the namespace
rather than the requested names (a 20-name query returned 20–25 tools, none of them requested,
including always-visible core tools the same session called successfully). That is client-side and
not fixable here — it is why front-loading, not a preload protocol, is the fix.

### ESM: never call bare `require()`

The package is `"type": "module"`, so a bare `require()` throws at runtime. Two places did, and both
failed silently because the call sites swallowed the error:

- `detectProjectLanguagesSync` — `registerTools` caught the throw and fell into its "on failure,
  enable everything" branch, so **`requiresLanguage` gating was dead**: every project looked like it
  contained every language. Invisible while non-core tools were hidden anyway; front-loading on
  Codex exposed it (a TypeScript-only repo was getting the full Python/PHP/Kotlin surface).
- `resolveMcpServerEntry` (`src/cli/setup/mcp.ts`) — both `which` lookups threw, so `codesift setup`
  **always** wrote the `npx -y codesift-mcp` fallback even with a global install present.

Unit tests did not catch either: vitest provides a CJS interop shim, so `require` resolves under
test and only breaks under plain Node. The guard is the source-level invariant in
`tests/utils/language-detect.test.ts` ("no src module calls require() without createRequire"),
which strips comments/strings first and exempts `createRequire`-derived calls (`server.ts`).

## Index write cost (measured 2026-07-30)

The index is **one JSON blob per repo**, and `saveIncremental` does a full
`loadIndex` + `saveIndex` per changed file. Measured on the live indexes:

| repo | index | read+parse+stringify | observed `index_file` median |
|---|---:|---:|---:|
| tgm-survey-platform | 262 MB | 1854 ms | 3711 ms |
| translation-qa | 130 MB | 849 ms | 1218 ms |
| codesift | 26 MB | 169 ms | 131 ms |

Telemetry over 10,613 `index_file` calls: 235 ms median overall, p90 6.2 s,
p99 29 s, **7.5 h of wall clock**. The documented "9ms" is the *unchanged-file*
short-circuit, not the write path.

Mitigation shipped: `enqueueIndexMutation` folds every queued mutation for one
index into a single load+save, so a burst of N concurrent edits costs one
rewrite instead of N (`getIndexWriteCountForTesting` exists because ESM forbids
spying on `node:fs/promises`). **This only helps concurrent bursts** — an agent
that awaits each `index_file` before the next still pays the full cycle per file,
and the CLI hook (`codesift postindex-file`) is a fresh process each time, so it
cannot batch at all.

**Both remaining costs are now fixed by the format change (ADR-003, 2026-08-02).**
The index is a per-repo SQLite database (`<hash>.index.db`) with normalized
`files` / `symbols` tables, via the built-in `node:sqlite` in WAL mode:
- `file-indexer` reads one file's `mtime_ms` through `getFileEntry` — one indexed
  row, not a whole-blob parse (was two full parses per first-touch edit).
- The in-memory index cache is now **safe**: `PRAGMA data_version` moves when
  another connection commits, which is the cross-process signal a plain JSON file
  never had. Our own writes invalidate explicitly (data_version does not move for
  the connection that wrote).

Measured on a 4k-file / 32k-symbol index: `saveIncremental` 10.8× faster, per-file
mtime read ~2500× faster, warm `loadIndex` ~17800× faster. Cold `loadIndex` (once
per process) and full `saveIndex` (once per reindex) are 2–3× *slower* — rebuilding
objects from rows costs more than one big `JSON.parse`. Deliberate trade: the
frequent paths win, the rare ones pay.

JSON remains the backend on Node < 22.5 (no `node:sqlite`; engines floor stays
`>=20`) and as the rollback target. `CODESIFT_INDEX_BACKEND=json|sqlite` pins the
choice; unset auto-detects. Existing JSON indexes migrate on first touch and the
`.json` file is **never deleted**, so rollback always has something to roll back to.

## Storage hygiene

`saveEmbeddings` / `saveChunkEmbeddings` write `<target>.tmp.<timestamp>` then
rename. A process killed mid-write (SIGKILL, the stdio-disconnect exit path, OOM,
machine sleep) never runs the writer's own cleanup, and the timestamped name is
never reused — so orphans accumulate forever: **100 files / 5.0 GB** in
`~/.codesift` by 2026-07-30, against 21.9 GB of live embeddings.
`cleanupOrphanTempFiles` (in `storage/_shared.ts`) sweeps siblings older than 1 h
at the start of each save; the age guard is what keeps it from touching a
concurrent writer's in-flight file.

### Three ways that sweep was unreachable, and the growth loop above it (2026-09-27)

By 2026-09-27 the data dir was **141 GB** with **149 temp files holding 11.15 GB**, the oldest from
31 July — a day after a `prune` that had run and reported success. Nothing about that was a missing
mechanism; all three cleanup paths existed and each was blocked separately:

- **`bm25-store` and `edge-cache` never called the sweeper.** They were the only large-artifact
  writers that did not, and they held **6.93 of the 7.17 GB** of `.tmp.*`. They now call it.
- **`writerPidIsAlive` parsed only `.generation.<pid>.`**, so those two writers' `.tmp.<pid>` shape
  read as a dead writer. Adding a sweep without teaching it that shape would have deleted a LIVE
  1.7 GB bm25 write: the hour guard is not enough when the daemon's event loop is 38 s late. The
  trust is bounded by `PID_TRUST_WINDOW_MS` (24 h) because **pids recycle** — macOS wraps at 99,999,
  and an unrelated live process would otherwise pin an abandoned write forever.
- **`prune` skipped the tail before it could see it.** `artifactPattern()` grew `.tmp.*` /
  `.generation.*` arms so these could be reclaimed, and the `live.has(hash)` check above the sweep
  made those arms reachable only for a repo being de-registered in the same run. **1,507 of 1,511
  registry roots were present**, so that was essentially every repo. A temp file is never live data —
  readers open the target name, never the tail — so it is now judged by age and writer liveness, not
  registry membership.

**The shared embedding cache was a growth LOOP, not a leak.** The read side stops at
`sharedCacheBudgetBytes()` (256 MB here) and `appendSharedCache` dedups against the map that read
produced — so every key past the budget is invisible to every process that opens the file, and is
appended again on the next pass. Measured:

| `shared-embeddings.v2.bin` | |
|---|---|
| file | 12.97 GB · 3,309,550 records |
| read window | 268 MB · 87,381 records — **2.6% of the file** |
| never read | 12.70 GB · 3,222,169 records — 97.4% |
| duplicates within the tail | 1,957,738 — **60.8%** |
| duplicates overall | **59.2%** |

v1's unconditional append was treated as a defect at 11.3% repeats; this was five times worse, and
arrived by bounding the reader without bounding the writer. `compactIfUnreadableTailDominates`
rewrites the file from the resident map once per process above `3 ×` budget. It cannot lose a usable
vector: the budget is derived from RAM (or a pinned env var), so every process reads the SAME prefix
and anything outside it was already unreachable. Live result: **12.97 GB → 270 MB**.

**Write-ahead logs had no owner either.** SQLite truncates a `-wal` when the last connection closes
cleanly, and this server's connections routinely do not — a stdio server exits on client disconnect,
the daemon OOMs, `launchctl unload` is a signal. Measured: **1,488 logs holding 4.17 GB**, 682 of
them above 64 KB. `prune` now checkpoints those (`wal_checkpointed` / `wal_reclaimed_gb`); a log
whose database is held open elsewhere is left exactly as it was. 4.17 GB → 0.01 GB.

**What was NOT the cause, so nobody re-runs it:** deleted worktrees. The obvious hypothesis was that
most of the 1,535 indexes belonged to worktrees agents had removed — measured, **4** of 1,511
registry roots were gone, holding 0.1 GB. The 94 GB in 153 worktree indexes is the cost of worktrees
that still exist, which is a workflow question, not a retention bug. Data dir 141 GB → 111 GB.

## Auditing the registry — three traps, all hit on 2026-08-17

**`index_path` is an identifier, not a path that must exist.** It always carries the canonical
`.index.json` name and `sqlitePathFor()` derives the `.db` from it, so on a SQLite-backed install the
`.json` is normally absent. The "never deleted" note above covers indexes that were *migrated* from
JSON; one born SQLite never had a `.json` to keep. Auditing by `existsSync(entry.index_path)`
therefore reports **602 of 608 entries broken** on a completely healthy data dir. Verify with a live
`index_status` before believing any registry audit.

**`prune` is two-pass by design, and `--dry-run` cannot show the second pass.** Run 1 unregisters
stale repos; their artifacts get "one full run of retention" (the guard is
`live.has(hash) || staleHashes.has(hash)` in `commands-maintenance.ts`), so run 2 collects them.
Because the registry is only rewritten `if (!dryRun && stale.length > 0)`, a dry-run never advances
that state and reports only pre-existing orphans. Measured: dry-run `freed_gb: 2.1` / 9 files,
against **17.08 GB / 374 files** on the real second pass — 65 GB → 46 GB overall. Read `stale_repos`
in the dry-run output, not `freed_gb`, to predict the reclaim.

**The `.db` file is the source of truth for registry membership, not the registry.** `prune` opens
each database, reads `meta.repo` / `meta.root`, and if the root still exists it **re-registers** the
entry (`rescued_repos`). Deleting a row from `registry.json` to drop a repo is therefore futile — it
comes back on the next prune. Delete the artifacts (`<hash>.index.db`, `-wal`, `-shm`,
`.snapshot.json`, embeddings/chunks) and the row stops returning. Confirm the target first with
`sqlite3 <db> "select key,value from meta"`; a stray `local/tmp` rooted at `/private/tmp` had
indexed 16,514 scratch files (617 MB) and looked like a real repo in the registry.

## Which clients can actually use the shared daemon (2026-08-27)

The daemon learns the caller's directory from `?cwd=` in the URL and from nothing else — there is
no `roots/list` anywhere in the server, whatever `request-context.ts` used to claim. **One URL
carries one directory, so an HTTP entry is inherently PER-PROJECT.** A client whose MCP config is a
single global file therefore cannot use the daemon at all and falls back to a stdio server per
session. Measured while diagnosing timeouts at load 45: Claude Code (per-project config in
`~/.claude.json`) had 114 projects on the daemon; Codex (only `~/.codex/config.toml`) had **36 stdio
processes**, and closing Codex dropped the machine-wide count from 40+ to 4 — which is how the
attribution was settled.

**The Codex approval-guard LaunchAgent silently reverts every attempt to fix this.**
`com.codesift.codex-approval-guard` has `WatchPaths: ~/.codex/config.toml` and runs
`codesift setup codex --no-rules --no-hooks`. Without `--http` that rewrites the entry back to
stdio, so it watches the file it rewrites: any conversion is undone in ~7 seconds, with nothing in
any log. It exists to hold `default_tools_approval_mode`, not the transport — add `--http` to its
`ProgramArguments` rather than unloading it.

Three things about Codex, each verified by probe against **codex-cli 0.144.6**, not by reading:

- **It reads `<project>/.codex/config.toml`** and MERGES it into the global file, per key. A server
  defined only in the project file loads and completes its handshake.
- **A project `url` cannot override a global `command`.** The merge produces a hybrid and Codex
  refuses to start: `Error loading config.toml: url is not supported for stdio`. The global entry
  has to be HTTP first — a bare `http://127.0.0.1:7077/mcp` with no `?cwd=`, which each project's
  config then overrides. That is what `daemonHttpUrl(port, null)` is for.
- **`env` on an HTTP entry breaks the WHOLE file**: `env is not supported for streamable_http`.
  Every other MCP server in that config goes down with codesift, so a conversion that leaves
  `[mcp_servers.codesift.env]` behind is worse than no conversion. `setup --http` strips it.
- **Roots would not help.** Codex declares no `roots` capability and answers `roots/list` with
  `{"roots":[]}`. Implementing it server-side was the obvious fix and would have been hours in the
  void; the probe took minutes.

### Cursor and Antigravity are opposites — probe each client, never generalise (2026-08-27)

Both keep MCP config in ONE global file, so both looked like the Codex case. They are not the same,
and the difference decides the transport. Measured with an MCP probe that logs `initialize` and
issues `roots/list`:

| | Cursor 1.0 (`cursor-vscode`) | Antigravity (`antigravity-client v1.0.0`) |
|---|---|---|
| expands `${workspaceFolder}` | **yes** — but to a TILDE path (`~/DEV/x`) | **no**, and neither `${workspaceRoot}`, `${cwd}`, `${env:PWD}`, `$PWD`, `${PWD}`, `${projectRoot}` |
| declares `roots` | yes | yes, `listChanged: true` |
| answers `roots/list` | real workspace path | **`[]`**, with a project open |
| cwd of its stdio child | **`$HOME`** | the project directory |
| verdict | **daemon**, one global entry with the variable | **stdio** — converting it would be a regression |

Three things worth carrying to the next client:

- **A variable in the URL is what lets a global-config client use the daemon at all.** One entry,
  and each window fills in its own directory — no per-project files. `JsonPlatformConfig.workspaceVar`
  holds it, and it must be set only for a client measured to expand it.
- **The placeholder must reach the config UNENCODED.** `searchParams.set` writes
  `%24%7BworkspaceFolder%7D`, and the client substitutes by matching literal text — so an encoded
  placeholder is never expanded and every project silently resolves to the same non-directory.
  `daemonHttpUrl` special-cases it; `isClientPlaceholder` is the test.
- **Declaring `roots` is not evidence of answering it**, and the daemon cannot use roots regardless:
  it serves statelessly (`legacy: "stateless"`), so there is no session for a server→client round
  trip. The note in `request-context.ts` saying roots "is what would close that gap" predates that
  and is wrong on its own terms — `tests/server/http-session-cwd.test.ts` asserts the daemon never asks.

Cursor also exposed a fault that predates the daemon: it spawns stdio servers with cwd `$HOME`, so
repo auto-resolution under Cursor was resolving the home directory, not the project — wrong answers
rather than errors, for as long as Cursor has been configured.

**`cwd` values that are not absolute paths now say so.** `~/…` is expanded (Cursor sends it),
an unexpanded `${…}` and a relative path are refused, and each rejection is announced once on
stderr. Previously every one of these degraded silently to "no cwd", surfacing far away as
`Repository "local/" not found`.

**Antigravity has THREE config paths and `setup antigravity` writes only one.** `agy mcp list` reads
`~/.gemini/config/mcp_config.json`; setup writes `~/.gemini/antigravity/mcp_config.json`;
`~/.gemini/settings.json` is the gemini-cli file and holds a different server set entirely. Verify
with `agy mcp list` — not by reading the file setup wrote.

`codesift setup codex --http --project` writes the project file and excludes it via
`.git/info/exclude` — never `.gitignore`, because the file pins an absolute path and would break for
every other developer, and editing a tracked file for a local tool is a change nobody asked for.

**`npm i -g .` leaves the running daemon stale.** It replaces the files the daemon started from, and
`/health` then reports `status: "stale"` with `lazily imported modules will fail until it restarts`.
Restart it (`launchctl unload` + `load`) BEFORE any client reconnects, and use `--ignore-scripts`:
`postinstall` runs `setup all`, which writes the **stdio** entry and undoes the conversion.

## The daemon OOMs and launchd restarts it into the same wall (2026-08-28)

Symptom from the outside: "CodeSift is down and won't come back." It is not down — it is
**crash-looping**. The process answers, balloons, dies with `FatalProcessOutOfMemory` (SIGABRT,
`Abort trap: 6`), launchd's `KeepAlive` starts it again, and it repeats. Measured: RSS 508 MB → 4.69 GB
in one minute, `/health` failing 6 of 20 probes at 10 s each, **14 node crash reports in 24 h**.

**The cause was V8's DEFAULT heap limit — 4288 MB on a 128 GB machine.** Nothing set one. That is
far too little for what this process is: one long-lived server for every project on the box,
materialising whole indexes (a 240k-symbol index is ~349 MB resident, and construction is
synchronous — which is also why `/health` stops answering for 10 s at a time) plus two RAM-scaled
caches. `resolveDaemonHeapMb` now writes `--max-old-space-size` into both the LaunchAgent and the
systemd unit, scaled (RAM/8, floor 2048, cap 8192) and overridable with `CODESIFT_DAEMON_HEAP_MB`.
The flag must precede the script path or node treats it as a CLI argument and ignores it silently.

**The loop is what does the damage, not the single crash.** An OOM discards ALL in-flight work, so a
mass re-index — 29 repos rebuilding hash snapshots, seen in `daemon.err.log` — never reaches the end,
and the next process starts it over. Raising the ceiling is what lets that pass finish once.

A bigger number is not the long-term answer. If the daemon starts reaching 8 GB too, that is the
ADR-004 stage-2 work (query the DB instead of materialising indexes), not another bump.

**Diagnosing this class of fault — what actually told us something:**

- `ps -o state` → `U` (uninterruptible) or `R`, and RSS over time. A process that is *gone* between
  two checks has crashed and been respawned; `launchctl list` showing a live pid proves nothing
  about continuity. Compare the PID across checks.
- `~/Library/Logs/DiagnosticReports/node-*.ips` — the crash report names the reason outright
  (`node::OOMErrorHandler` in the triggered thread). This was the only artifact that gave a cause
  rather than a symptom; everything before it was inference.
- `/health` alone is not enough and is not stable under load: it answered instantly in one probe and
  timed out in the next. Sample it repeatedly and count, and follow with a real `tools/call`.
- The `embed batch … stalled … retrying as N+N` lines in `daemon.err.log` look like a retry storm but
  are **not** — `embedBatchWithStallRetry` splits sequentially and is depth-bounded. They are a
  symptom of load, not a cause of it. Checking the remote endpoint (tailnet ollama answered HTTP 200
  in 0.73 s) ruled that out early.

## The collector address was env-only, so half the pipeline talked to a host nobody reads (2026-10-01)

The collector moved to waw-tf on 2026-09-07. The uploader's address is `DEFAULT_TELEMETRY_URL`
(`100.103.91.24`, the old box) overridable **only by `CODESIFT_TELEMETRY_URL`** — and an env var
cannot be made to reach every launch path, which this project already learned with host tags
(1,109 of 1,370 calls mis-tagged with the LaunchAgent in place). Result, measured a month later:

- `/ingest/codesift` on waw-tf: **zero ingests in the whole container log**, newest stored file
  `2026-08-31.jsonl`, while `/ingest/zuvo` there was current.
- Senders were healthy and their watermarks advanced daily — to the OLD host, which is still live
  and had `2026-10-01.jsonl`. Nothing failed anywhere.
- `fleet-retro-pull` reads the codesift namespace **on waw**, so it re-reported the same "181 retros
  from 14 installs" every 2 h for a month. Frozen fleet intelligence that looks like a quiet period.

`endpoint()` now resolves **env → `config.json` → baked default** (`readStoredTelemetryUrl`, accepts
`telemetry_url` or `telemetry: { url }`, http(s) only, trailing slash stripped; a malformed value
falls through rather than throwing inside a fire-and-forget uploader). config.json is read by the
process itself, whatever launched it — which is the property an env var does not have. The baked
default is deliberately unchanged: moving it would redirect every anonymous install, which is a
product decision, not a config fix.

**Measuring the reader taught the lesson twice.** `fleet-retro-pull` transfers the whole namespace
every run. First measurement said 3.3 s — taken as `… | wc -c` with the pipe ON THE REMOTE, so
nothing crossed the network. The transfer the script actually performs: **136 s for 79.5 MB** at
load ~110, past its own 100 s wall, so it failed every run. Gzipping on the collector: **13.6 s,
7.1 MB, byte-identical after decompression** (`gzip -1 -c` remote, `gzip.decompress` local). After
that it returned **256 retros from 19 installs in 36 s** — the first movement in a month.

Carrying the history across is a copy, never a move: the old host keeps its files, and merging is
`sort -u` per day-file so re-running cannot duplicate rows.

## Operating the shared daemon

**Start is traced — read the log before sampling the process (2026-09-24).** `startDaemon` prints one
stderr line per stage, elapsed from PROCESS START: `config` → `lock acquired` → `server module
imported` → `listening on <port>`. A hang is the line that never arrives after the last one printed,
and the first line's own number is the cost of importing the CLI. This exists because a
`launchctl load` left the process alive with **no listening socket for 9+ minutes** at load 155 while
the log said nothing between launch and the first served request — locating it took `sample <pid>`
and reading V8 frames, and the answer (ESM module evaluation, i.e. before `startDaemon` ran) is
exactly the part a clock started inside `startDaemon` would have hidden. Off with
`CODESIFT_DAEMON_BOOT_TRACE=0`. **A slow start is not necessarily a wedge:** that same process came
up on its own and then served for 24 h — so check the trace before recycling the daemon, because
`unload`/`load` restarts the import from zero.

The `codesift serve` daemon (launchd `com.codesift.daemon`, port 7077) can wedge: the port stays
`LISTEN` and the process burns CPU, but the event loop never reaches `/health`, so it answers
nothing. Every client then reports "still connecting" or `{"status":"timed_out","timeout_ms":90000}`
per tool call. **A `timed_out` on a large repo is almost never a slow operation** — after a clean
restart the same repos answered in 0–8 s against that same 90 s ceiling (translation-qa 0 s,
ResearchShieldNew 8 s, tgm-survey-platform 2 s).

**Restart ONLY a wedged daemon — never because a tool timed out (2026-12-05).** A restart ends
every session's in-flight call (clients see ECONNRESET), and the daemon serves ~50 sessions. Measured
over 3 days: 13% of calls ran past the old 90 s budget, nearly all whole-repo analyses
(`search_patterns`, `audit_scan`, `impact_analysis`, `scan_secrets`) on rdesigner / tgm-collect at
host load 80–190 — slow, not wedged — while 92 of 107 daemon exits were SIGTERMs from outside,
agents among them following the recovery note below. The default budget is now 300 s
(`DEFAULT_TOOL_TIMEOUT_MS`), whole-repo analyses 600 s (`LONG_ANALYSIS_TIMEOUT_MS`), the
`search_text` cap 60 s. Wedged means `/health` itself does not
answer for a minute; `status: "busy"` with event-loop lag is load, and restarting it helps nobody.

`audit_scan`, `search_patterns`, `scan_secrets`, and `impact_analysis` return an `INCOMPLETE`
response with available findings or git changes when their analysis deadline arrives. The
600 s tool timeout leaves 30 s to return that response, and the secret scanner keeps its
shorter 60 s scan budget. Incomplete replies identify unfinished gates, scan coverage, or the
pending impact calculation so callers can narrow the scope and retry.

Recovery (wedged only): `launchctl unload` + `load` the plist. A plain `kill` is respawned by launchd but can come
back wedged, repeated kills trip the respawn throttle (~36 s to reappear), and `kickstart -k` was not
sufficient in the 2026-08-17 incident. `/health` answering is necessary but not sufficient — probe a
real `tools/call` too. `CODESIFT_TOOL_TIMEOUT_MS` (clamped to 600 s by `MAX_TOOL_TIMEOUT_MS`) buys
headroom but is not the fix.

Dead ends from that incident, so nobody re-runs them: `pragma quick_check` was `ok`; stored
`extractor_version` matched `EXTRACTOR_VERSIONS` exactly; `detectProjectLanguagesSync` on a
166k-file / 20 GB tree took **66 ms**; `resolveRepoFromCwd` on it took **0 ms** and returned the
right name; the tailnet ollama answered 200 in 0.65 s. The trigger was host memory pressure — 40
sessions on `stdio` instead of the daemon held 6.75 GB and drove the box to load 56 with 1.7 GB free.
Projects with no `codesift` entry in `~/.claude.json` inherit the **global** config, so a global
`stdio` entry silently gives every such project its own server; per-project `http` entries carry
`?cwd=`, which the daemon needs.

## The daemon indexes and embeds in child processes (2026-10-08)

Incident on the sessions host (0.20.0): the daemon indexed and embedded a new worktree of a
436k-symbol repo on its one thread. `/health` sat at `busy` with `event_loop_lag_ms` ≈ 2,200,
`get_file_tree` took 9.8 s, and `search_symbols` timed out at 90 s. The journal also shows seeds of
an 87,730-file index taking **37–100 s**. Those seeds are a synchronous `VACUUM INTO` on that thread.

Which paths ran index work in the daemon: `index_folder` (agent), `ensureIndexFresh` (HEAD moved
by more than 50 files, so a full `indexFolder`), `autoIndexCurrentRepo` (the daemon's cwd, usually
nothing), the worktree seed + catch-up (inside `indexFolder`), and the embedding chain scheduled at
`indexFolder`'s tail. All of these go through `indexFolder`. The per-file paths (`index_file`, the
watcher, the ≤50-file freshness branch) cost milliseconds each and stay in-process. So does
conversation auto-discovery.

`indexFolder` now delegates to `src/cli/index-child.ts` when `shouldIndexOutOfProcess()` is true.
`startDaemon` and the `CODESIFT_TRANSPORT=http` path opt in, and `CODESIFT_INDEX_OUT_OF_PROCESS=0|1`
overrides that. Embedding then runs in the existing `embed-child.ts`, through the same per-repo
`scheduleEmbedding` queue. The daemon keeps four jobs: the redundant-call short-circuit, dropping
`codeIndexes`/`bm25Indexes`/embedding caches when a child finishes, the watcher, and framework
bundles (the child reports them). It also coalesces identical in-flight requests per root and
queues different ones. The CLI, the stdio server and tests still index in-process.

Measured with `scripts/bench-index-event-loop.mjs`: 4,000 generated files, 428,000 symbols, a stub
Ollama in its own process, and a probe calling `getIndexSummary` every 50 ms.

| | in-process | child |
|---|---:|---:|
| index only: worst loop stall | 682 ms | **4 ms** |
| index only: probe max | 349 ms | **9 ms** |
| index + embed: worst loop stall | 7,542 ms | **49 ms** |
| index + embed: time in ≥100 ms stalls | **225 s** of 553 s | **0** |
| index + embed: probe max / p99 | 2,979 / 355 ms | **13 / 4 ms** |

Embedding is the dominant part, by two orders of magnitude over the index phase. Even against a
stub that answers instantly it takes ~490 s of CPU for 428k symbols. That cost still exists on the
host, in the child. Two places to look next: `readAndChunkFiles` filters every symbol per file
(O(files × symbols)), and vectors are written as text.

Open risk: the child's whole-index write is one SQLite transaction. A concurrent `index_file` on
the same repo from the daemon or the CLI hook waits `busy_timeout` (5 s) and then fails with
SQLITE_BUSY. Before, the in-process per-path lock made it wait. The CLI hook already had this
exposure against an in-process daemon write.

## Host identity

`os.hostname()` is **not stable on macOS** — it follows DHCP/network state. One
Mac produced four identities in `usage.jsonl` (`greg-m5`, the `.local` name,
`Mac`, and a bare IP), splitting its own stats four ways. `resolveHostTag`
(`storage/usage-tracker.ts`) now freezes the identity in `<dataDir>/host-id` on
first use. `CODESIFT_HOST_TAG` still wins when set, but it is not sufficient on
its own: a GUI app launched before `launchctl setenv` never sees it, which is
why 1,109 of 1,370 calls on 2026-07-30 were still tagged `Mac` despite the
LaunchAgent being in place since 16 July.

## Reading the error telemetry — slice by version AND day, or you chase closed bugs

Per-tool rows are keyed by `day`, and installs report historical days going back months. Summing
them without slicing makes a **fixed** defect read as a live error rate forever. Measured
2026-08-12 while investigating `find_and_show`:

| slice | find_and_show error rate |
|---|---|
| all days, all versions | 14.1% (292/2067) — and one narrower cut read 69.7% |
| by version | v0.9.10 20.8% · v0.10.1 11.1% · **v0.10.2+ 0/49** |
| by day-of-data | Apr 0/8 · May 0/8 · Jun 0/15 · **Jul 292/2033** · Aug 0/3 |

Every error in the corpus predates `974f92c` (2026-07-16), which made `getBM25Index` resolve repo
names case-insensitively. Local `usage.jsonl` agrees: 73/606 before, **0/100 after**;
`get_context_bundle` 14/149 → 0/36. The tell that it was a name-resolution fault and not a broken
tool: under the very same repo string (`local/Rewards-API`), `get_file_outline` was 431/431 green
while the three BM25-backed tools were 0/84 — code-index tools resolved the name, the BM25 getter
did not. **A defect is live only if it appears on the current version within the last ~14 days.**

**The LOCAL log is sliceable by version only from 0.17.1 on.** Every entry now carries
`codesift_ver` (`trackToolCall`, and the hook writer in `src/cli/hooks/wiki.ts`). Before that it
carried none at all — measured 2026-09-16: 3,196 entries over 7 days, zero with a version — so the
rule above could be applied to the collector's rows and not to the corpus an owner actually reads
while debugging their own machine. Entries written earlier keep the gap; treat a missing
`codesift_ver` as "≤ 0.17.0", not as "current".

**Hook-written rows agreed with nothing until the same fix.** `logWikiEvent` built `host` from
`CODESIFT_HOST_TAG ?? hostname()` — its own copy of the rule, and the one writer that never read
`<dataDir>/host-id`. A hook is spawned by the client and inherits no launchd environment, so the env
var is always absent there and it fell through to `os.hostname()`, which on macOS follows DHCP: 10
`wiki_overview_injected` rows tagged `Mac` against 3,186 server rows tagged `greg-m5`, on one
machine whose `host-id` already said `greg-m5`. It now calls `resolveHostTag()` / `machineId()` and
stamps `machine` too. The persisted id exists exactly for the env-less process; a second copy of the
host logic is how one stops reading it.

Three things the log cannot tell you, all of which cost a full investigation:

- **`error: true` is a boolean.** `usage-tracker.ts:419` says "resultText is the error message", and
  it is — but only its *length* is used (`result_tokens`). The text never reaches the entry
  (line 450), so the error CLASS is unrecoverable after the fact.
- **`repo` on an errored call is not the repo that failed.** `resolveToolRepoArgs` injects a
  CWD-derived `repo` into every tool not in `TOOLS_WITHOUT_REPO` — including `index_file`, whose
  handler takes only `path` and ignores it. So "210 `index_file` errors in tgm-survey-platform"
  means *sessions whose cwd was that repo*, not *files of that repo*.
- **`args_summary` omits the argument that failed.** For `index_file` it carries `repo` and not
  `path`.

What is left to diagnose with: `elapsed_ms` (a ~2–3 ms failure is a fast pre-flight throw; a slow
one is a crash after the index loaded), the day/version slice, and reproducing the call.

**`empty_result_rate` was also wrong for `index_file`, `index_folder` and `describe_tools` before
2026-09-23** — 792 / 570 / 144 calls in a 14-day window, every one of them logged as empty. Same
cause as the `find_references` miss below: `extractResultChunks` knew none of those shapes, and an
unknown shape returns 0, which reads as *found nothing* rather than *nobody counted*. Indexing calls
cannot be empty at all. `tools`, `file_count` and the single-file `{file, symbol_count}` shape are
now counted; historical rows keep the artifact.

**`empty_result_rate` before 2026-08-12 is wrong for `find_references`** — do not read historical
rows for it. It derives from `result_chunks === 0`, and `extractResultChunks` matched
`references` only as an ARRAY while the batch path returns `Record<name, Reference[]>`, so every
batch call logged 0. The tell that this was a shape miss and not a real miss: the "empty" calls
carried a median of 2,076 result tokens against 232 for the "non-empty" ones — the bucket labelled
*found nothing* was ten times the size of the other. Fixed in `extractResultChunks`; entries
already written keep the artifact.

### `index_file` fast-throw surface (the current top live error, 8.8% / 289 calls / 5 installs)

Three ways it fails in ~3 ms, indistinguishable in the log:
1. `No indexed repo contains "<abs>"` — the path is outside every registered root. The PostToolUse
   hook fires on **every** Write/Edit, including scratchpads and `~/.claude`, so this is expected
   traffic, not a fault.
2. **Unguarded `stat` (`file-indexer.ts:79`)** — a missing path escapes as a raw
   `ENOENT: no such file or directory, stat '<abs>'`. Verified by direct call 2026-08-12.
3. `Failed to parse "<rel>"` — `parseOneFile` wraps its whole body in `try` and returns `null` on
   any throw, so unrelated faults surface under one message. Unsupported file types are NOT this:
   `biome.json` indexes fine (`symbol_count: 0, skipped`).

Deletion is the gap worth noting: `handleFileDelete` lives in the **watcher** only. `index_file` —
the path agents are told to use, and the one the CLI hook (`codesift postindex-file`, a fresh
process with no watcher) takes — has no deletion branch, so a removed file throws ENOENT instead of
being pruned from the index.

### The git-diff family fails on an unregistered worktree path (live, ~11%)

`resolveExplicitRepoInput` (`storage/registry.ts`) resolves an absolute `repo` to **any registered
repo that is an ancestor of it**, longest root winning. An unregistered worktree therefore binds to
its parent checkout, and `diffOutline`/`changedSymbols`/`impactAnalysis`/`reviewDiff` all run
`runGitDiff(index.root, …)` — i.e. `git` executes in the parent, where a worktree-branch ref does
not resolve. Post-`974f92c` rates, local, split by whether `repo` was a path or a registry name:

| tool | path-as-repo | name-as-repo |
|---|---|---|
| `changed_symbols` | 10.1% (15/149) | 3.9% |
| `diff_outline` | 11.3% (17/150) | 2.4% |
| `impact_analysis` | 11.3% (25/221) | 5.8% |
| `review_diff` | 11.3% (22/195) | 3.1% |

All four landing within 1.2 points of each other is the signature of one shared resolver, not four
bugs. **Absolute paths are not the problem in general** — across all tools they error at 1.5%
(132/8805), *below* registry names at 2.0%; the fault is specific to ancestor-binding plus git.
For index-reading tools this is the familiar H19 (a confidently wrong answer about someone else's
tree); for the git tools it is a hard `Git diff failed: …` that never names the real cause.
`trace_call_chain` is the opposite shape — 15.8% on names vs 9.3% on paths, consistent with
"symbol not in index" rather than a resolution fault — so do not fold it into this cluster.

## The heap had a second BM25 cache with no bound at all (2026-09-27)

The daemon reached **15,194 MB of a 16,384 MB heap** while every documented cache budget summed to
about 3.3 GB. Attributing that took an afternoon, because `/health` reported heap TOTAL and nothing
about who held it. Two things the investigation ruled out first, so nobody re-runs them:

- **`bm25FootprintBytes` is accurate.** It was the obvious suspect (`tokens * 40`, a fitted constant).
  Re-measured on a 344,179-symbol / 14,126,954-token index: estimate 565 MB against **498 MB actual**,
  i.e. it over-reports by 12%, which is the safe direction its comment claims. `indexFootprintBytes`
  likewise: 557 MB estimated, 534 MB measured. One large repo costs ~1.03 GB resident, both caches
  together.
- **`responseCache` is bounded at 200 entries**, ~42 MB at the hard response cap — not a factor. The
  `load-gate` already caps concurrent index loads at 2, so concurrent cold loads were not it either.

**The cause was `tools/conversation-cache.ts`** — the SECOND cache of BM25 indexes in the process,
with no LRU, no budget, no entry cap, and none of the accidental eviction that used to keep its
sibling small. Nothing had ever removed an entry. Its size is not bounded by what is on disk either,
because the loader BUILDS from symbols: **3 of 1,258** conversation repos here have a `.bm25.ndjson`
at all. What bounds it is how many repos get searched, and `searchAllConversations` searched every one
in a single `Promise.all` — written when its own comment said "~20+".

Measured, one `search_all_conversations` on this install:

| | before | after |
|---|---:|---:|
| projects searched | 1,258 | 1,258 |
| retained after an explicit GC | **2,784 MB** | **338 MB** |
| peak heapUsed | 3,262 MB | 1,191 MB |
| elapsed | 53.7 s | 45.2 s |
| a second identical call | 0.6 s | 36.6 s |

The 0.6 s repeat was the proof that all 2.78 GB was still referenced rather than merely allocated.
Losing it is the correct trade: a bounded cache pays a rebuild, and the OOM crash-loop it fed cost
every session on the daemon its tools. **Still a design problem, not fixed here:** the tool builds
1,258 in-memory indexes per call either way, and persisting them (`saveBM25Index`) is what would make
repeats cheap.

Three decisions worth keeping:

- **Pricing lives in `search/bm25.ts`** (`bm25FootprintBytes`, `bm25CacheBudgetBytes`), not in each
  cache. Two caches of one structure with private copies of its price is how their budgets drift.
- **The conversation cache gets a QUARTER of the BM25 tier.** Four full-tier budgets in one process
  (indexes, code BM25, embeddings, conversations) is 4 GB of deliberate residency — correct individual
  bounds that still reach the ceiling. A conversation index averages ~2.2 MB, so a quarter still holds
  about a hundred.
- **The memory bound was masking a correctness defect.** The lookup was `if (!bm25) build`, with no
  revalidation — so the first search in a process fixed the answer for that process's life. On a daemon
  up 27 hours, conversation search could not see a single conversation recorded since its first call.
  Eviction happens to refresh, so bounding a cache hides a cache that never revalidates.

**`/health` now reports `caches`** (entries + each cache's own priced bytes, `?caches=0` opts out), so
the next such question is a curl rather than an investigation. **Do not read `heap_used_mb` minus that
sum as unattributed retention** — `heapUsed` includes uncollected garbage: 103 s after a restart it was
3,352 MB against 1,187 MB of priced caches while holding exactly one index. The report answers "which
cache is growing and is its bound working", which needs a series of samples, not one.

Unrelated, found while running the suite: `tests/tools/explore-tools.test.ts > does not record a
clipped body as shown` failed 1 in 12 runs with `explore` returning "No symbols match" — the same
stale-watcher cause as the dedup flake below, fixed the same way (2026-10-11).

## Persisting the BM25 cache did not pay because 91% of the file was one repeated string (2026-09-27)

The note above left `search_all_conversations` building 1,258 in-memory indexes per call and said
persisting them (`saveBM25Index`) was the real fix. Measured, it was not — and the reason turned out
to be the format, not the idea.

**v1 wrote the full symbol id into every postings entry.** An id is `repo:file:name:line`, averaging
**121 characters**, and a document appears once per token it contains. Measured on a real 53 MB index:
398,712 postings pairs over 17,410 distinct ids — **22.9 repeats each, 91% of the file**. So on the
largest conversation directory here (160,626 turns) v1 produced a **1,975 MB** file whose load was only
**1.4x** faster than rebuilding from scratch. Parsing two billion characters of repeated strings costs
about what tokenising the corpus costs. The 13x in the old comment was measured on something else.

**v2 interns the ids** into a chunked table written before the postings, referenced by index. A number
where v1 had a string is the whole wire change; the reader accepts both, and `isStale` rejecting a v1
header is what migrates existing caches.

| | v1 | v2 |
|---|---:|---:|
| largest conversation index (160,626 turns) | 1,975 MB | **165 MB** (8.4%) |
| — load vs rebuild | 1.4x | **4.26x** |
| next two conversation indexes | — | **20.3x**, **12.1x** |
| a code repo (17,459 symbols) | 53 MB | **6 MB** (11.1%) |
| all 538 non-empty conversation repos | ~3.5 GB projected | **0.29 GB actual** |

**Persistence then needed change detection, or it made things worse.** `persistConversationIndex`
stamped `updated_at: Date.now()` and nothing detected change, so every call re-read every `.jsonl`,
re-extracted every turn, rebuilt the index — and invalidated its own cache. `FileEntry.last_modified`
was set to `Date.now()`, i.e. when the scanner ran, so a stored index could never be shown current
against anything on disk; `mtime_ms`, which the type documents as "for incremental skip", was never
set. Both now hold the file's real mtime.

Three levels, each measured on this machine:

- **Unchanged directory → skipped entirely.** Covers every project except the one being worked in.
- **Changed directory → only the changed sessions re-extracted**, with `updateBM25ForFile` amending the
  loaded index instead of rebuilding the vocabulary. A 797-session directory: **71 s full pass → 21 s**
  with 2 sessions changed. Falls back to a full pass when more than half the directory changed, when
  there is no persisted index to amend, or when embeddings are requested.
- **Search loads instead of building.** `search_all_conversations`, in a fresh process:

| | original | bounded cache only | + v2 persistence |
|---|---:|---:|---:|
| first call | 53.7 s | 45.2 s | **16.6 s** |
| second call | 0.6 s | 36.6 s | **13.6 s** |
| retained after a GC | 2,784 MB | 338 MB | ~305 MB |

Measured split of what remains, sequentially over all 1,259 repos: `loadIndex` 16.3 s,
`loadBM25Index` 7.7 s, `searchBM25` **0.0 s**, and **0 persisted indexes rejected**. The search itself
is free; materialising symbols is the floor, because the results are the turn text.

**A format bump strands every existing file, so `prune` now reads each `.bm25.ndjson` header and
collects the ones no build can read** (`bm25_superseded_format`). Without it a repo nobody indexes
again keeps a dead file forever — 47.78 GB of v1 caches existed here the moment the version changed.
Judged by the header alone; an unreadable or headerless first line is left alone, because that file is
either mid-write or something this code does not understand. Live result: **47.96 GB freed, data dir
121 GB → 76 GB.**

**Still measured and not fixed:** an incremental pass rewrites the WHOLE index and the whole BM25 file
for a two-session change — 3.09 s + 4.10 s of a 12.3 s pass. `saveIncremental` exists for the code path
and is the next step. And the amended index does not refresh `compacted_sessions` or centrality, which
is why the >50% fallback exists.

## The incremental pass rewrote the whole index, and its threshold rested on a vacuous reason (2026-09-27)

Follow-up to the note above, which left the incremental conversation pass rewriting the whole index and
the whole BM25 file for a two-session change, "3.09 s + 4.10 s of a 12.3 s pass". **Both of those
numbers were taken while the machine was loaded.** Re-measured quiet, best of three, on the same
15,838-symbol / 797-session index:

| step | clean | loaded (what was reported) |
|---|---:|---:|
| `saveIndex` (whole index) | 1,494 ms | 3,090 ms |
| **`saveIncremental` (one file)** | **0–1 ms** | — |
| `saveBM25Index` (whole, 17 MB) | 752 ms | 4,100 ms |
| `loadIndex` | 431 ms | 2,110 ms |
| `loadBM25Index` | 373 ms | 1,880 ms |

So the index half is not a design problem at all — `saveIncremental` already existed for the code path,
writes one file's rows in a transaction, and is **~1,500x** cheaper than the rewrite it replaced.
Deletions go through `removeFileFromIndex`, which also drops the `files[]` row that `saveIncremental`
would leave behind. Live result on a 802-session directory: full pass 10.1 s, then **0.06 s / 0.04 s**.

**Both writers stamp `updated_at` themselves**, so the BM25 header has to be written from the value the
database ends up with, read back after the writes. Assuming a value there means every later search
rejects the file and rebuilds — silently undoing the whole path, with nothing failing.

### The 50% amend threshold was right, for a reason neither of the two originally given

The comment justified it with "amending stops being cheaper" plus "the full path also refreshes
`compacted_sessions` and centrality". Measured:

- **centrality is vacuous here.** A conversation index has **zero** centrality entries — there is no
  import graph in a chat log. Checked on two of them.
- **`compacted_sessions` is now computed** from the merged symbols, one pass over data the function
  already holds. It used to return 0, which is indistinguishable from "scanned, found none".
- **the cost reason is real, and superlinear.** Amending K of 788 files against one clean 4,211 ms
  build: 5% → 183 ms (22.96x), 25% → 200 ms (21.00x), **50% → 1,639 ms (2.57x)**, 75% → 14,037 ms
  (**0.30x**), 100% → 22,888 ms (0.18x). Each amended file is a remove-then-add over the postings maps
  every other file shares, so the churn compounds. The crossover is between 50% and 75%; the bound
  stays at 50% because past it the penalty is not a few percent, it is 5x.

**`turns_indexed` was over-counting on the fast paths.** A compacted session carries one
`conversation_summary` symbol on top of its turns, so reporting the symbol count gave **15,894 against
a scanned pass's 15,887**, with 7 compacted sessions — the discrepancy was exactly the compacted count.
The incremental path now counts `conversation_turn` symbols and reports both numbers exactly. The
`unchanged` skip still reports stored SYMBOLS, because the split is not stored per file and loading
every symbol to recover it would cost more than the skip saves — so `unchanged: true` documents that,
rather than silently differing from a scanned pass.

**What is genuinely left:** the BM25 file is still rewritten whole (752 ms at 17 MB, ~9 s for the
165 MB conversation index). Making that incremental needs a delta format whose reader removes a file's
old contribution, and the removal cannot re-derive the old tokens — the old symbols are gone. So the
delta would have to carry both what to subtract and what to add, in the one component where a subtle
bug yields confident wrong search results rather than an error. It is also background work:
`autoDiscoverConversations` is fire-and-forget, so nothing waits on it.

Unrelated, measured while running the suite: `tests/tools/explore-tools.test.ts` (two cases) and
`tests/tools/symbol-source-dedup.test.ts` failed **only under the full suite**. Cause, found 2026-10-11:
each test indexed a fresh temp tree under the SAME repo name with the watcher on, and the previous
test's watcher, seeing its tree deleted in `afterEach`, removed `src/small.ts` from the current index
whenever its events landed late (i.e. under load). Fixed with `indexFolder(root, { watch: false })`.

## Memory controls (low-RAM / multi-session)
- **Auto-lite by total RAM (default, `config.ts`)**: on machines with **< 24 GB** total RAM, the local embedding model (nomic via onnxruntime, ~1–1.5 GB resident) is **not loaded by default** — this was previously the manual `CODESIFT_DISABLE_LOCAL_EMBEDDINGS=1` recommendation, now automatic so codesift stops OOM-ing small machines out of the box. BM25 + tree-sitter symbols still work; only semantic embeddings go dark. Logged once on startup. Override: `CODESIFT_DISABLE_LOCAL_EMBEDDINGS=0` forces the model on regardless of RAM (`=1`/`true` still forces lite on any machine); a remote provider (Voyage/OpenAI/Ollama) sidesteps the local model entirely.
- **Stdio server exits on client disconnect (`server.ts`)**: the MCP stdio server exits on transport-close / stdin-EOF / SIGTERM. Before this, a dead Claude/Codex left the server orphaned under launchd forever, holding 1–4 GB each — the root cause of "codesift is killing my machine" (one box had 51 procs / 30 GB / 202% CPU). The HTTP daemon (`codesift serve`) is unaffected (stdin handlers are stdio-only).
- `CODESIFT_MAX_EMBEDDING_MEM_MB` — resident embedding-**cache** budget; explicit value wins, otherwise **RAM-scaled default** (≤16 GB → 256 MB, ≤32 GB → 512 MB, else 1024 MB). LRU-evicts per-repo embeddings over budget; `getEmbeddingCache` pins the in-use repo. `loadEmbeddings` streams the ndjson (no whole-file slurp). Shared HTTP daemon (`codesift serve`, load-once) live — see docs/specs/2026-06-22-shared-server-memory-plan.md.
- `CODESIFT_MAX_INDEX_CACHE_MB` (**ADR-004**) — resident index-**cache** budget, same RAM-scaled tiers as the embedding budget. Replaces a bound on entry COUNT (`CODESIFT_MAX_CACHED_INDEXES`, kept as a secondary cap), which priced a 349 MB index and a 2 MB one identically — "at most three indexes" permitted ~1 GB of long-lived heap. Footprint is tallied by the SQLite loader as it walks the rows (one addition per row, no extra query); other backends fall back to constants calibrated from a `heapUsed` delta on the real 240k-symbol index. Both constants are rounded **up** — over-reporting costs a re-read, under-reporting silently breaks the budget (measured overshoot 9.4%). The most recently loaded index is never evicted, even if it alone exceeds the budget, or every call would re-read and re-evict it.
- **Load *time* is a separate problem, mostly fixed in 0.21.0** (ADR-004 stage 2). Measured on the 240k-symbol index: 349 MB resident, of which `source` is 185 MB (45%) — but omitting `source` makes the load only 2% faster, because the cost is constructing 240k objects, not attaching strings. Fixing it means tools querying the DB for the rows they need instead of materialising the index: **348 call sites in 150 files** at the start; 0.21.0 moved ~125 of the remaining ~160, and what is left (call graph, ranked `search_text`, `review_diff`, `plan_turn`, a few helpers typed `CodeIndex`) is listed in ADR-004. Do NOT "fix" it by omitting `source` by default (hands `undefined` to ~60 files that read it, indistinguishable from a symbol with no source) or by a lazy getter (`JSON.stringify` skips prototype getters — source would vanish from serialised responses; own accessors on 240k objects force dictionary mode).

## The import graph knew only `import` statements (2026-09-06)

`extractTypeScriptImports` walked `import_statement` and `export_statement` and nothing else, and it
is **authoritative** for `.ts`/`.tsx` — the regex collector in `source-imports.ts` that *does* match
`import()` and `require()` is a FALLBACK, reached only when the parser throws. So on every file that
parsed, four kinds of real dependency produced no edge: `await import("./x")`, `import("./x").then`,
a `require("./x")` call, and `vi.mock`/`jest.mock`.

Measured on tgm-survey-platform: **576 dynamic imports and 1,708 mocks** resolved to an indexed file
and had no edge — 37,835 edges before, 39,872 after. It concentrates in exactly the wrong places: a
lazily-loaded module looks unreachable, and a test that only mocks its subject never appears in
`impact_analysis`'s `affected_tests`.

Three decisions worth keeping:

- **`typeof import("y")` is type-only.** The specifier sits in a type query; the module is named and
  never loaded. Detected by `node.parent?.type === "type_query"`, not by regex.
- **`import(someVariable)` and `` import(`./${x}`) `` are skipped.** A guess would attach the edge to
  whichever file happened to match, and nothing downstream could tell that apart from a real import.
- **A mock is an edge, but carries `mock: true`** (`ImportEdge.mock`, cleared as soon as the same
  pair also appears as a genuine import). It is a real dependency — the runner resolves the path,
  and renaming the target breaks the test — but a consumer meaning "what does this module load" can
  drop it. `find_dead_code` does not read this graph, so mock edges cannot resurrect dead code; and
  measured on both repos, mock edges introduce **zero** new cycles (176→176, 68→68), because they
  only ever run test→production.

The `.js`/`.jsx` path still goes through the regex collector, which catches `import()`/`require()`
but not mocks. `FORMAT_VERSION` in `edge-cache.ts` is bumped to 2 so existing caches rebuild rather
than replay the old, smaller call list.

## Symbol ids are not unique — both lookup paths refuse a collision

A symbol id is `repo:file:name:line`, which does **not** identify one symbol: TypeScript's separate
type and value namespaces let `export type Collide` and `export const Collide` share a line, PHPDoc
`@method` synthesis emits a field and a method at one line, and a minified bundle puts hundreds of
declarations on line 1. Under the v1 SQLite schema this was a `PRIMARY KEY`, which silently dropped
73,165 rows across 16 indexes (fixed in `b7245f8`).

`getSymbol` and `getSymbols` now both throw `AmbiguousSymbolIdError` listing the candidates instead
of returning whichever match came first — `getSymbols` previously did last-write-wins into a `Map`,
so the two entry points disagreed about the same input. Use `isAmbiguousSymbolIdError` (structural,
not `instanceof` — a duplicated module instance across a worker/bundler boundary breaks
`instanceof`). `wrapTool` turns the throw into an `{isError: true}` result with the message intact.

**Searches fall back instead of failing — and say so.** `find_and_show` and `get_context_bundle`
read the id back off a BM25 hit they already hold, so `resolveSearchHit` returns that hit rather
than failing the whole query; refusing there would make the collision a worse answer than the
silent substitution it replaced, on the two tools the H7/H8 hints steer agents toward. Both then
carry `id_ambiguity: { status: "unique" | "ambiguous", shared_by?, candidates? }` — **always
present**, because an absent field is indistinguishable from "nobody checked". When ambiguous, the
tool output is **prefixed** with an `AMBIGUOUS ID —` banner naming the candidates: the handlers
return text, so a signal that lives only in the typed result informs nothing.

## Two regressions shipped in one session, and the single mistake behind both (2026-08-30 → 09-01)

Both were performance fixes, both measured, both wrong in the same way: **a number was taken from
where it was easy to get rather than from the condition it would run in.** Neither was caught by
tests or review; both surfaced when agents started failing, hours later.

**Ceiling raised on a median that describes the wrong calls** (`3094f02`, reverted by `39948eb`).
The worktree catch-up ceiling went to 60% of the tree on this comparison:

    full index, one tgm-survey-platform worktree   6,412 s / 15,422 files = 416 ms per file
    catch-up, per changed file (index_file p90)                             283 ms per file

`index_file`'s distribution is dominated by calls that SHORT-CIRCUIT on an unchanged file — 14 ms
median — so its p90 describes almost anything except a file being read, parsed and written. Real
cost, measured from the catch-ups the raised ceiling then allowed: **1.6–7.0 s per file**
(3,778 files → 9,489 s; 778 → 5,483 s; 356 → 575 s). The "optimisation" took 158 minutes where the
full index takes 107, and agents hit their own 120 s cap and fell back to grep.
*Before using a percentile from `usage.jsonl`, ask what the fast half of that distribution IS.*

**An accidental eviction removed without noticing it was the only one** (`69a49cd`, fixed by
`5981eb0`). Making an edit update the BM25 index in place instead of dropping it is a 595x win on
the edit path — and `bm25Indexes` had no LRU, no budget and no entry cap, while every neighbouring
cache has one. It stayed small only because every `index_file` deleted its repo's entry and the
PostToolUse hook fires on every agent edit. Removing that turned a latent leak into an OOM
crash-loop: 15.1 GB → 16.0 GB → restart → repeat, and a client whose `initialize` lands in a restart
window gets no tools for its entire session.
*When deleting an invalidation, check what else was depending on it as a side effect.*

The crash-loop is invisible between crashes — the daemon answers, RSS looks ordinary, uptime resets
quietly. It was found by a watchdog logging RSS and handshake every 15 minutes, not by any test.

## `node:sqlite` is synchronous, so page size is the daemon's latency floor (2026-09-02)

There is no async class in `node:sqlite` — `DatabaseSync` and `StatementSync` are the whole module
(verified on Node 24.18.0: no export, class or method returns a Promise). SQLite is an in-process
library reading a local file, so a sync API is *faster* while the page cache is warm. It stops being
faster when the disk is the slow part, and then a read is a blocking syscall holding the daemon's
only thread.

`readTablePaged` yields between pages and sizes each page by TIME (50 ms budget, feedback loop).
Its floor was **500 rows**, which is a row count — the one unit that comment says a page must not be
sized by. The floor held while pages were slow for CPU reasons (GC, allocation: ~1 order of
magnitude) and failed when the disk was: measured with 21 concurrent `npm ci`, **50,835 IOPS at
~6.9 KB each**, daemon in state `U`, `initialize` at 40 s. Against a disk 100x slower the loop wanted
a page 100x smaller and the floor refused. Now 50 (per-ROW yielding was separately measured to take
minutes, so a floor must exist), and the first page starts at the floor instead of 4,000 — it is the
one page nothing has measured yet.

**`ps -o state=` is the diagnostic that separates these.** `U` (uninterruptible) means blocked in
kernel I/O: low CPU, no stack from `sample` (0 frames), `/health` silent. `R` with high CPU is a
different fault entirely. Three separate incidents this week looked identical from the client side —
"CODESIFT UNAVAILABLE" — and were CPU starvation, an OOM crash-loop, and disk saturation.

## Retention runs itself now — and `prune --dry-run` cannot show you what it will reclaim

Nothing reclaimed the index of a deleted worktree. `prune` was a command a person types; no timer,
no cron, nothing in the daemon called it. Measured 2026-09-02: **267 orphaned entries holding
58.7 GB**, `~/.codesift` at 98 GB and growing ~2 GB/day. Every worktree gets its own index by
design, and a workflow that creates ten at a time and deletes them leaves ten behind each round.

The daemon schedules the sweep in a DETACHED CHILD (`src/cli/auto-prune.ts`). Not in-process:
`handlePrune` reaches `die()` on each of its safety guards, and `die` ends the process — inside the
daemon a refused prune would be a dead server for every client. Off with `CODESIFT_AUTO_PRUNE=0`.
Only the daemon schedules it; a stdio server per session would run it N times over.

### "Once a day" was a lone `setTimeout`, so a long-lived daemon swept once (2026-10-04)

The line above used to say "once a day" and the code could not deliver it: `scheduleAutoPrune` was a
single `setTimeout(5 min)` armed once per daemon start, and `PRUNE_INTERVAL_MS` was only the throttle
inside `pruneIsDue` — never a period. Nothing re-armed. So the real behaviour was **one sweep per
daemon process**, and two failure shapes followed, both measured on the Mac (data dir **99 GB**, 1609
indexes, **69 of them describing directories that no longer existed, holding 37.26 GB — 38% of the
directory**, almost all deleted worktrees at ~0.7 GB each):

- **The two-pass design never completed.** Pass 1 unregisters a repo whose root is gone, pass 2
  collects its artifacts — so one sweep per start means pass 2 needs a SECOND start a day later.
  **61 of the 69 were already unregistered and still on disk**, waiting for a pass only a restart
  could bring. Run by hand, two passes minutes apart: **35.42 GB then 4.6 GB**, 99 GB → 62 GB, zero
  dead-root indexes left.
- **A daemon that started while the stamp was fresh never swept at all.** Its one attempt returned
  `throttled`, nothing re-armed, and that process did no retention for its entire life.

Now an hourly `setInterval` (`PRUNE_CHECK_INTERVAL_MS`) asks whether a sweep is due; `pruneIsDue`
still owns the 24 h throttle, so the cadence is unchanged and only the *noticing* is fixed.
`scheduleAutoPrune` returns `{ stop() }` rather than a timer, because the opening timeout and the
recurring interval are two different handles and returning the first stops nothing after the first
tick.

**The stamp is still written BEFORE the child spawns**, deliberately: a crash-looping daemon must not
re-spawn prune on every start. The cost is that a failed sweep consumes its day, which is acceptable
only because the schedule now recurs — the next day's tick retries.

**The child's output goes to `<dataDir>/auto-prune.log`, not `stdio: "ignore"`.** Ignoring it made
the outcome unobservable: a sweep that reclaimed 35 GB and a sweep that died on a `die()` guard left
the same trace, none. On 2026-10-04 the stamp claimed a sweep nine hours earlier while 35.42 GB of
collectable orphans sat in the directory, and only re-running prune by hand could say which had
happened.

`runAutoPruneOnce` reads the stamp with `await readFile` and writes it after, so two calls closer
together than that round trip both see the old stamp and both spawn. **`scheduleAutoPrune` therefore
runs one check at a time** (an `inFlight` flag; a tick that finds a check still running is skipped,
the next one comes an hour later). Before that the race was left to the tick length — "unreachable
at an hourly interval" — and the test's 40 ms tick was the only guard: under farm load the stamp's
round trip outlasted it and the full suite failed with "expected 3 to be 2" (PR #81, 2026-11-02).
The regression test slows the stamp read with a hoisted `node:fs/promises` mock and a 1 ms tick; it
fails without the flag. Only this scheduler is serialised: two daemons on one data dir could still
both sweep (one daemon per machine today).

**The 2026-09-27 note that deleted worktrees were NOT the cause has a shelf life.** It measured 4 of
1,511 roots gone holding 0.1 GB, and that was true then; seven days later it was 69 and 37 GB, i.e.
~5 GB/day of dead worktree indexes on this machine. Re-measure rather than quoting it — the script is
one `sqlite3 meta.root` read per `*.index.db` plus a `stat`.

**Only the two machines that run a daemon are affected.** waw-tf and ryzen-tf hold **zero** indexes
(0.05 GB of logs): the farm runs codesift through `npx` inside test jobs, each with its own temp data
dir, and their updater is deliberately CLI-only. Unrelated, and not ours to clean: `ryzen-tf` also has
**2.2 GB in 5 `/root/bot/data/workspaces/*/.codesift`** belonging to popebot, stopped by the owner on
2026-09-30.

**Read `stale_repos`, never `freed_gb`, from a dry run.** Prune is two-pass by construction — pass
one unregisters, pass two collects — so a dry run can only ever see the first. Measured here:
predicted 0.48 GB, actual 0.48 GB then **58.26 GB**. 98 GB → 43 GB.

## This machine: what has already been ruled out (2026-09-02)

Three separate times this week the daemon was blamed for something the host was doing. Each was
measured; do not re-litigate them without new evidence, and do not recommend the first two.

| suspected | measured |
|---|---|
| Bitdefender scanning `node_modules` | **already excluded.** Burns ~136% CPU *at idle*; writing 4,000 files inside vs outside `~/DEV` moved it +5.1% and −3.5% — noise, and one of them negative |
| Spotlight indexing `~/DEV` | **already excluded.** A probe file created in `~/DEV` is not found by `mdfind` at all; `~/DEV`, `~/DEV2`, `Caches` are in the privacy list |
| the machine | **the real constraint.** 21 concurrent `npm ci` → 50,835 IOPS at ~6.9 KB; 45 processes in state `U`, the daemon among them. Also seen: load 235 on 18 cores, agents themselves at 255% CPU |

The daemon cannot fix a saturated host. What it CAN do is stay reachable through one — which is what
the page floor above is for: individual queries stay slow, but `initialize` answers and the session
gets its tools instead of running blind.

## Protocol and response-size changes from the 2026-09-22 competitive review

**Server instructions must fit 2,048 characters.** Claude Code 2.1.280 truncates MCP server
instructions (and tool descriptions) at 2,048 chars (`CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH`). The
full manual was 6,538 chars, so every session received the catalog preamble and lost ALWAYS/NEVER, the
stale-index rule and the hint legend. The default field is now `CODESIFT_INSTRUCTIONS_SERVER`
(`tests/tools/register/tool-surface-knobs.test.ts` fails above the cap); the full manual is served by
the `initial_instructions` tool, which is a tool result and not capped. `CODESIFT_FULL_INSTRUCTIONS=1`
restores the long field for a host known not to truncate.

**stdio speaks MCP 2026-07-28 through `serveStdio`, not `server.connect`.** The 2026-07-28 revision
removed `initialize`/`initialized`; a bare `connect()` served only the 2025 handshake. Measured on
0.17.0 with a modern Codex opening: `server/discover` → `Method not found` (so no instructions either)
and **60 tools instead of 181**, because front-loading hung off `oninitialized`, which never fires.
`src/server-helpers/stdio-envelope.ts` reads the client name from the per-request `_meta` envelope at
the wire, before dispatch — the same "before the first tools/list" window. Probe both eras with a
hand-rolled client (no `initialize`; `_meta` carrying `io.modelcontextprotocol/protocolVersion` +
`clientInfo`). The HTTP daemon was already stateless and reads `?client=`/`?cwd=` from the URL.

**Source already shown is not sent again (stdio only).** `get_symbol`/`get_symbols`/`find_and_show`/
`get_context_bundle`/`explore` answer an unchanged repeat with a one-line pointer
(`server-helpers/shown-source.ts`). Off in the HTTP daemon (one process, many conversations). The
PreCompact hook touches `<dataDir>/compaction.marker`, and anything shown before it counts as unseen;
entries also expire after 30 min. Pointer responses are never stored in the response cache — a cached
pointer replayed after a compaction would claim the agent holds code it lost. `full_source=true`
forces a resend; `CODESIFT_DEDUP_SOURCE=0` turns it off.

Three rules the review of 29b8025 added, each from a way the first version lied:
- **Check and record are separate.** `elideShownSource` only checks; handlers call `commitDelivered`
  after the whole reply is built, and it skips any block the response cap will cut. Recording at
  check time marked bodies as shown that formatting then failed on, that `explore` clipped, or that
  truncation dropped.
- **SessionStart touches the marker too.** `/clear` keeps the stdio server — and its ledger — alive.
- **The key is `file:name:line`, not the id.** get_symbol returns ids without the repo prefix,
  search/explore with it. Single and bulk lookup use the same fresh declaration slice, including
  the export modifier, so the ledger recognises a repeat across tools.

**The hard response cap cuts at a record boundary and always saves the rest.** Before, a response
between the cap (105K chars) and the 200K persist threshold was cut mid-line and the tail was gone.
Every truncation now persists the full output and says "showing N of M lines — read line N+1 onward".
`CODESIFT_MAX_RESPONSE_TOKENS` sets the ceiling.

**`explore` + `CODESIFT_TOOL_SURFACE=single`.** `explore` ranks symbols, returns the top few with
source and direct callers/callees (adjacency cached per loaded index via `callNeighbours`), and lists
the other matches. It is NOT in `CORE_TOOL_NAMES` (3e1ec6c: growing the default list cut adoption);
`CODESIFT_TOOL_SURFACE=single` exposes `explore`+`search_text`+`index_file` for the A/B in
`docs/specs/2026-09-23-three-arm-benchmark-plan.md`.

## Linting — Biome (`npm run lint`)

`npm run lint` is `biome lint . && tsc --noEmit`; `npm run lint:fix` applies the safe fixes. Config
in `biome.json`. Until 2026-08-04 `lint` was `tsc --noEmit` alone, so every CQ40 gate failed on every
file for want of a linter to run.

Deliberately narrow, and that is the point. **The formatter is off** — enabling it would rewrite the
whole repo in one commit and bury every real finding under whitespace. `recommended` is off too;
only rule groups that catch defects are on (correctness, suspicious, a little complexity/security).
Style and naming opinions stay out: a linter that fires on things nobody intends to change is a
linter that gets ignored.

`noAdjacentSpacesInRegex` is **off** rather than suppressed per-site: all 4 hits were regexes
matching indentation (`/^  - /gm` for markdown lists, `/^    - (.+)$/` for YAML). A rule that is
wrong every time it fires on this codebase is noise.

First run: 51 findings across 949 files. 44 were unused imports/variables/parameters (auto-fixed,
verified by `tsc` + the full suite), 3 were deliberate and are suppressed inline **with the reason
above the suppression** — `biome-ignore` only binds to the line immediately after it, so an
explanation placed between the directive and the code silently disables the suppression (Biome then
reports `suppressions/unused`). One was a real test defect: a "detects Yii2 from composer.json" test
that imported `detectStack`, never called it, and grepped the source for a string literal instead.

## Tests run on the test farm — use `rt`, not a local runner

This repo is wired to the shared test farm: primary host **waw-tf**
(`100.88.49.119`, EPYC 9455, 96 threads, 125 GB), overflow shield-tf /
staging-tf / translation-tf. **`burst-i9` and `burst-epyc` were switched off on
2026-09-02 — do not probe `100.69.215.9`, never set `TF_HOST=i9-tf` (`rt` refuses
it by name), and an "offline" i9 in `tailscale status` is not an outage.** The
Mac runs 20-30 agent worktrees at once, so a local suite fights every other
agent for the same cores. `rt` wraps whatever you were going to run and executes
it on the farm, streaming the log back; the broker picks the host.

```sh
rt                     # this repo's test command (from .tf.json), on the farm
rt <any command>       # lint / build / typecheck / a single spec, on the farm
rt -q                  # same, but only farm lines, failures and totals
rt --flaky             # per-test history: is this red a flake or a regression?
rt --repeat 20 <cmd>   # run it 20x in ONE job and report the failure RATE
```

**This applies to every test/lint/build command in this repo**, including ones
these docs name directly — `rt` composes with them, it does not replace them.
Off the tailnet `rt` **refuses (exit 21)** — nothing runs on the laptop;
`RT_LOCAL_OK=1` is an explicit human override, not something an agent sets.

Farm config for this repo lives in `.tf.json`. Tool source of truth:
`~/DEV/i9-farma` (edit there, then `./install.sh` — never edit `~/bin/rt`
or the deployed copies on the farm hosts).
