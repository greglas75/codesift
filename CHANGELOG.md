# Changelog

## [Unreleased]

## [0.26.16] — 2026-12-30

No extractor changed: existing indexes stay valid.

### Fixed

- **The first search in a new worktree no longer builds its text index from every symbol.** The copied index came
  without one, so that search took 69 s on the Mac and 174 s on the sessions host, more than the seed had saved. The
  worktree now takes the source checkout's text index and applies only the files that differ; when the source has no
  current one, the indexing run builds it. On a copy of the rdesigner index: 27 s to index, 2 s for the first search.
- Bringing a saved text index up to date after many files disappeared takes one pass instead of one per file (32 s for
  7,247 files before).

## [0.26.15] — 2026-12-30

No extractor changed: indexes refreshed for 0.26.13 stay valid.

### Fixed

- **A new worktree keeps the index copied for it when the source checkout holds many untracked files.** They were
  left out of the copy and then still counted as differences, so the copy was thrown away and the worktree was
  indexed in full.

## [0.26.14] — 2026-12-30

No extractor changed: indexes refreshed for 0.26.13 stay valid.

### Fixed (data loss and wrong files)

- **`generate_wiki` no longer deletes your own Markdown files.** With `output_dir: "docs"` it removed every `.md` in
  the top level of that directory that it had not generated. It now removes only pages listed in its previous
  manifest, and refuses a directory or page that a symlink takes outside the repository. A file with a page's
  name, such as `index.md`, is still overwritten (#184).
- `consolidate_memories` and `generate_claude_md` write only inside the project (#181).
- `prune` keeps the index of a repository on a volume that is not mounted under `/Volumes`, `/mnt` or `/media`, and
  keeps the newest of several databases for one repository (#180).

### Fixed (shared daemon and stdio)

- **Answers are kept apart by the caller's directory.** Two projects calling a tool at once without naming a
  repository could get each other's answer (#179).
- A `?cwd=` that no longer exists is never replaced by a guess: the daemon asks the client for its workspace root
  or refuses with a reason. `setup claude --http` pins the main checkout, not a linked worktree (#177).
- SIGTERM lets running calls finish for up to 5 seconds. A shutdown that is cut off is logged and exits 1 (#177, #181).
- **A stdio server no longer runs out of heap because of its caches.** They were sized by RAM alone; caches kept in
  the heap are now also limited by the heap size (#186).
- A process that has run a local ONNX model no longer aborts with code 134 when its client disconnects (#186).

### Fixed (search and analysis)

- Conversation search no longer ranks vectors made by another embedding model. Run `index_conversations` to rebuild
  them; text search works meanwhile (#185).
- The opt-in static models `potion-code-16M` and `potion-base-8M` work. Their stored vectors are rebuilt at the next
  index with embeddings on (#183).
- `trace_route` follows prefixes given where a FastAPI router or Flask blueprint is mounted, across files (#175).
- `trace_route` and the OpenAPI export read more NestJS and Spring forms: constant and array paths, `@All`,
  `@Head`, `@Options`, `[Dto]` responses. A path that cannot be read is listed in `errors` (#174).
- Cached git analyses notice a commit in a repository without reflogs (#178).

### Added

- `codesift doctor` lists client entries whose directory is gone or unusable (#177).
- `match_group_contracts` finds `ky` calls (#182).
- `HF_ENDPOINT` selects an HTTPS mirror for static model files (#182).

## [0.26.13] — 2026-12-28

**Existing indexes must be refreshed once after this upgrade** (extractors `typescript` 3.1.0, `javascript` 1.1.0,
`sql` 1.1.0). Until `index_folder` has run on a repository, tools treat its index as stale and do not read it.
Refresh the main checkout first: new worktrees are then copied from it.

### Fixed (worktree indexing)

- **A new worktree no longer inherits files it does not have.** Its index is copied from another checkout, and
  gitignored files stored there were never removed. One repository carried about 195,000 files in its worktree
  indexes against 55,000 tracked ones. Paths that are neither on disk nor tracked by git are now dropped when
  the index is seeded.
- **A new worktree is no longer seeded from an index of an older extractor.** After an upgrade that bumps an
  extractor, `index_folder` reported success for such a copy and every tool then refused it as stale. A farther
  but current index is used instead; with none, the worktree is indexed in full.
- **An index that covers only part of the tree is not copied to a new worktree**, even when it is the only one. A
  large unrelated repository in the registry no longer rules out the indexes of a smaller one.
- **`index_folder` returns a job handle after five seconds** on the shared daemon instead of timing out; poll it
  with `index_folder({ job_id })`. `background: true` returns the handle at once. `index_folder` and `audit_scan`
  send progress notifications (#158).
- **Files are no longer indexed with zero symbols when parsers start together**, unchanged files are re-extracted
  after an extractor version bump, and a caller that joins a running index gets its file watcher (#170).

### Fixed (search and storage)

- A conversation rewritten within the same mtime is re-indexed, and a stale BM25 file is no longer marked
  current (#165).
- Requests for more than 900 symbol ids come back in index order, once each. An unreadable group registry is
  reported as an error (#167).
- Repository lookups reuse the parsed registry, single-file saves take the write lock before reading, and idle
  response caches expire (#154).
- Cross-repo contract scans are capped at 2,000 files per repository and report `truncated` (#153).
- The "different working tree" hint (H19) is muted per calling worktree, not for every worktree of a repo (#164).

### Fixed (analysis)

- JavaScript classes keep their `extends`, mixin heritage is recorded, and `x => x` has a signature. Two React
  pattern false results are gone (#168).
- NestJS, Express, Yii2, Spring, Python and Next.js route and decorator forms that were dropped or misreported;
  a NestJS queue-name pattern that could backtrack exponentially (#169).
- Constants resolve through tsconfig aliases, mixed Hono/Express repos match the right framework, and React
  diagnostics no longer overstate requirements (#157).
- Kotlin extension, KMP and sealed-hierarchy tools accept `max_results` and report `truncated` (#160).

- `trace_route` joins `APIRouter(prefix=)` and `Blueprint(url_prefix=)`. SQL statements no longer end at a `;` or
  `)` inside a block comment or a `$$` body (#171).

### Changed

- Response hints are counted per caller instead of per process, and two conversation directories with the same
  folder name no longer replace each other (#171).
- Usage telemetry classifies operational failures that were logged as `other` or not at all (#159).
- Tools that can call a remote embedding provider advertise `openWorldHint: true` (#157).

### Security

- Embedding model downloads are checked against the Hub's hash before they enter the cache (#160).
- `tar` is no longer in this repository's lockfile. The override applies to installs of this repository only (#161).

## [0.26.12] — 2026-12-05

### Fixed (tool reliability, 2026-12-05)

- **Tool budget 90 s → 300 s; whole-repo analyses get 600 s.** 13% of calls over three days were cut at
  90 s under host load. `audit_scan`, `scan_secrets`, `search_patterns`, `analyze_complexity`,
  `find_dead_code`, `impact_analysis`, `framework_audit`, `analyze_hooks`, `sql_audit`,
  `find_circular_deps` and `search_all_conversations` carry the 600 s cap; the `search_text` cap is
  60 s (#139).
- **Analyses that reach the deadline return what they finished**, marked `partial: true` with a reason,
  instead of nothing (#144).
- **Framework tools (PHP/Yii2/Laravel, Kotlin, React, Hono) are callable through the shared daemon** for a
  session whose `?cwd=` is such a project; they were enabled only from the daemon's own cwd (#142).
- **A worktree overlay re-walk keeps the overlay** instead of rewriting the whole index (#140).
- **Daemon log noise and `EISDIR` on directory paths in `index_file`** (#141).
- **`search_text` stops a catastrophic-backtracking regex at its cap** and keeps serving (#91).

### Fixed

- **`trace_route` follows Laravel route groups and resource routes.** It scans `routes/*.php` for
  literal route declarations, includes group middleware in handler results, and traces indexed
  methods referenced by controller strings or class arrays (#143).

### Changed

- **`codesift index <path>` exits when indexing finishes; `--watch` keeps it running.** Watching was the
  default, so agents and scripts that expected the command to return hung for hours (#124). `--no-watch` is
  still accepted.

## [0.26.11] — 2026-12-01

### Fixed

- **macOS gets the native core again.** GitHub stopped serving the `macos-14` runner label, both
  macOS native jobs were cancelled in 1 s, and 0.26.5–0.26.10 shipped without
  `@codesift/core-darwin-*`. On a Mac those versions ran on the TypeScript fallback — and a daemon
  pinned to `CODESIFT_NATIVE_STORE=1` failed every tool call with `no binary for this platform`.
  The release now builds on `macos-15`, refuses to publish without `darwin-arm64` and
  `linux-x64-gnu`, and smoke-tests the published package on macOS and Linux (native core loaded,
  index + search with `CODESIFT_NATIVE=1`).

## [0.26.10] — 2026-11-30

### Fixed

- **Antigravity: the `precheck-write` deny also names an `rg` lookup.** agy without CodeSift MCP tools was
  offered only MCP searches, could not comply and stopped without writing.

## [0.26.9] — 2026-11-30

### Fixed

- **Antigravity: CodeSift lookups through `call_mcp_tool` now unlock `precheck-write`.** agy loads MCP tools
  lazily and sends a search as `call_mcp_tool {ServerName, ToolName, Arguments}`; the gate ignored it, so after
  following its own deny hint agy could not create any new source file.

## [0.26.8] — 2026-11-30

### Added

- **Antigravity CLI support for `precheck-write`.** The hook checks new source files against
  shell and CodeSift lookups since the last explicit user prompt. `codesift setup antigravity`
  installs the hook in `~/.gemini/config/hooks.json` and backs up existing hooks before adding it.

### Fixed

- **Antigravity setup continues when hooks are unreadable.** `codesift setup antigravity` and
  `codesift setup all` warn and leave empty, whitespace-only, or invalid
  `~/.gemini/config/hooks.json` files untouched.
- **`codesift setup codex` preserves the configured MCP transport** when no transport is requested,
  including with `--force`. Older HTTP URLs gain `client=codex` without changing the daemon address.

## [0.26.7] — 2026-11-29

Codex agents now get the search-first gate too.

### Added

- **`precheck-write` covers Codex `apply_patch`.** Every `*** Add File:` in the patch is checked against
  the lookups in the Codex rollout (CodeSift MCP calls and shell `rg`/`grep` since the last user message);
  the deny is the standard PreToolUse `permissionDecision: "deny"`, which Codex shows to the agent.
  `codesift setup codex` installs the `apply_patch` entry at a stable index (Codex trusts hooks by index;
  trust a new hook once in the TUI `/hooks`). Shell hooks stay retired. (#119)

## [0.26.6] — 2026-11-28

The search-first deny now shows the code that probably already does the job.

### Added

- **`precheck-write` lists existing code in its deny.** Up to 3 existing files and 3 existing symbols
  whose names match the new file's stem words, read from the repo's SQLite index (read-only, works
  while the indexer holds it). The queries run in a child process killed after 400 ms
  (`CODESIFT_HINT_BUDGET_MS`); a timeout or a missing/broken index gives the plain message as before,
  with one `[codesift] existing-code hint skipped (<reason>)` line on stderr. Tests, declarations and
  build/vendored paths are never suggested. (#116)

### Changed

- `sqlitePathFor` lives in the dependency-free `src/storage/index-paths.ts` (still re-exported from
  `index-migration.ts`), so hooks share the storage layer's index path rule.

## [0.26.5] — 2026-11-14

The search-first gate now asks for a lookup of the code being written, not any lookup.

### Changed

- **`precheck-write` unlocks only on a lookup that names the new file.** Agents always run some search
  after a prompt, so "any lookup" never denied (transcript measurement, 2026-11-13). The wanted words
  are the file stem's and folder's words (split on camelCase, acronyms and any non-letter, 4+ letters,
  generic words such as `utils`/`index` dropped); a lookup counts when a word it searched starts with a
  wanted word's first 6 letters, or a searched word of 4+ letters is a prefix of a wanted one. Regex
  escapes (`\b`, `\w`) are stripped first, and batch queries (`codebase_retrieval`) are read through.
  The deny message names the wanted words. Codex is not covered yet: it fails open.

### Fixed

- **Auto-prune runs one check at a time.** A scheduler tick that fired while the previous check was
  between reading and writing the stamp spawned a second sweep. Seen only in tests under load (the
  daemon checks hourly), where it made `tests/cli/auto-prune.test.ts` flaky.

## [0.26.4] — 2026-11-02

Clients can now tell a lookup from a tool that changes something.

### Added

- **Every tool now reports MCP annotations** (`readOnlyHint`, `destructiveHint`, `idempotentHint`,
  `openWorldHint`) in `tools/list`, so a client can tell a lookup from a tool that changes something.
  A new tool with no classification reports none and fails the test until it is listed. They are
  hints, not a security boundary.

## [0.26.3] — 2026-10-28

Two checks against duplicated code, for every agent in every indexed repo.

### Added

- **`codesift dup-check`** compares every function a branch adds or changes (committed, staged,
  unstaged and untracked, against the merge base) with the repo's index and reports copies of existing
  code. Exit 1 on findings; no index exits 0 (`--strict`: 2). Unchanged code is never reported, so old
  clones need no baseline. An intentional copy carries `// codesift-dup-ok: <reason>` within three lines
  above it. The default base is the nearest remote integration branch (`origin/develop` before a stale
  `origin/HEAD`). 6.6–8.8 s on a 16k-file monorepo. `zuvo:review` and `zuvo:build` run it.
- **`codesift precheck-write`** (PreToolUse Write hook, installed by `codesift setup claude --hooks`):
  a NEW production source file in an indexed repo is refused until the agent has looked something up
  since the last prompt — any CodeSift discovery tool, Grep/Glob, grep/rg in Bash or an Explore agent
  counts. A subagent is judged by its own transcript. Edits, tests, `.d.ts` and generated output are
  never gated; an unreadable transcript allows. `CODESIFT_SEARCH_FIRST=0` turns it off.

### Changed

- **A command's own exit code survives.** The CLI used to exit 0 after every command, so no gate could
  fail a hook; `wiki-lint`, `journal-lint` and `telemetry` now also exit 1 when they report problems.

## [0.26.2] — 2026-10-23

### Fixed

- **Codex waits 120 s for the CodeSift handshake instead of its 30 s default.** CodeSift is
  `required = true`, so a late handshake ended the session before its first turn: every caretaker take
  that died at start on the sessions host (2026-10-13 ×2, 10-14, 10-19) was "codesift: timed out
  handshaking with MCP server after 30s" while the daemon was indexing. `setup codex` writes
  `startup_timeout_sec = 120` and adds it to an existing entry that has none; an explicit value is kept.
  An unreachable daemon still fails at once (connection refused).

## [0.26.1] — 2026-10-23

A new worktree seeds its index from the right donor again, instead of paying a full index.

### Fixed

- **A near-empty index is no longer picked as a seed donor.** A worktree indexed only through
  `include_paths`, or whose walk found nothing, registers with a handful of files and still won at the
  nearest commit. The overlay came out empty ("parent index is empty") and the new worktree paid a
  full index: on 2026-10-23 every new rdesigner caretaker worktree indexed ~31k files, 35–70 min at
  ~7 cores each, which overloaded the sessions host. A candidate with under half the files of the
  largest index in its family is now passed over.
- **Worktrees seed index and vectors from sibling branches**, not only from commits in their own
  history. Worktrees cut from one develop commit each sit on their own feature commit, so each seeded
  from an ancestor far back (best donor 239 → 51 commits on the live registry).

## [0.26.0] — 2026-10-15

Embeddings can come from any OpenAI-compatible API (OpenRouter + `voyageai/voyage-4-lite` here), and
a worktree reuses the vectors it already has instead of paying for them again.

### Added

- **`CODESIFT_OPENAI_BASE_URL` / `CODESIFT_OPENAI_MODEL` / `CODESIFT_OPENAI_DIMENSIONS`** point the
  `openai` provider at any OpenAI-compatible endpoint. Picked by a retrieval benchmark of 15
  non-Chinese OpenRouter models on this repo (300 docstring queries over 2,569 functions):
  voyage-4-lite MRR 0.878 with `input_type`, ~$0.75 for rdesigner's 498k symbols. A voyage model is
  told which side a text is on; vectors of another width than configured are refused.
- **`CODESIFT_EMBEDDING_CONCURRENCY`**: embedding batches in flight at once, 4 by default for a remote
  API (1 for a local model or a loopback server). A batch that fails no longer discards the ones that
  succeeded beside it.

### Fixed

- **An embedding run reuses its stored vectors whatever their size.** The resident-cache budget used
  to bound that load; rdesigner's 1024-dim vectors (~2.0 GB) were over it, so every worktree that had
  cloned them re-embedded all 498k symbols (~$1 each on OpenRouter).
- **Text that only moved to another line keeps its vector.** Ids end in the line number, so a line
  added near the top of a file re-embedded every symbol and chunk below it.
- **Node's 250 ms per-address connect cut-off** failed every request to OpenRouter on a loaded Mac
  (TCP connect 280 ms, IPv6 unreachable); remote embedding calls now allow 2 s.
- **Lone UTF-16 surrogates** (a source cut in the middle of an emoji) are replaced before a request:
  Voyage rejected the whole batch with HTTP 400.

## [0.25.0] — 2026-10-14

A linked worktree's index stops being a full copy of its donor: it holds only the files it changed
and reads the rest from a shared read-only base (802 MB → 15 MB per worktree on a 549k-symbol index).

### Changed

- **A linked worktree's index is an overlay on a shared base, not a full copy of its donor.** The
  worktree's database holds only the files it changed; the rest is read from a read-only
  `base-<hash>.db` that every worktree seeded from the same donor commit shares. On the sessions host
  each caretaker worktree of tgm-survey-platform held a 2.5 GB copy (14 of them, 35 GB). On a real
  548,954-symbol index the overlay is 5.2 MB against 802 MB, and every read path answers identically
  (TypeScript and Rust store, call graph included). Re-walking a worktree writes only the files that
  changed, so the overlay stays small; a re-walk that changed more than a quarter of the files writes
  a whole index and the database becomes a plain one. `prune` removes a base once no index points at
  it (`overlay_bases_kept` / `overlay_bases_removed`). Native ABI 27.
  Writing through an overlay needs SQLite 3.53 (Node 24 or the native core); on Node 22 without the
  core a worktree is indexed in full instead.

### Fixed

- **A second `index_folder` of a seeded worktree no longer re-parses the whole tree.** The seed kept
  the donor's mtimes, so every file looked modified to the next walk and to `index_file`; the seed now
  records the worktree's own mtimes once the catch-up has re-read the files that differ.

## [0.24.0] — 2026-10-12

Semantic search moves into the Rust core: vectors are stored in a binary file 5× smaller than the
ndjson, load in about a second, and a query takes tens of milliseconds instead of ~650 ms on the
largest repo. Worktrees stop re-embedding what a sibling already has.

### Changed

- **Semantic search ranks vectors in the Rust core.** On a 463k-vector repo a query takes 19–57 ms
  instead of ~650 ms, and the vectors live outside the V8 heap. Rankings are identical, ids and scores.
  Without the native binary the TypeScript path runs as before.
- **Vectors are stored in a binary file** (`<hash>.embeddings.vec`, checksummed), 5× smaller than the
  ndjson. Rust loads it in 1.2 s instead of 51.8 s for the ndjson in TypeScript. Existing ndjson files
  are still read, and are replaced on the next embedding run; `prune` reclaims an ndjson once a valid
  `.vec` holds its vectors. Rollback: `CODESIFT_VECTOR_FORMAT=ndjson`.
- New budget for vectors in Rust memory: `CODESIFT_MAX_VECTOR_CACHE_MB` (default RAM/32, at most
  8 GB), reported in `/health` as `native_vectors`.

### Fixed

- Semantic search no longer gives result slots to vectors of symbols deleted since the last embedding
  run, and no longer returns ids that have no file in the index.
- **A worktree reuses the vectors of its nearest checkout that has them**, not only those of the
  checkout its index was seeded from; a repo with no vectors of its own starts from its nearest
  sibling's. An empty vector file or a checkpoint no longer blocks that. Before, a fresh rdesigner
  worktree re-embedded all 463k symbols while a sibling 60 commits back held every one of them.
- **The embedding request cap is machine-wide**, not per process: the daemon embeds each repo in its
  own child, and eight children at once put ~30 requests in front of one local model.
- **Chunk embedding passes reuse, checkpoint and clone** like the symbol pass. No large checkout had
  ever finished one.
- **`prune` no longer deletes live chunk indexes.** A published chunk generation was read as an
  interrupted write and collected an hour after its run: 68 of 70 chunk manifests here pointed at
  files that were gone. Nor does it delete a superseded ndjson when a vector file changed while it
  was being verified.
- A watcher acts only while it serves its repo name; an old watcher's delete events could remove
  symbols from a re-rooted repo's search index.

## [0.23.0] — 2026-10-11

Large repositories get cheap to search: indexing honours `.gitignore`, and the native BM25 index is
saved, reloaded and no longer holds every symbol in memory.

### Changed

- **Indexing honours `.gitignore`.** The walker, `index_file` and the watcher skip what git ignores
  (tracked files always stay; outside a git checkout nothing changes; `CODESIFT_RESPECT_GITIGNORE=0`
  turns it off). On one repo 80% of the index — 1.15M of 1.43M symbols — came from gitignored copies of
  the source tree, and so did most of its BM25 index, its call graph and the tool timeouts on it. The
  first reindex after upgrading drops them; the partial-walk guard reads that shrink as expected.

- **The native BM25 index is saved and reloaded** instead of being rebuilt on every cold start
  (`<hash>.bm25n.bin`, written after a build that took over a second). A file edited since the save is
  re-applied on load; a different codesift version or extractor rebuilds.
- **Code indexes no longer keep every symbol in memory for search.** Hits are read from the index by
  id. On a 1.43M-symbol index the first `search_symbols` drops from 27.5 s to 1.9 s and the process from
  4.6 GB to 2.2 GB; each cached large index stops holding ~2.4 GB of heap no budget counted.
- After an out-of-process reindex the daemon loads the saved BM25 index instead of rebuilding it.
- **`prune` reclaims the space a reindex frees.** It runs `VACUUM` on index databases of at least 64 MB
  with at least half their pages free, outside the registry lock, skipping any database being written.
  On the maintainer's machine two runs took the data directory from 158 GB to 104 GB.

## [0.22.0] — 2026-10-10

The Rust core is complete (ADR-006) and its store is now on by default. With a platform package
installed, storage, BM25, parsing, import extraction and the call graph all run in Rust; without one,
or with `CODESIFT_NATIVE=0`, the TypeScript path runs exactly as before.

### Changed

- **The native store is on by default.** After a 24 h monitored daemon run (0 crashes, 0 SQLite
  errors) it follows `auto` like every other component. Each process picks one SQLite copy once, so
  the single-owner guarantee holds either way. `CODESIFT_NATIVE_STORE=0` turns it off.
- **The call graph is built in Rust,** off the main thread, and cached until the index changes.
  `trace_call_chain`, `impact_analysis`, `trace_route`, `classify_roles` and `explore` use it. On a
  1.4M-symbol repo, `trace_route` went from 145.6 s / 2.4 GB to 68.9 s / 0.9 GB.
- **No tool loads the whole index any more** except the TypeScript fallbacks, which run when there is
  no native graph. Examples:
  - `review_diff` on a large repo: 4.3–5.7 GB → 0.6–1 GB, no timeouts.
  - `get_knowledge_map`: 25.8 s → 2.7 s.
  - `find_dead_code`: 12.9 s → under a second.
  - `taint_trace`: 5.1 s → 0.5 s.

  A test fails on any new full-index load.
- **Import extraction for `.ts`/`.tsx` runs in Rust,** in parallel. Whole-repo scanners push their filters
  into the store, so far fewer symbols cross into JavaScript.
- **Cache budgets scale with RAM above 32 GB.** BM25 and the Rust call graphs now get RAM/32 (capped at
  8 GB); BM25 used to stop at 1 GB and the graphs were bounded only by count. Each budget can be
  overridden (`CODESIFT_MAX_BM25_CACHE_MB`, `CODESIFT_MAX_CALL_GRAPH_CACHE_MB`).
- **`/health` reports embedding runs** (`embeddings`): provider, failures in a row overall and per repo,
  the last error, and an `alert` once it looks like an outage.
- **An interrupted embedding run resumes from its finished batches.** It refuses vectors made by a
  different model.

### Fixed

- Every tool with a response shortener (`trace_route`, `analyze_complexity`, `find_clones`,
  `analyze_hotspots`, `nextjs_route_map`, `nextjs_metadata_audit`, `framework_audit`) failed on any
  answer above ~52K characters with "Cannot read properties of undefined (reading 'length')".
- `get_symbol`, `find_and_show` and `get_context_bundle` returned a body shifted into the preceding
  comment whenever non-ASCII text appeared above a declaration: the offsets are UTF-16 code units and
  were read as bytes.
- Worktree seeding parses `git status` with `-z`. Before, paths with spaces or non-ASCII characters,
  and renames, never matched a file.
- Worktree seeding no longer leaves a donor's embedding metadata behind when placing its vectors fails.

## [0.21.1] — 2026-10-09

The Rust core (ADR-006) ships for the first time, as optional per-platform packages
(`@codesift/core-darwin-arm64`, `-darwin-x64`, `-linux-x64-gnu`, `-linux-arm64-gnu`,
`-win32-x64-msvc`). npm installs only the one matching the machine; without it, or with
`CODESIFT_NATIVE=0`, everything runs on the TypeScript path exactly as before. `/health` → `native`
says which one is in use.

### Changed

- **BM25 and parsing run in Rust when the core is present.** BM25 postings live outside the V8 heap
  (353k-symbol repo: 400 MB → 14 MB retained; a conversation index 870 MB → 7 MB), and every tree-sitter
  extractor (TS/TSX/JS, Python, Go, Rust, PHP, Kotlin, Gradle KTS, Java, Ruby, CSS) runs on native
  tree-sitter off the main thread. Both are 1:1 ports, checked at 0 differences against the TypeScript
  implementations (BM25 on 5 real indexes; extraction on ~4.6M symbols).
- **The native store is still opt-in** (`CODESIFT_NATIVE_STORE=1`). With it on, every SQLite database the
  process opens goes through the core's own `DatabaseSync` (a port of `node:sqlite`), so one SQLite copy
  owns every index file.

### Fixed

- `service install` no longer copies credentials (`*_KEY`, `*_TOKEN`, `*_SECRET`, `*_PASSWORD`) from the
  shell into the plaintext LaunchAgent / systemd unit; it names the ones it skipped.
- A stream's early stop (`onBatch` returning `false`) and its `limit` now apply to the whole stream, not
  to each 900-id chunk.

## [0.21.0] — 2026-10-08

The shared daemon stops starving its own requests. Measured on the sessions host before this
release: while it indexed a new worktree, `/health` read `busy` with ~2.2 s of event-loop lag and
`search_symbols` on a large repo hit its 90 s timeout. Two causes, both addressed.

### Changed

- **The daemon indexes in a child process.** `codesift serve` hands `index_folder`, the large-HEAD-move
  refresh, the worktree seed/catch-up and the embedding pass to `index-child` / `embed-child`, then
  drops its caches when the child finishes. Benchmark (`scripts/bench-index-event-loop.mjs`, 4,000
  files / 428,000 symbols, a cheap call every 50 ms): worst event-loop stall **7,542 ms → 49 ms**,
  time spent in stalls ≥100 ms **225 s → 0**, cheap-call p99 **355 ms → 4 ms**. The CLI, stdio servers
  and tests still index in-process; `CODESIFT_INDEX_OUT_OF_PROCESS=0|1` overrides.
- **~125 tool call sites read only the rows they need instead of materialising the index**
  (ADR-004 stage 2). The hot lookups — `get_file_outline`, `get_file_tree`, `get_repo_outline`,
  `get_symbol(s)`, unranked `search_text`, `diff_outline`, `changed_symbols`, LSP — went from ~2 s /
  644 MB to 45–390 ms / 5–14 MB each on a 435,629-symbol index; under daemon load a cold full load
  was ~16 s. Framework tools (Next.js, Astro, React, Nest, Hono), Python, PHP/Yii, SQL/Prisma,
  Kotlin and several analyses followed. Each batch has a real-index test asserting the narrow result
  equals the full-index one. The call-graph tools, ranked `search_text`, `review_diff`, `plan_turn`
  and a few others still load the full index — see ADR-004.

### Fixed

- `findSymbols` returned `namePrefix` matches case-insensitively and in name order on SQLite (not on
  the JSON backend), so a `limit` picked different rows per backend.

- Index children are bounded: a SIGKILL ceiling (3 h index, 6 h embed —
  `CODESIFT_INDEX_CHILD_TIMEOUT_MS` / `CODESIFT_EMBED_CHILD_TIMEOUT_MS`), at most 2 at once across
  repos (`CODESIFT_INDEX_CHILD_CONCURRENCY`), and the daemon's resident caches are dropped whatever
  the child's outcome. The daemon's own incremental writes (`index_file`, the watcher) `await` a
  running child of that index instead of spinning on SQLite's lock inside a synchronous call.

### Known

- A writer in ANOTHER process — the CLI's `postindex-file` hook — still meets a running child's write
  lock through SQLite's 5 s busy timeout, as it did against an in-process daemon write before.
- A child loads the whole index into its own heap, so RSS peaks at roughly double during indexing.
- Structural follow-ups from the release review are in `memory/backlog.md` (B-0210-*).

## [0.20.2] — 2026-10-07

### Fixed

- **`search_text`, `find_references` and `migration_lint` returned absolute paths on Windows.**
  Each stripped `root + "/"` from what the external tool printed, and on win32 ripgrep keeps the root
  exactly as given and joins the rest with `\` — `C:\Project\modules\x.php`, `C:/Project/modules\x.php`
  for a forward-slash root, or `modules\x.php` relative to its cwd — so the prefix matched none of
  them (confirmed on a Windows install, rg 15.2.0). All three now go through `relativeIfWithin`,
  which keeps the platform separator so results compare equal to the index's own paths.
- **`find_references` never dropped build output on Windows**: the noise filter compared `dist\x.js`
  against `dist/`. It now ignores the separator.
- **0.20.1's postinstall failed `npm ci` in any clone without a build** (fresh checkouts, CI, the test
  farm): `node ./dist/postinstall.js` ran before `dist/` existed. A root `postinstall.mjs` now skips
  configuration when `dist/` is absent. Installs from npm were not affected.

## [0.20.1] — 2026-10-07

Windows fixes, from a Windows install report. Until this release `npm install -g codesift-mcp`
could not complete there at all.

### Fixed

- **`npm install -g` rolled back the whole install on Windows.** The postinstall was a shell line
  with `2>/dev/null` and `;`, and npm runs lifecycle scripts through `cmd.exe`, where `/dev/null`
  does not exist. The script exited 1 and npm restored the previous version without a clear reason.
  It is now `node ./dist/postinstall.js`, which always exits 0; a test fails if a user-machine
  lifecycle script regains POSIX-only syntax.
- **`codesift setup claude` registered the server where Claude Code never reads it.** It wrote
  `mcpServers` into `~/.claude/settings.json`; user-scope MCP servers live in `~/.claude.json`
  (what `claude mcp add -s user` writes). The tools never loaded while the SessionStart banner still
  said "CodeSift MCP is available" — it only looked fine where someone had also run `claude mcp add`.
  Setup now writes `~/.claude.json` (an existing entry with the same invocation is left alone, `env`
  included) and removes the dead `settings.json` entry. Hooks stay in `settings.json`, where they
  belong.
- **On Windows the registered command was an MSYS path** (`/c/Users/…/npm/codesift-mcp`, from Git
  Bash's `which`) that Node cannot spawn. Setup now registers `node <package>\dist\server.js`.

- **`index_file` never matched a repository on Windows.** The root-containment check was
  `absPath.startsWith(r.root + "/")`, which compares `C:\Project\modules\x.php` against `C:\Project/`
  and never matches. Every call failed with a misleading "checkout is not indexed", and the
  PostToolUse hook silently refreshed nothing, so the index went stale under every edit (reported from
  a Windows install on 0.17.0; still present in 0.20.0). The `output_dir` guard in `wiki-generate` and
  the `output_path` guard in `generate_claude_md` had the same check and rejected every valid path
  there. All three now go through `isPathWithin` (`path.relative`: platform separator, drive letters,
  case-insensitive on win32).
- **The daily auto-prune swept once per daemon process.** It was a single `setTimeout` armed at start,
  so prune's second pass needed a restart, and a daemon started while the stamp was fresh never swept
  at all. Measured: 69 dead-root indexes holding 37.26 GB. Now an hourly check; the 24 h throttle is
  unchanged, and the child's output goes to `<dataDir>/auto-prune.log`.

### Documentation

- Windows: close every MCP client before upgrading — a running server holds native `.node` files
  open and npm fails with `EBUSY` / `EPERM`.
- Author name corrected to Greg Laski (`package.json`, `LICENSE`, ADRs).

## [0.20.0] — 2026-10-02

Multi-host usage telemetry stopped being a star with one reader, and the collector address stopped
being env-only. Both faults were silent by construction: every sender was healthy, every watermark
advanced, and the aggregate nobody could see was frozen for a month.

### Added

- **The multi-host usage sync is two-way.** Pull-only left every analysis describing one machine, so
  `usage_stats` on any host but the hub answered about that host alone. `sync-usage-remote.sh --both`
  now pushes the local log as well as pulling the peers'.
- **The hub relays what it pulled.** Pushing only our own log still built a star only the hub could
  read: measured right after the two-way sync went in, the Mac saw 4 hosts and the sessions host saw
  2, because the farm hosts' logs reached the hub and stopped there. `--both` now fans out every file
  already in `usage-remote/` to each peer, skipping the one that belongs to that peer — a machine must
  never receive its own rows as "remote" or every reader counts them twice. Verified on all four: each
  peer holds exactly the other three logs, and the two machines with the CLI installed now agree
  (133,910 vs 133,911 calls, the one-row drift being live traffic between the two calls).

### Fixed

- **The telemetry collector address was overridable only by an environment variable, so the senders
  and the reader used different hosts.** The collector moved on 2026-09-07; `DEFAULT_TELEMETRY_URL`
  still named the old one, and `CODESIFT_TELEMETRY_URL` is the one mechanism that cannot be made to
  reach every launch path — this project already paid for that lesson with host tags, where 1,109 of
  1,370 calls stayed mis-tagged with the LaunchAgent in place because a GUI-launched agent never sees
  `launchctl setenv`. Measured a month later: **zero codesift ingests in the collector's entire
  container log**, newest stored file `2026-08-31.jsonl`, while every sender was healthy and advancing
  its watermark daily — to the old host, which is still live. Nothing failed anywhere, which is why it
  lasted a month, and the retro reader re-reported the same "181 retros from 14 foreign installs"
  every 2 h since August. Frozen fleet intelligence is indistinguishable from a quiet fleet.
  `endpoint()` now resolves env → `config.json` → baked default, because config.json is read by the
  process itself whatever launched it. The baked default is deliberately **unchanged**: moving it would
  redirect every anonymous install, including the ten that are not ours. After setting the file on all
  four machines the reader returned **256 retros from 19 installs**, the first movement in a month.

### Documentation

- The usage-sync peer list is an ssh alias, and on a farm host the wrong alias finds nothing.

## [0.19.2] — 2026-10-01

Two fixes, and a tag so the fleet picks them up: every host builds CodeSift from the newest `v*` git
tag (deliberately not npm, which still lags at 0.17.0), so a commit on `main` reaches nothing until a
tag exists.

### Fixed

- **`/health` reported a heap ceiling it had guessed at.** It scanned `process.execArgv` for
  `--max-old-space-size=` and, finding nothing, approximated V8's default as
  `min(4096, max(2048, totalmem/32))`. `execArgv` is EMPTY when the flag arrives through NODE_OPTIONS
  — which is how a systemd user unit can set it — so on such a host the daemon genuinely had
  8,384 MB while `/health` said 4,096: `heap_used_pct` inflated 2x, and `classifyVitals` would have
  declared memory pressure at half the real usage. The approximation could not even produce the value
  its own comment named (V8's default is 4,288 MB on that class of machine; `min(4096, …)` caps below
  it). `getHeapStatistics().heap_size_limit` is authoritative in all three cases — flag in argv, flag
  in NODE_OPTIONS, no flag — and costs nothing.
- **The TypeScript language server is pointed at a TypeScript install when the workspace has none**,
  so the LSP bridge stops failing on repos that do not depend on `typescript` themselves.


## [0.19.1] — 2026-09-28

0.19.0 was tagged but never reached the registry — its publish job failed on an npm token, as every
release job has since 2026-08-10. This is the same release plus two fixes its own third cross-model
pass found after the tag was cut.

### Fixed

- **Two once-per-process guards on the shared-cache compaction path were dead code, and the second was
  wrong.** `compactedAtSize` recorded the size the file STARTED at, before the rename, so a 4 GB file
  compacted to 256 MB would have needed 4 GB again before the next rewrite rather than the 3x-budget
  threshold its own comment promised — and a compaction that failed was blocked from retrying. Fixing
  the order exposed that the guard cannot fire at all: `loadSharedCache` memoises, so its memo is the
  once-per-process bound and both guards were unreachable. Removed rather than corrected, with the real
  mechanism documented. What remains unbounded, and is now recorded: a long-lived process compacts once
  and then appends for the rest of its life without looking again.
- **Two BM25 id-table chunks claiming the same slot now rebuild instead of letting the later one win.**
  This writer cannot produce an overlap, so a file that has one is corrupt — and taking the later chunk
  attaches a different symbol to every posting that referenced the slot, which searches cleanly and
  answers wrongly.


## [0.19.0] — 2026-09-28

The data directory was 141 GB and the daemon was at 15,194 MB of a 16,384 MB heap. Every bound that
should have stopped both already existed; each was unreachable for its own reason.

**Migration:** the persisted BM25 format changes v1 → v2, so every install rebuilds its BM25 caches
once, on first use per repo. Nothing is lost — the cache is derived — and `prune` reclaims the v1
files, which are unreadable from this version on. On the machine this was developed against that was
47.96 GB.

### Fixed

- **Three cleanup paths existed and each was blocked separately, leaving 149 temp files / 11.15 GB,
  the oldest three weeks old, a day after a `prune` that reported success.** `bm25-store` and
  `edge-cache` were the only large-artifact writers that never called `cleanupOrphanTempFiles`, and
  they held 6.93 of the 7.17 GB of `.tmp.*`; `writerPidIsAlive` parsed only `.generation.<pid>.`, so
  adding a sweep to those two without teaching it the `.tmp.<pid>` shape would have deleted a LIVE
  1.7 GB write (the hour guard is not enough when the daemon's event loop is 38 s late); and `prune`
  checked `live.has(hash)` *before* it could reach the tail `artifactPattern()` had grown for exactly
  this, which made that arm reachable only for a repo being de-registered in the same run — 1,507 of
  1,511 registry roots were present. Pid liveness is now trusted only inside a 24-hour window,
  because pids recycle and an unrelated live process would otherwise pin an abandoned write forever.
- **The shared embedding cache was a growth loop, not a leak.** The reader stops at its 256 MB
  budget and the writer deduplicates against the map that read produced, so every key past the
  budget was invisible to every process and was appended again on the next pass. Measured: a
  12.97 GB file, 3,309,550 records, of which the reader could ever see 268 MB / 87,381 records
  (2.6%), and **59.2% of the file was duplicate**. v1's unconditional append was treated as a defect
  at 11.3% repeats; this was five times worse, and arrived by bounding the reader without bounding
  the writer. The file is now compacted to what the reader can use — 12.97 GB → 270 MB.
- **Write-ahead logs had no owner.** SQLite truncates a `-wal` on a clean last close, and this
  server's connections routinely do not close cleanly. `prune` now checkpoints logs whose database
  no other process holds: 1,488 files / 4.17 GB → 0.01 GB.
- **A second BM25 cache had no bound of any kind** — no LRU, no budget, no entry cap, and nothing had
  ever removed an entry from `tools/conversation-cache.ts`. Its size is not bounded by what is on
  disk either, because the loader builds from symbols: 3 of 1,258 conversation repos had a persisted
  index at all. One `search_all_conversations` retained **2,784 MB** permanently (a second identical
  call took 0.6 s, which is what proved the memory was still referenced). It now carries a quarter of
  the BM25 budget — four full-tier budgets in one process is 4 GB of deliberate residency, which is
  how a process with correct individual bounds still reaches its ceiling.
- **The missing bound was masking a correctness defect.** The conversation index lookup was
  `if (!bm25) build`, with no revalidation, so the first search in a process fixed the answer for
  that process's life — on a daemon up 27 hours, conversation search could not see anything recorded
  since its first call. Eviction happens to refresh, so bounding a cache hides one that never
  revalidates.
- **Three temp-file writers shared one name, so two concurrent saves spliced into one file.**
  `saveBM25Index`, `saveEdgeCache` and the new compaction all named their temp file
  `<target>.tmp.<pid>` — no nonce — and there is no single-flight guard on the BM25 miss path the way
  there is on index loads. Two concurrent misses for one repo in ONE process, which is the shared
  daemon's normal shape, opened the same path and whichever renamed last won with interleaved
  content. `atomicWriteFile` had carried the correct reasoning in its own comment for months; these
  three did not. All now carry a per-call nonce.
- **`prune` could create the database it was about to checkpoint.** `new DatabaseSync(path)` creates
  the file when it is absent, so a stray `-wal` with no database had this command manufacture an
  empty one. Reclaiming bytes must not create artifacts.
- **Compaction was guarded "once per process", which is the wrong bound for a daemon that runs for
  days.** It appends throughout, so the tail regrew and nothing looked again until a restart — how
  this file reached 12.97 GB in the first place. The guard is now the size at the last compaction:
  one rewrite per threshold-crossing.
- **The BM25 id-table bound is the file's own `symbolCount`**, not a round 50M constant that still
  permitted a 50M-element sparse array from one corrupt integer. The table cannot hold more ids than
  the index has documents.
- **`/health` read `caches=0` as a substring**, so `?notcaches=0` also switched the report off.
- **`conversation_turn` counts were over-reported on the fast paths** by exactly the number of
  compacted sessions, because a compacted session carries one `conversation_summary` symbol on top
  of its turns (15,894 against a scanned pass's 15,887, with 7 compacted).

### Changed

- **Persisted BM25 indexes intern their symbol ids (format v2).** v1 wrote the full id —
  `repo:file:name:line`, averaging 121 characters — into every postings entry, and a document appears
  once per token it contains: measured on a real 53 MB index, 398,712 postings pairs over 17,410
  distinct ids, **22.9 repeats each and 91% of the file**. That made the cache not worth its disk —
  the largest conversation index produced a 1,975 MB file whose load was only 1.4x faster than
  rebuilding. The ids now live in a chunked table the postings reference by index: that file is
  **165 MB (8.4%)** and loads **4.26x** faster than a rebuild, and a code index of 17,459 symbols went
  from 53 MB to 6 MB (11.1%).
- **Conversation indexing detects change instead of redoing everything.** Nothing did, so every call
  re-read every `.jsonl`, re-extracted every turn and rebuilt the index — and `persistConversationIndex`
  stamps `updated_at: Date.now()`, so it invalidated its own cache every time. `FileEntry.last_modified`
  recorded when the scanner ran rather than when the file changed, and `mtime_ms` — documented in the
  type as "for incremental skip" — was never set; both now hold the file's mtime. An unchanged
  directory is skipped; a changed one re-extracts only the sessions that moved and amends the loaded
  index with `updateBM25ForFile`, falling back to a full pass past 50% changed (measured: amending
  wins 2.57x at 50% and loses 3.3x at 75%, because each amended file is a remove-then-add over shared
  postings maps and the churn compounds). A 797-session directory went from a 71 s pass to 21 s, and
  an 802-session one from 10.1 s to 0.04 s when nothing changed.
- **Incremental passes write only the rows that moved**, via the `saveIncremental` /
  `removeFileFromIndex` that already existed for the code path — 1,494 ms to rewrite a
  15,838-symbol index against 0-1 ms for one file. Both writers stamp `updated_at` themselves, so the
  BM25 header is written from the value read back off the database; assuming it made every later
  search reject the file and rebuild, silently, with nothing failing.
- **`search_all_conversations` fans out with a bounded worker pool.** It was one `Promise.all` over
  every conversation repo, written when its own comment said "~20+"; this install has 1,258, so a
  single call put that many index loads and BM25 builds in flight at once, past the two-at-a-time gate
  the code path has for exactly that. First call 53.7 s → 16.6 s → **21.9 s cold / 5.8 s repeat** once
  the persisted indexes exist.
- **A budget stop no longer reports "stopped early at an unreadable record."** It named corruption as
  the cause of a deliberate limit, on a clean 12.97 GB file.

### Added

- **`/health` reports `caches`** — entry count and each cache's own priced bytes, per cache
  (`?caches=0` opts out). Attributing 15.2 GB of heap took an afternoon of standalone probes because
  `/health` reported the total and nothing about who held it; two of the four things that afternoon
  found were caches with no bound, and neither was visible from outside. Do not read
  `heap_used_mb` minus that sum as unattributed retention: `heapUsed` includes uncollected garbage
  (3,352 MB against 1,187 MB of priced caches 103 s after a restart, holding exactly one index).
- **`prune` reclaims BM25 caches written by a superseded format** (`bm25_superseded_format`) and
  reports `wal_checkpointed` / `wal_reclaimed_gb`. A format bump otherwise strands every existing
  file: they are rejected on read and only overwritten when that repo is indexed again, which for a
  repo nobody touches is never.
- **`index_conversations` reports `unchanged` and `incremental`** with `changed_sessions`, so a caller
  can tell a skip from a scan. A skip reports stored symbols rather than turns — that split is not
  stored per file — and says so rather than silently differing from a scanned pass.


## [0.18.1] — 2026-09-25

Four defects, all found by reading this install's own `~/.codesift/usage.jsonl` and daemon log rather
than the code.

### Fixed

- **`H19` was a false alarm in 98.4% of its firings, and repeated on every call.** The hint means "you
  were handed a working tree you did not ask for", but the condition was only "resolved root ≠ CWD's
  tree". Over 14 days it fired 2,721 times — **2,678 of them on a repo the caller had named with the
  `@<worktree>` suffix**, i.e. by the registry name that exists only because that tree is indexed
  separately — and never once on a path. The answers were fine, measurably: `search_text` calls
  carrying H19 came back empty *less* often than calls without it (19.1% vs 23.8%). The advice was
  wrong too, since `index_folder(path=<cwd>)` names the caller's own tree rather than the one asked
  about. A `@` suffix now suppresses it, and it is emitted once per repo per session (one 26-hour
  session had collected 932 copies, all after its own first `index_folder`). What still warns is the
  case that motivated the hint: a **bare** name resolving to the main checkout from inside a linked
  worktree, and an absolute path binding to a registered ancestor.
- **`empty_result_rate` reported 100% for three tools that cannot be empty.** `index_file` (792
  calls), `index_folder` (570) and `describe_tools` (144) all logged `result_chunks: 0`, the
  describe_tools rows while carrying a median of 1,760 result tokens. Same cause as the
  `find_references` batch miss fixed in 0.11: `extractResultChunks` did not know the shape, and an
  unknown shape returns 0 — which reads as *found nothing* instead of *nobody counted*.
- **Entries carry `codesift_ver`, and hook-written rows carry the right host.** The local log had no
  version at all (3,196 entries over 7 days), so the standing rule for reading this telemetry — slice
  by version *and* day, or you chase closed bugs — could be applied to the collector's rows but not to
  the corpus an owner reads while debugging their own machine. Separately, `logWikiEvent` built `host`
  from `CODESIFT_HOST_TAG ?? hostname()`, its own copy of the rule and the one writer that never read
  `<dataDir>/host-id`; a hook inherits no launchd environment, so it always fell through to
  `os.hostname()`, which on macOS follows DHCP. `popeInsightsPushCandidates` had the same volatile
  name in what it reports to the insights server.
- **The daemon's start is traced.** A `launchctl load` left the process alive with no listening socket
  for 9+ minutes under load, and the log said nothing between launch and the first served request;
  locating it took `sample <pid>`. `startDaemon` now prints one stderr line per stage — `config`,
  `lock acquired`, `server module imported`, `listening on <port>` — elapsed from process start, since
  almost all of that delay happened before `startDaemon` ran. A hang is the line that never arrives.
  Off with `CODESIFT_DAEMON_BOOT_TRACE=0`.
- **The macOS LaunchAgent runs at ordinary priority** (`ProcessType: Standard`), not `Background`,
  which throttled the daemon for minutes on a loaded box.

## [0.18.0] — 2026-09-23

Acts on the 2026-09-22 competitive review. Nothing here is a feature a competitor merely has — each
change answers something measured on this server. The review before release (three auditors, four
cross-provider adversarial passes across eleven providers) found twelve defects in the first version
of this work; all were fixed before merge.

Covers everything since v0.17.0; 0.16.0 and 0.17.0 were tagged without a changelog section.

### Added

- **`explore` tool** — one call for "where is X and how does it connect": the best-matching symbols
  with full source, their direct callers and callees, and the remaining matches as locations. Hidden
  by default (growing the default list cut adoption before, 3e1ec6c).
- **`CODESIFT_TOOL_SURFACE=single`** — exposes only `explore`, `search_text` and `index_file`, with
  instructions that name only those. The arm for the planned three-arm benchmark
  (`docs/specs/2026-09-23-three-arm-benchmark-plan.md`).
- **`full_source=true`** on `get_symbol`, `get_symbols`, `find_and_show`, `get_context_bundle` and
  `explore`.
- **`CODESIFT_MAX_RESPONSE_TOKENS`** — the response ceiling, previously fixed at 30,000 tokens.

### Changed

- **The server instructions field is 1.3K characters, down from 6.5K.** Claude Code 2.1.280 cuts
  MCP server instructions at 2,048 characters, so every session received the catalog preamble and
  lost the ALWAYS/NEVER rules, the stale-index rule and the hint legend. The full manual is served
  by `initial_instructions`; `CODESIFT_FULL_INSTRUCTIONS=1` restores the long field.
- **stdio speaks MCP 2026-07-28**, through the SDK's `serveStdio`. Probed with a modern Codex
  opening: `server/discover` answered `Method not found` (so no instructions reached the client),
  and Codex saw **60 tools instead of 181**, because front-loading ran in the `initialized`
  notification the new revision removed. The client is now identified from the per-request `_meta`
  envelope. 2025-era clients are unchanged.
- **Source already shown in the conversation is not sent again** (stdio only; the shared daemon
  serves many conversations from one process and never does this). An unchanged repeat comes back
  as a one-line pointer. A body counts as shown only after the reply is built and only if the
  response cap will not cut it; the ledger resets on context compaction and on SessionStart (which
  covers `/clear`) and after 30 minutes. `CODESIFT_DEDUP_SOURCE=0` turns it off.
- **The response cap cuts at a record boundary and always saves the rest.** Responses between the
  cap and the old 200K persist threshold used to be cut mid-line with the tail discarded. Every
  truncation now writes the full output to a file and says which line to resume from.

### Fixed

- A failed stdio transport start logged "started" and served nothing; it now exits 1.
- `setup` corrupted `~/.claude/settings.json` on every MCP server start (21faf2a).
- Local `usage.jsonl` could not be sliced by version, and hook rows named the wrong host (3608aba).
- Seven Dependabot alerts: js-yaml, sharp, hono, vitest (b55fb26).

## [0.15.5] — 2026-08-25

Seventeen commits, driven by 84,878 real tool calls from 55 days of
`usage.jsonl` rather than by reading code. Measured end to end by building
v0.15.4 in a second worktree and running both binaries against the same
repository with identical arguments: **145,934 -> 84,084 bytes on a mixed
realistic workload (-42%)**, 40,537 -> 23,357 tokens.

One shape accounts for nearly every finding: **the tool answered a different
question than the one asked.** 86% of `list_repos` was conversation indexes,
which cannot be searched as code. 52% of a file outline was local variables
inside function bodies. 14% of references were mentions in prose — and because
results are capped, those mentions pushed real callers out of the answer, which
made it a correctness bug and not only a cost one. `nest_audit` restated the
same global guard 90 times across 31 routes.

Everything hides rather than drops: each response carries the count of what was
omitted and the name of the switch that brings it back
(`include_conversations`, `include_locals`, `include_comments`, `max_files`,
`max_tests`, `force`, `CODESIFT_COMPACT_TEXT_RESULTS=0`). A silent filter would
trade a token problem for a worse one — an agent concluding a symbol does not
exist.

### Changed

- **`search_text` renders compactly by default** — the biggest single line in
  the corpus (15.6M raw tokens, 22.9%). The JSON envelope repeated seven keys per
  hit to carry three values: 9,167 -> 5,346 B per query. `context_lines`, which
  25.1% of real calls pass, is preserved as numbered lines. Opt out with
  `CODESIFT_COMPACT_TEXT_RESULTS=0`.
- **`list_repos` excludes conversation indexes** — 418 of 590 registry entries
  carrying 86% of the bytes. 11,150 -> 1,643 tokens (-85%).
- **`get_file_outline` omits locals declared inside functions**, and stops
  printing a one-line symbol's line number twice. 1,672 -> 1,275 B (-24%).
  Methods are nested too and are kept: only variable/constant are dropped.
- **`describe_tools` returns a pointer for a schema already sent this session** —
  25% of 8,908 requested names were repeats, ~420K tokens re-delivering text the
  agent had. 1,615 -> 438 tokens on a repeat. stdio only: `SESSION_ID` is
  per-process, so under the shared daemon the claim would be false.
- **`nest_audit` states the global guard chain once** instead of per route.
  50,248 -> 39,981 B (-20%).
- **`find_references` drops comment-only mentions before the cap**, so the 50
  slots spend themselves on code.
- **Hints no longer name tools this process never registered** — unfollowable
  advice costs a turn to discover it is unusable.
- **The read hook's line threshold is 200 -> 600.** The two gates on the same
  decision disagreed 10x: lines caught 203 of 642 files (32%), bytes caught 21
  (3%). At the measured 34 bytes/line, 20 KB is ~570 lines.

### Fixed

- **`scan_secrets` stops when the caller stops waiting.** It walked every file
  with no ceiling and never checked the abort signal — 27.9s and 10,533 findings
  here, p90 23.4s in telemetry. The tool timeout above it does not stop the loop;
  it answers `timed_out` and lets it run, which is how this tool reached 5.1
  hours against a 90-second budget. Coverage is now forced to `partial` after an
  early stop: a false all-clear is the one answer a secret scanner must never
  give.
- **`test_impact_analysis` is bounded** — 3,150-token median against a 272,637
  maximum, the largest response in the corpus. Also a correctness fix:
  `suggested_command` inlines every path, so at a few thousand tests it exceeds
  ARG_MAX and cannot run.
- **`changed_symbols` caps the file list**, which had no bound at all (308-token
  median, 71,854 maximum). By file, not by symbol — one file's symbols belong
  together.
- **`review_diff` bounds its preparation phase.** The checks were individually
  bounded and everything before them was not.
- **Compact rendering was silently dropping `context_lines`** — caught before it
  became the default, which would have quietly shortened a quarter of all
  searches.

### Telemetry

`args_summary` was not recording the argument that decides the response size —
three separate instances: `symbol_names` for `find_references`, `checks` for the
seven compound audit tools, and previously `names` for `describe_tools`. An
optimisation cannot be aimed at a cost the log does not show.

### Not changed, and why

`search_symbols` (3.04M tokens) is left alone: 85% of that comes from calls
passing `include_source: true`, which explicitly ask for the code. `get_file_tree`
already emits 48 bytes per file against 40-character paths. `impact_analysis`,
`audit_scan`, `analyze_complexity` and `analyze_renders` are already capped.

Worth recording separately: three independent hint mechanisms turned out to be
inert. `detail_level` was passed in **0 of 3,563** `search_symbols` calls despite
the H6 hint; the `find_and_show` pattern was ignored in 104 of 104 benchmark
sessions. Every saving here is therefore in a default or a format, not in advice.

## [0.15.4] — 2026-08-20

Eighteen commits, almost all of them defects that produced a plausible-looking
wrong answer rather than an error. That is the theme: every fix below closes a
path where something failed and the failure was delivered as ordinary output.

### Fixed

- **Hooks were inert on nearly every repo since the SQLite migration.** Each hook
  opens with `if (!isCurrentRepoIndexed() || …) process.exit(0)`, and that check
  looked for the registry entry's `index_path` on disk. `index_path` is an
  IDENTIFIER, not a file: it always carries the canonical `.index.json` name and
  the SQLite path is derived from it, so a repo born on that backend never has
  the `.json`. Measured here: of **581 registry entries the `.json` existed for
  6**; the other 575 had their `.db` and nothing else. `precheck-read`,
  `precheck-bash` and the session check therefore exited 0 in silence almost
  everywhere. The MCP tools themselves were unaffected — what was lost was the
  automatic redirection toward them. Surfaced by an independent benchmark that
  measured effect rather than reading code, which is why two days of code review
  had not found it.

- **A worktree could be handed the name of an unrelated repo.**
  `resolveRepoFromCwd` fell back to `local/${basename(cwd)}` without checking
  that a repo of that name describes that directory. Codex names each of its
  worktrees after the repo, so `~/.codex/worktrees/284e/tgm-survey-platform`
  resolved to `local/tgm-survey-platform` — a real, different checkout. Eight
  sessions had `scan_secrets`, `find_clones` and `nest_audit` answering from the
  MAIN tree without a word, while every `index_file` in those sessions failed
  (43/43, median 1 ms) because that resolver matches by root prefix and correctly
  found nothing. The failures were the honest half.

- **An unreadable registry no longer reads as an empty machine.** `loadRegistry`
  caught everything and returned an empty registry, so EACCES or EMFILE made
  every repo look unindexed and sent agents off to re-index the world. Now split
  three ways — ENOENT is a first run, a bad shape says so, anything else throws.

- **`scan_secrets` says when it hid findings.** It capped at 200 and reported
  only `findings.length`, so "we found 200" read as "there are 200". This repo
  returns **200 of 29,371** at low confidence.

- **Deleted files are pruned instead of throwing raw ENOENT**, and the deletion
  branch now exists on the path agents actually use — it previously lived only in
  the watcher, so removed files kept their symbols in the index.

- **Files that fail to parse are reported** rather than silently dropped from the
  index, on both the walk and the seeded-worktree paths.

- **A git range about a tree the caller did not name is refused.** An absolute
  `repo` binds to any registered ANCESTOR, so an unregistered worktree became its
  parent: `diff_outline("<worktree>", "HEAD~1", "HEAD")` returned the PARENT's
  diff and looked plausible. All four git tools now check first.

- **Sixteen route-discovery defects**, each verified against the code before
  being touched: the root App Router route `app/route.ts` was unreachable by
  construction; `HEAD`/`OPTIONS` were not recognised; `@Get() public getUsers()`
  produced a handler named `public`; a hardcoded `/` broke path stripping on
  Windows; Yii2 scanned only the first `config/web.php`; Laravel could not resolve
  namespaced string controllers; Spring took the first `@RequestMapping` in the
  file as the class prefix; `called_from` named a sibling's descendant rather than
  the caller; two distinct nodes could collapse into one Mermaid participant.

- **Python import edges survive a parser failure.** `collectPythonEdges` returned
  `void`, so a failure deleted every import edge in the file with no way to tell
  the caller. TypeScript has had a regex fallback since it was written; Python now
  has one, resolved through the same resolver.

- **`index_file` telemetry names the file, not the session's directory.**

### Added

- **Idle cache release.** Eviction was budget-based and ran on ACCESS, so a
  server that loaded an index and went quiet held it for as long as its client
  stayed connected. Measured here: 27 processes holding 8.4 GB, ages ~1h50m,
  individual resident sets to 2.6 GB. Caches are now dropped after
  `CODESIFT_IDLE_RELEASE_MS` (default 10 min) and reload on the next call.

- **`error_class` on usage entries and in the anonymous payload** — a closed
  enumeration of eleven causes, never the message. The first-run notice names the
  new dimension and states the message is excluded.

- **Parse trees are freed on cache eviction.** `web-tree-sitter` trees live in
  the WASM heap and `cache.delete(key)` does not release them. **No causal claim
  is made** about the `memory access out of bounds` failures seen in the daemon
  log: two reproductions on the pre-fix build — 15,058 files, then 41,580
  file-indexings in one process — produced zero errors. Those failures coincided
  with the machine at 17.6 of 18.4 GB of swap. This is a leak fixed on its own
  merits, not a diagnosis confirmed.


## [0.15.3] — 2026-08-16

### Added

- **Failures now record WHY, not just that they happened.** `error: true` said a call failed and
  nothing else, so diagnosing one meant reconstructing the cause from `repo`, `args_summary` and
  `elapsed_ms` — none of which name it, and two of which mislead (`repo` on an `index_file` error is
  the session's working directory, not the file that failed; `args_summary` omits `path`). That cost
  a full investigation three separate times. Entries and telemetry rows now carry a coarse failure
  **class**: `repo_not_indexed`, `path_outside_repos`, `file_missing`, `parse_failed`,
  `symbol_not_found`, `ambiguous_symbol_id`, `git_failed`, `plan_not_found`, `timeout`,
  `invalid_args`, `other`.

  The classes are ordered most-specific first, because several messages say "not found" for faults
  needing different fixes — index this repo, index a different root, or stop asking for a symbol
  that is not there. Collapsing them is how the log became undiagnosable in the first place.

  **The error message itself is never stored**, locally or remotely: it carries absolute paths, repo
  names and symbol names. What ships is a closed enumeration, filtered twice — the aggregate
  collapses anything unrecognised to `other` (usage.jsonl is a plain file another version can append
  to), and the payload builder then drops any class it does not know and any count that is not a
  positive integer. The key is omitted when nothing failed, because an absent key means "nothing
  failed" while `{}` would mean "things failed and we could not say what". The first-run notice names
  the new dimension and states the message is excluded — a user who read "error/empty rates" did not
  agree to a per-failure breakdown, so the notice is part of the change, not an afterthought.

## [0.15.2] — 2026-08-12

### Fixed

- **Local embeddings no longer disappear during a successful install.** On linux/x64
  `onnxruntime-node`'s install step looks for `nvcc`, **assumes CUDA 12** when it finds none, and
  downloads a multi-hundred-MB GPU build from GitHub releases. When that download fails, npm drops
  it together with the optional `@huggingface/transformers` — and **exits 0**. The user is left with
  a clean install, no GPU, no local embeddings, and nothing pointing at the cause until a semantic
  query fails much later. Measured on a Linux x64 host: 238 installed packages → 207, `Error: socket
  hang up`; one run lost the package with no prompting at all.

  The postinstall now detects this and repairs it: it reinstalls the package with
  `--onnxruntime-node-install-cuda=skip`, so the GPU download is not attempted again, and reports
  the result. npm gives a package no way to configure a transitive dependency's install script up
  front — each script is spawned from npm's own environment, and ours runs after — so repairing
  afterwards is the only lever that exists from inside the package. It runs only in the failure
  case, and every path exits 0: a diagnostic that can fail `npm install` is worse than the problem
  it reports. Success is judged by importing the package in a fresh process, never by npm's exit
  code, because npm exits 0 exactly when it drops a failed optional package. Where the repair
  cannot run, the message names the cause, the one-line fix, and the blast radius — semantic search
  alone; search, symbols and analysis are unaffected. Unaffected platforms stay silent: macOS,
  Windows and linux/arm64 never attempt the download.

- **An optional dependency stopped being a mandatory build dependency.** `tsc` resolved the
  `@huggingface/transformers` specifier in `reranker.ts` and `semantic.ts`, so the package being
  absent failed the *build* — even though both call sites already treat it as optional at runtime
  (each import sits in a `try`, is cast to `any`, and falls back). It contributed no type
  information; the only thing a statically-resolvable specifier bought was TS2307. Consequence: no
  dependency or security bump could be validated in CI at all, because any lockfile edit forces a
  fresh install that can land without the package.

- **`find_references` stopped reporting its busiest path as empty.** `extractResultChunks` matched
  `references` only as an array, but the batch path returns `Record<name, Reference[]>`, so it fell
  through to `0`. That did not read as an unrecognised shape — it read as "the tool found nothing",
  and `empty_result_rate` derives from this number and ships in the telemetry payload. 922 of 1,216
  successful calls logged zero while carrying a **median of 2,076 result tokens**, against 232 for
  the calls counted as non-empty: the bucket labelled *found nothing* was ten times the size of the
  other. Rows written before this release keep the artifact.

- **Reranker and local-embedding messages no longer advise repeating the step that just failed.**
  Both said "Install @huggingface/transformers" on every platform; on linux/x64 a plain install
  re-runs the same postinstall and drops the package again.

### Security

- **js-yaml 4.3.0 → 4.3.1** (CVE-2026-59870, high): quadratic CPU consumption in `!!omap`
  resolution. Transitive and runtime-scoped, so it shipped to users. Satisfies the existing range —
  lockfile only.

### Documentation

- **How to read the error telemetry.** Rows are keyed by day and installs report months of history,
  so summing without slicing keeps a *closed* defect reading as live forever: an all-time sum said
  `find_and_show` was failing at 14.1% (one narrower cut read 69.7%) when it had been at 0/100 since
  the case-insensitive repo-key fix in July. Slice by `codesift_ver` **and** `day`; a defect is live
  only on the current version within the last ~14 days.

## [0.15.1] — 2026-08-10

### Fixed

- **Usage entries now carry a machine identity that cannot drift.** `host` is a NAME, and names
  drift: one Mac produced five identities in `usage.jsonl` — a pinned tag, its `.local` name, `Mac`,
  and two bare IPs — splitting its own statistics five ways. A persisted host-id was supposed to end
  that and did not: **1,175 entries carried the wrong name after that file existed, across 239
  separate sessions**, and every hypothesis for which process wrote them was checked and disproved.

  Entries now also carry `machine`: twelve hex characters derived from the hardware identity (macOS
  `IOPlatformUUID`, Linux `/etc/machine-id`), hashed — this rides an anonymous channel, so the raw
  UUID must never leave — and persisted under the data dir. It answers "which computer wrote this
  line?" without depending on an env var arriving, a file being written first, or anyone choosing
  correctly.

  It stays **local**: the field is on the usage entry, not on the aggregates the anonymous payload is
  built from, so nothing about it changes what leaves the machine. Verified against the payload
  builder, not assumed.

  This also closes the one failure mode that was explainable: `HOST` is computed once at module load,
  so a long-lived process started before the pin existed wrote the stale name for as long as it ran
  (measured: 4 sessions over four days). `MACHINE` is computed the same way but cannot go stale.

## [0.15.0] — 2026-08-10

Eleven modules split behind stable facades, plus the fixes that surfaced while doing it. No new MCP
tools and no API change — every facade keeps its import path and its exported surface, verified per
branch by comparing the export set before and after.

### Added

- **A linked worktree's index is now COPIED from its parent instead of parsed.** A worktree differs
  from the checkout it came from by a handful of files — measured on a 14,405-file tree: **eleven**,
  0.08% — so parsing it to discover that was the entire cost of indexing, paid to learn almost
  nothing. `index_folder` on an unindexed worktree takes a consistent `VACUUM INTO` snapshot of the
  parent's database, rewrites every symbol id prefix, repoints its metadata, and then catches up
  only what actually differs: committed divergence, uncommitted work, untracked files and deletions.
  Measured end to end on a real worktree: **4.3 seconds against over ten minutes**, after which zero
  of its 237,900 symbol ids still named the parent. Every refusal (parent not indexed, unreachable
  commit, too many differences) falls back to the full walk with a stated reason — slow and correct
  beats fast and wrong.

### Fixed

- **Passing a `.db`, `-wal` or `-shm` path where an index path was expected is now rejected**
  instead of silently creating an empty `<hash>.index.db.db` and then reading the real database as
  one UTF-8 string, which fails at V8's ~512 MiB ceiling and reports the database as unreadable.
- **Import graph:** a file whose TypeScript parse returns no tree now falls back to regex imports
  rather than silently dropping every edge from it. Workspace aliases expand fully, and packages
  without a root export are rejected rather than half-resolved.
- **TypeScript constant resolution** bounds recursive namespace/expression traversal, supports
  literal bracket keys, reports unsupported destructured defaults explicitly, and releases temporary
  parse trees without evicting an active one.
- **Python constant resolution** no longer claims a lossy literal was resolved.
- **Cross-repo contract matching** no longer collapses consumers from different repositories when
  generated clients happen to share a relative path and line number.
- **Route tracing** correctly handles repeated Express routes, nested Ktor prefixes, separated
  NestJS decorators, Yii2 rule verbs, escaped Mermaid labels and Django class-based views.
- **PHP extraction** keeps semicolon-namespace parents and emits every field in a multi-property
  declaration.
- **NestJS** scope audits stay on application providers and report ambiguous edges instead of
  guessing.
- **`prune`** reports `indeterminate_databases` — the ones it could not classify and therefore kept.
  Protecting them silently is the difference between "nothing unexpected was deleted" and "files are
  accumulating that nobody can account for"; only the second is actionable, and only if it is said.
- **The rules stopped telling agents not to index the worktree they are working in.** Two loud rules
  ("NEVER `index_folder` if already indexed") applied by their own wording, because `index_status`
  does report an indexed, healthy repo — the PARENT checkout. Agents read that, fell back to `rg`,
  and called a re-index disallowed. Both rules now carry the worktree exception, in all four rule
  variants and in `src/instructions.ts`, which is sent over MCP to every session regardless of which
  rules file is installed locally.

### Changed

- Eleven modules now sit behind stable facades: taint analysis, Python and TypeScript constant
  resolution, cross-repo contracts, route tools, CLI commands, NestJS extensions, the import graph,
  the PHP extractor, index storage and symbol tools. Import paths and exported names are unchanged.
- Chunk publication is coherent under failure: chunks and their embeddings are published together
  through a manifest, so a failed second write cannot leave a half-updated generation resident.
- Embedding cache invalidation is generation-aware everywhere, so a load already in flight cannot
  republish a map that was just dropped.

## [0.14.1] — 2026-08-10

Fourteen fixes, no new tools and no API change. The theme, visible only once they are read together:
in four separate places a **comment already described the failure the code was still causing**. A
flat 30s timeout whose comment said "bigger/longer batches abort mid-flight… then silently write
nothing". A `lines.join()` whose sibling forty lines below carried the fix and the reason. A
docstring promising "no parsing is repeated" over code that re-parsed the whole tree. Documentation
that is right about a bug is not a fix.

### Fixed

- **Repositories over ~100k symbols could never be embedded — not once.** `batchEmbed` copied its
  work queue with `toEmbed.push(...stillToEmbed)`, spreading one argument per symbol onto the call
  stack; V8 overflows that between 100k and 125k arguments (measured). Every such repo threw
  `Maximum call stack size exceeded` **before issuing a single model call**. Twelve repos on the
  development machine were over the line, including the four largest — which is why the biggest
  checkouts had no vectors: they could not be built, ever. The copy existed only so the batching loop
  could keep a variable name.

- **A failed embedding run reported success.** `embedSymbols`/`embedChunks` log their failure and
  return normally — correct for indexing, where missing vectors are non-fatal — but `embed-child`
  then printed its success marker unconditionally, so a run that wrote nothing was indistinguishable
  from one that finished. Both now return a result and the child exits non-zero naming which half
  failed. This fix is what surfaced the two below on the night it shipped.

- **One stalled request discarded an entire repository's work.** `batchEmbed` had no retry: a request
  that stalled without answering threw all the way out and every batch that had already succeeded
  went with it (measured: 1226s of completed work lost on one repo, 1871s on another). A stalled
  batch is now retried with the batch halved — up to 4 splits, floor 8 items. An HTTP 4xx is
  deliberately **not** retried: the model answered, and asking again in halves only fails more slowly
  while hiding a genuine "this batch is malformed". With this in place the same repo completed
  379,808 vectors in 65 minutes, surviving two stalls.

- **The per-request embed deadline ignored how much work the request carried.** It was a flat 30s.
  Cost tracks total input SIZE, not item count, which is why chunk batches failed where symbol
  batches did not despite being SMALLER (96 vs 128) — a chunk is a code block, a symbol is a
  signature. Measured: 96 chunks / 98,605 chars took 17.5s against that 30s ceiling. Now a 30s floor
  plus 700 ms per 1000 characters, capped at 15 minutes; a single query still gets the floor, so
  remote providers with small batches are unaffected. `CODESIFT_EMBEDDING_TIMEOUT_MS` still overrides.

- **`saveChunks` built the whole ndjson as one string.** Past V8's ~512 MiB max string length that
  throws `RangeError: Invalid string length` and the save fails wholesale. It holds the chunk TEXT,
  so it is the larger of the two writers in that file — and the sibling below it had already been
  fixed for exactly this. Latent rather than active (the largest such file measured 154 MB, 30% of
  the ceiling), but it would land at the END of a multi-hour run with every vector already computed.
  It also had no test; it now has seven.

- **A flipped byte was served as a valid embedding.** The shared cache had no integrity check, so a
  corrupted vector produced a plausible similarity score rather than a cache miss. Records now carry
  a CRC-32 and a bad one is skipped without stopping the read.

- **The shared embedding cache held 4.56% of the corpus and had stopped growing**, and 3.99 GB of
  vectors were unreadable while the rest was re-parsed on every query. Chunk embeddings now share the
  same bounded cache as symbols and the chunk path passes model identity, so a worktree of an already
  embedded checkout costs lookups instead of model calls. Measured on a near-identical worktree:
  **578s against 6,600s, an 11.4× reduction at a 96% hit rate**; three successive worktrees of one
  repo took 20 seconds each.

- **The shared cache is bounded again.** Fixing the writer removed an accident: appends used to die
  at V8's string ceiling, so the file was frozen at 4.56% of the corpus and the read side never
  needed a budget. Once it grew for real, `loadSharedCache` materialised every record synchronously
  — measured +1.16 GB RSS and a **5,384 ms event-loop freeze** in a long-lived server. Now
  RAM-scaled by default, tunable via `CODESIFT_MAX_SHARED_CACHE_MB` (`0` disables), and read
  asynchronously. It stops at the budget rather than evicting: this cache's only failure mode is a
  miss, so a partial one is still completely correct.

- **Chunk vectors are invalidated with everything else.** They share the embedding cache under a
  derived key, and every invalidation path deleted only the plain repo name — so after a re-index
  in a long-lived process, chunk-level semantic search answered from **pre-reindex vectors for the
  rest of that process's life**. Symbol search stayed correct, which is what hid it.

- **`prune` no longer deletes the entry it just rescued.** The dead-entry list is computed before
  the rescue runs, so a rescued database carrying the same name as a dead entry — exactly the state
  the rescue exists for — had its new registration removed at the end of the same run. The rescue
  also guarded by index hash while registering by name, which could repoint a healthy repo at a
  different working tree. Superseded shared-cache files are reclaimable too (1.05 GB of the previous
  format was stranded with nothing able to remove it).

- **A revealed tool was hidden again on the very next request** in the HTTP daemon, because the
  reveal state did not survive the per-request server rebuild.

### Changed

- **The telemetry documentation now matches the payload.** The README's "exactly what is sent"
  allowlist was a closed list that omitted the per-skill rollup — and this is the release where
  those rollups actually begin transmitting on machines that also have zuvo. The first-run notice
  was already accurate (a test holds it to the payload); the README had fallen behind, and now
  describes the rollup, the medians-not-sums property, and the four identifying fields that are
  never read. The `N/A` gate counters also now reach the payload instead of being computed and
  discarded, so "this skill has no such gate" is distinguishable at the receiving end rather than
  looking like a skipped one.

- **`prune` trusted a registry that had lost track of an index.** It now asks each index database who
  it is: a repository still present on disk can no longer be deleted because a JSON file forgot it.

- **Telemetry: `N/A` is neither a verdict nor a skip.** zuvo's `append-retro` had no `N/A` in its
  blind-audit enum, so a skill with no blind-audit step could not answer truthfully — 108 of 164
  recorded verdicts (66%) came from skills that have no such step. zuvo v1.6.60 added `N/A`, but
  `gateRan()` treated any unrecognised token as "ran", so the upstream fix alone would have counted
  honest `N/A`s as real verdicts and made `blind_audit_ran` worse than the bug it repaired. `N/A`
  now has its own set and its own counters (`blind_audit_na`, `adversarial_na`): "this skill has no
  blind audit" and "this skill has one and skipped it" are different product facts.
  **This matters for already-published data** — 0.14.0 ships the retro rollup, so any install
  pairing it with zuvo ≥ 1.6.60 is currently over-counting `blind_audit_ran`.
- Registry/prune: an entry pointing at a `.db` was invisible to the live-set, leaving the largest
  index on the machine one `prune` from deletion.
- Ops: the availability check covered one client while four were down; the fallback pointed at a
  working tree.

### Internal

- **The test suite could not finish on the Linux test farm** — one fixture used
  `/proc/nonexistent-…` as its "unwritable directory". macOS has no `/proc`, so it passed locally; on
  Linux `mkdirSync(recursive: true)` under procfs does not fail, it **spins**, burning a core
  indefinitely. 389 of 390 files completed and the run never ended. The suite now finishes in ~37s.
  A portable fixture (a regular file with a path hung off it) fails `ENOTDIR` instantly everywhere.
- A restart test failed 2 in 10 runs on the farm; the cause was the client's pooled keep-alive socket
  dying when the server was replaced, not the session it was written to guard. It now tolerates one
  transport-level failure and still propagates an MCP-level rejection.
- `docs/adr/ADR-005` records the embedding storage format decision, including a "What is not
  measured" section naming fourteen gaps rather than rounding them into a recommendation.

## [0.14.0] — 2026-08-06

> Entry written retroactively on 2026-08-07: 0.14.0 was published with **no changelog entry at
> all**, which is how the two items below — one of them a change to what leaves a user's machine —
> shipped without appearing here.

### Added
- **Anonymous retro rollups** from the install base (`ad605bd`). Per-skill aggregates ride the
  existing anonymous `/ingest/codesift` endpoint: which skill ran, friction category, whether the
  audit/adversarial gates produced a verdict, median effort. Identifying fields (project, branch,
  commit sha, free-text) are **not read at all** — omitted from the field map rather than scrubbed,
  so the property survives a format change.

### Fixed
- **First-run notice now covers the rollup** (`6057722`). The consent text was a closed enumeration
  — "tool names, latencies, error/empty rates, bucketed env" — and the rollup is a different
  category of data. Every negative claim stayed true, but a user who read that list had not agreed
  to skill-level or quality-gate telemetry. Nothing tested that string, so it could silently fall
  behind the payload; two assertions now pair the notice to what the aggregator can emit.

## [0.13.1] — 2026-08-03

### Fixed

- A config or service file that could not be restricted to its owner is no
  longer reported as written successfully. These files can embed
  `CODESIFT_HTTP_TOKEN`, which grants read access to every repository the
  daemon has indexed, and `mode` on `writeFile` only applies when the file is
  CREATED — so a config from an older version kept its 0644 and the chmod that
  was supposed to fix it had its failure swallowed by `.catch(() => {})`.
  Observed on a shared CI host: the installed systemd unit sat at `-rw-r--r--`,
  readable by the CI user, and the install said OK. Writes now go through
  `owner-only-file.ts`, which tightens an existing file *before* the new token
  is written, tolerates only the errnos meaning "this filesystem has no
  permission bits", and otherwise raises with the path and the actual mode.
- The daemon token is protected at rest and compared in constant time
  (`b35a94f`); `index_status` and its callers no longer swallow the
  storage-fault contract (`2b7f957`, `f7aa5a7`).

### Changed

- One definition of "loopback" instead of three (`8a24e87`).

## [0.13.0] — 2026-08-03

### Added

- `codesift serve` can bind a shared daemon for other machines, configured by
  command rather than by hand-edited config.
- SQLite index backend (ADR-003): a per-repo `<hash>.index.db` with normalized
  `files` / `symbols` tables via the built-in `node:sqlite` in WAL mode. No
  native dependency, so `npx codesift-mcp` cannot fail on a build step.
  Existing JSON indexes migrate on first touch and the `.json` is never
  deleted, so `CODESIFT_INDEX_BACKEND=json` always has a rollback target.
  Node < 22.5 keeps the JSON backend, so the engines floor stays >=20.
- `CODESIFT_INDEX_BACKEND` (`sqlite` | `json`, auto-detect when unset) and
  `CODESIFT_MAX_CACHED_INDEXES` (default 3).
- `index_status` reports `unreadable: {code, message}` when the store exists
  but cannot be read.

### Changed

- Re-indexing one edited file no longer rewrites the whole repo index.
  Measured on 4k files / 32k symbols: `saveIncremental` 10.8x faster, per-file
  mtime read ~2500x faster, warm index load ~17800x faster. Cold load (once per
  process) and full re-save (once per reindex) are 2-3x SLOWER — rebuilding
  objects from rows costs more than one large `JSON.parse`. Deliberate: the
  frequent paths win, the rare ones pay.
- `getCodeIndex` now throws on an unreadable index instead of returning null.
  Null is the channel tools convert into "no results", so a storage fault had
  to leave it. `index_status` is the one exception and reports instead.
- `zuvo/contracts` is no longer tracked in git: a worktree checkout rewrote
  every contract's mtime, which is the signal the refactor gate uses to age
  abandoned runs out, so a 20-day-old contract looked 35 minutes old and blocked
  every commit in the new worktree.

### Security

- `setup --http` refuses to write a bearer token onto a plaintext URL pointing at a
  non-loopback daemon. Requiring a token does not make a routable plaintext endpoint
  safe: the token is static and replayable, and whoever captures it can call every tool
  — which exposes every indexed repository on that daemon. Use `--scheme https`, or
  `--insecure-transport` to state that the link is already encrypted below HTTP
  (tailnet/VPN/SSH tunnel). Loopback is unaffected.
- The loopback exemption above accepts literal addresses only. A prefix test would have
  read `127.attacker.example` as loopback — and `127.0.0.1@attacker.example` parses as
  URL userinfo, so the request and the token go to `attacker.example` while the string
  looks local. Hosts containing `@`, `/`, `?`, `#` or whitespace are rejected outright.

### Fixed

- IPv6 daemon hosts produced an unparseable URL (`http://::1:7077/mcp`), so an IPv6
  or tailnet-IPv6 daemon could not be configured at all. The endpoint is now built with
  `URL` and IPv6 literals are bracketed.
- A locked, corrupt, or permission-denied index no longer reads as "this repo
  has no index". Tools rendered that as an authoritative empty answer, and the
  remedy it implied (rebuild) is wrong against a database that is merely busy.
- The tool-response cache keyed on a file that a migrated repo freezes, so it
  would have served cached answers over a changing index. It now also stats the
  `.db` and its `-wal` — a WAL commit need not touch the main db file until
  checkpoint.
- Bounded the materialised-index cache (LRU) — it was the only cache in the
  codebase without a ceiling, beside an explicitly RAM-budgeted embedding cache.
- Index reads hand out a copy: the "callers only read" invariant was already
  false, and a mutation of a shared cached index is invisible to
  `PRAGMA data_version`.
- JSON->SQLite migration is decided and written inside one `BEGIN IMMEDIATE`
  transaction, so two hook processes racing on first touch cannot overwrite each
  other's rows.


## Unreleased

### Changed

- Split the core tool catalog into indexing, search, symbol, and metadata
  registration modules behind the existing `CORE_TOOL_ENTRIES` facade.
- Split Kotlin analysis tools into capability modules for extensions, sealed
  hierarchies, suspend chains, multiplatform declarations, and Flow chains,
  behind the existing `kotlin-tools.ts` compatibility facade.
- Split `plan_turn` parsing, ranking, framework context, stale-index checks,
  and formatting into focused modules behind the existing compatibility facade.
- Split `analyze_project` profile generation out of `src/tools/project-tools.ts`
  into focused project-profile modules, keeping `project-tools.ts` as the thin
  orchestration layer and removing its static `index-tools` import cycle.
- Split the built-in pattern registry out of `src/tools/pattern-tools.ts`,
  keeping `pattern-tools.ts` as the search engine/facade with compatible
  `BUILTIN_PATTERNS`, `searchPatterns`, and `listPatterns` exports.
- Split the PHP/Yii implementation file into per-tool modules while keeping
  `src/tools/php-tools.ts` as the compatibility facade for existing callers.
- Split Astro template parsing into preprocessing, resolution, state, scanning,
  and tag-processing modules behind the existing parser facade.

### Fixed

- Validate JSON-array tool arguments and reject missing or blank
  `find_references` selectors before dispatching core tool handlers.
- Hardened Kotlin analysis for regex metacharacters and braces in sealed
  hierarchies, concurrent file scanning, suspend overload and uppercase-callee
  traversal, nested cancellation checks, depth validation, and spaced
  `stateIn` calls.
- Hardened `plan_turn` query/result limits, punctuation and case-sensitive
  parsing, repository-scoped framework detection, query-bounded index lookup
  allocations, usage cache expiry, and monorepo tool deduplication.
- Bounded search result/context limits, removed identifier-search shortlist
  false negatives, made ripgrep execution cancellable with JSON-safe path
  parsing, and preserved ranked/timeout result shapes across output modes.
- Hardened project profile extraction around root entrypoints, Python
  `pyproject.toml` detection, Hono source precedence, importer counting, git
  remote sanitization, and atomic profile writes.
- Hardened Astro template parsing for quoted tag values, framework-specific
  extensions, comparison text, expression directives, directive boundaries, and
  void elements.

## [0.7.0] — 2026-05-08

### PHP/Yii2 deep intelligence — 10 new tools + extractor v2.0.0

> Note: v0.6.0 (React Tier 6+7+8) shipped earlier the same day from a
> separate branch; this PHP/Yii2 release bumps minor to 0.7.0 alongside.

Closes the PHP/Yii2 gap analysis (`docs/specs/2026-05-05-php-yii2-gap-analysis.md`).
Validated end-to-end on real production tgm-panel codebase (1979 files, 13104
symbols) — full 12-tool audit completes in 4.48 seconds. See
`docs/specs/2026-05-07-tgm-panel-smoke.md` for the headline numbers.

#### Added

**10 new MCP tools** auto-loaded under `composer.json` detection:

- `yii3_migration_audit` — decision-support tool inventorying Yii2-API usage
  across 21 categories (service-locator, ActiveRecord, Module, RBAC, …) with
  effort estimate + decision_signal (stay-on-yii2 / consider-yii3 /
  high-effort-yii3 / blocked).
- `php8_compat_check` — pre-merge gating tool for PHP 7→8 upgrade. 13 rules
  across breaking_8_0 / deprecated_8_1 / deprecated_8_2 buckets. Detects Yii2
  < 2.0.49 + PHP 8 incompatibility automatically.
- `find_php8_migration_candidates` — post-merge modernization helper. 6 rule
  classes: promotable-ctor, docblock-to-typed-property, nullable-flag-to-syntax,
  readonly-candidate, enum-from-class-consts, match-from-switch.
- `find_yii3_attribute_candidates` — Yii2→Yii3 array-config → attribute
  conversion. behaviors-to-attributes, rules-to-attributes (with validator
  → attribute name mapping), urlmanager-rule-to-route.
- `analyze_yii_modules` — module inventory with controllerNamespace,
  controllers, views, migrations, sub-modules, URL prefixes resolved from
  urlManager rules.
- `analyze_yii_migrations` — Yii2 PHP-DSL migration parser (createTable,
  alterColumn, addForeignKey, …). 4 audit rules: missing-safe-down,
  alter-without-online-ddl (the tgm-panel db-audit DB6-001 finding),
  fk-without-index, raw-sql-without-comment.
- `analyze_yii_rbac` — permission graph audit. Cross-references definitions
  (createPermission/createRole in seed migrations) against runtime checks
  (Yii::$app->user->can + AccessControl behaviors). Surfaces orphan_checks,
  unused_definitions, controllers_without_access_control, dynamic_creates.
- `analyze_yii_console_commands` — console controller inventory with typed
  argument list, variadic flag, and 4 risk flags (exits-without-return-status,
  has-unbounded-all, has-no-error-handling, uses-output-via-echo).
- `analyze_phpstan_baseline` — universal PHPStan baseline triage. Parses
  `phpstan-baseline.neon`, ranks by_path, by_category, surfaces quick_wins
  (≤3 errors per file).

**12 new security patterns** added to `php_security_scan` (8 → 20 total):

- `yii-csrf-disabled`, `yii-debug-mode-prod`, `yii-cookie-no-validation`,
  `yii-mass-assignment-unsafe`, `yii-raw-sql-where`, `yii-no-row-level-locking`,
  `yii-config-hardcoded-secret`, `yii-unbounded-all`, `yii-rbac-cached-permission`,
  `php-md5-password`, `php-rand-token`, `php-loose-comparison-secret`.
- File-level scanning path added (`runFileLevelChecks`) for patterns that
  match at module level — entry-point files (`web/index.php` with
  `define('YII_DEBUG', true)`) and config arrays (`return [...]`) are now
  visible to the scanner.

**5 new performance patterns** in `yii_performance` gate of `php_project_audit`:

- `yii-translate-in-loop`, `yii-dbtarget-info-level`,
  `yii-find-with-large-then-filter`, `yii-cache-no-ttl`,
  `yii-no-batch-on-large`. Sourced from tgm-panel performance-audit findings.

#### Changed

**Extractor v2.0.0 (`src/parser/extractors/php.ts`)** — bumped from 1.0.0 to
2.0.0, forces full reindex of all PHP files. Adds:

- `extends`, `implements`, `meta.uses_traits` on classes/interfaces/traits.
- `meta.modifiers`: visibility, is_static, is_abstract, is_final, is_readonly.
- `meta.attributes`: PHP 8.0+ `#[Attribute]` list with raw arg strings.
- `meta.type` + `meta.type_source: "inline" | "phpdoc"` on properties — PHP
  7.4+ typed properties OR `@var T` from leading docblock as fallback.
- Promoted constructor params (PHP 8.0+) emitted as synthetic `field` symbols
  with `meta.from_constructor: true`.
- Backed enum types (PHP 8.1+) captured in `meta.backed_type`.
- Codeception base classes (Unit, Cest, Cept) classify as `test_suite` along
  with PHPUnit's TestCase.

**`analyzeActiveRecord`** — uses structural `extends` graph with cycle
protection + depth cap, falls back to source regex for stale indexes. Detects
transitive AR (e.g. `User extends BaseUser` with aliased import of dektrium AR).

**`findPhpNPlusOne`** — adds Pattern 4 (explicit `Model::findOne($id)` /
`Model::findAll(...)` inside foreach body, with whitelist for
Yii::createObject / ArrayHelper / self / static) and Pattern 5 (file-level
scan over `views/**/*.php` + `widgets/` + `layouts/`).

**`tracePhpEvent`** — class-const event-name resolution. `Event::on(User::class,
User::EVENT_AFTER_LOGIN, …)` now resolves to the const's literal value via
a pre-pass that walks all `constant` symbols under PHP classes.

**`resolvePhpService`** — module-scoped components, DI container singletons
+ definitions, closure factories, `Yii::$container->set()`. Bracket-balanced
forward-walking parser identifies the exact nesting (`module:<id>` /
`container.singletons` / `container.definitions` / `factory` / `components`).
Per-env `*-local.php` config files merged into the result.

**`find_php_views`** — render-kind tagging (full / partial / ajax / json /
file), `path_alias` field for `@app/...`-style references, `$this->layout`
assignments (controller-wide property + per-action override) captured as
`layouts[]`, widget references via `Widget::begin/widget` calls collected in
`widgets[]`, `AssetBundle::register($this)` call sites in `asset_bundles[]`.

#### Fixed

- Extractor's `extends` was missing on PHP class symbols, forcing every
  downstream tool to fall back to brittle source-text regex.
  Confirmed against tgm-panel: `User extends BaseUser` (aliased import of
  `dektrium\\user\\models\\User`) was previously not classified as AR.
- `analyzeActiveRecord`'s behaviors detection used unbounded
  `[A-Z]\w+Behavior` regex picking up references in comments. Now scopes
  to the `behaviors()` method body.

#### Tests

- 21 new test files (~280 new tests) covering every new tool.
- 502 PHP+pattern tests pass sequentially.
- All test fixtures shaped after real Yii2 idioms found in tgm-panel
  (Mobi 2 patterns: 11 modules, 379 migrations, dektrium/yii2-rbac, etc.).

#### Known recommendations (from cross-provider review — non-blocking)

- `phpstan-baseline-tools.ts:81` accepts a user-controlled `baseline_path`
  argument and passes it to `readFile()` without a path-traversal guard.
  Low impact for local-dev MCP, medium for hosted multi-tenant. Two-line
  fix: resolve path, ensure `result.startsWith(index.root + sep)`.
- `php8-compat-tools.ts:189` `VENDOR_RE` omits `tests/_data` (other 5 tools
  include it) — minor inconsistency.
- Smoke report (`docs/specs/2026-05-07-tgm-panel-smoke.md`) declares
  "successfully" while same artifact contains stale stderr OpenAI errors
  — cosmetic, harden the smoke driver to redirect stderr separately.

## [0.6.0] — 2026-05-09 — React Tier 6+7+8

Three-tier React static-analysis upgrade. Pattern count goes from 34 → 43 with
engine-level comment/string preprocessing and proper cross-file Suspense walking.

### Added
- **Tier 8 — engine preprocessing.** New `src/utils/source-stripper.ts` (single-pass
  7-state machine) strips comments, string/template/regex literals before regex
  match while preserving character positions. New `preprocess: "strip-comments-strings"`
  declarative field on `BUILTIN_PATTERNS` entries — opted in for `dangerously-set-html`,
  `direct-dom-access`, `react19-useoptimistic-no-transition`, `empty-catch`, `any-type`,
  `console-log`. Closes the Tier 7 R-2.1 known limit (comment-embedded transition tokens
  spoofing useOptimistic).
- **Tier 7 — cross-file Suspense detection.** New `findSuspenseAncestor` and
  `findLazyComponentsWithoutSuspense` helpers walk reverse JSX adjacency to verify
  `React.lazy()` usage has a real `<Suspense>` ancestor (handles aliased imports,
  module-scope `lazy()` declarations, cycle safety).
- **Tier 6 — 9 new patterns:** `derived-state-reducer`, `derived-state-custom-setter`,
  `stale-closure-toggle`, `stale-closure-broken-functional`,
  `context-provider-value-via-variable`, `context-provider-value-inline-destructured`,
  `react-lazy-no-suspense-same-file`, `rsc-non-serializable-prop-deep`,
  `error-boundary-incomplete`.
- Severity field assigned to all 29 prior React patterns (Tier 6 migration).
- 360 new tests covering all three tiers (pattern + helper + integration + state
  machine + adversarial-regression).

### Fixed
- **Tier 7 — 3 pre-existing CRITICAL bugs** in shipped patterns surfaced by
  Tier 6 adversarial review:
  - `react19-useoptimistic-no-transition`: trivial lookahead bypass — every call
    was being flagged because `[\s\S]{0,300}?` matched zero chars before the
    forward negation.
  - `useEffect-setstate-loop`: array literal in `setItems([...items])` was wrongly
    matching as the dependency array; cross-effect bridging via unbounded
    `[\s\S]{0,800}?`; missing implicit-return arrow form; property-chain false
    positive on `props.count`.
  - `react19-server-action-not-async`: missed arrow function and default-export
    forms; 500-char window too small for header-comment files.
- Adversarial-driven post-release fixes folded inline across 5 review rounds:
  word-boundary on `useOptimistic` lookahead, concise-arm balanced-paren tracker
  in setstate-loop, regex-after-keyword detection (`return /x/`, `throw /x/`,
  `case /x/`), regex-flag consumption (`gimsuy`), template `${expr}` interpolation
  processed as code (was opaque), wrong-owner attribution in lazy detection.

### Changed
- `BUILTIN_PATTERNS` entry shape extended with optional `severity`,
  `postFilter`, `preprocess` fields (all backward-compatible).
- README updated to reflect 8 waves of React support (was 6).

## [Unreleased] — Editor-agnostic git post-commit hook

`codesift setup` now installs a global git post-commit hook (default ON when
`--hooks` is on; opt out with `--no-git-hooks`). The hook auto-updates
`docs/review-queue.md` and Claude memory `review-backlog.md` on every commit,
**regardless of which tool created it** — Claude Code, Cursor, Codex,
Antigravity, terminal, GUI clients, etc. all benefit equally.

**Mechanism:**
- Bundled scripts in `<package>/hooks/` get copied to `~/.claude/hooks/` and
  `~/.claude/scripts/` on `codesift setup --hooks`.
- `git config --global core.hooksPath ~/.claude/hooks` is set once globally.
- Existing repos with `git config --local core.hooksPath` (e.g., Husky, Lefthook
  setups) are not affected — local config wins.
- Idempotent — re-running `codesift setup` skips already-installed scripts and
  preserves user modifications unless `--force` is passed.

**New CLI flags:**
- `--git-hooks` — install editor-agnostic git hook (default ON with `--hooks`)
- `--no-git-hooks` — opt out (Husky/Lefthook users, monorepo CI scenarios)

Test: `tests/cli/git-hooks-installer.test.ts` (7 cases including idempotency,
preservation of user mods, force overwrite, missing-git fallback, no-op when
hooksPath already pointing at target).

## [Unreleased] — TS extractor v3.0.0 (P0+P1)

Major TypeScript/TSX extractor expansion. Closes 11 gap items (L1, L2, L3, L4, L5, L7, L8, L9, L11, L12, L13) identified in the audit vs. competitors (Serena, lsmcp via tsserver; tree-sitter peers GitNexus, jCodeMunch, codebase-memory).

### Breaking — `EXTRACTOR_VERSIONS.typescript: 2.0.0 → 3.0.0`

All existing TypeScript indexes are invalidated on upgrade. The new `loadIndexOrStale` helper detects this and emits a structured warning ("Run index_folder to refresh"). Previously empty results would be returned silently. Re-index is a one-shot — no rolling migration needed.

### Extractor — new symbol fields and kinds

- **L4 — class heritage** (`extends[]` / `implements[]`): `class Foo extends Bar implements Baz<T>` now produces `sym.extends === ["Bar"]` and `sym.implements === ["Baz"]`. Generic type-args stripped, intersection types expanded (`extends A & B` → `["A", "B"]`), qualified names preserved (`extends ns.Base`). New `extractHeritageNames` helper handles `identifier` AND `type_identifier` AST nodes — fixing the silent-drop bug where standard ES6 `extends Foo` was missing.
- **L7 — generics in signature**: `function id<T extends Foo>(x: T): T` now produces `signature: "<T extends Foo>(x: T): T"`. Drops the buggy `: : ` double-colon prefix that affected all return-typed signatures.
- **L3 — enum members**: `enum Direction { North = 1, South }` emits the enum container plus 2 members with `kind: "constant"` parented to the enum. Search `kind=constant` now finds enum members.
- **L5 — `is_async` flag**: async functions, methods, arrows now carry `sym.is_async === true`. Unblocks future TS-aware async-correctness tooling.
- **L8/L9 — modifiers + accessor kind**: `meta.modifiers` (e.g., `["static", "readonly"]`, `["public"]`, `["override"]`) and `meta.accessor_kind` (`"get" | "set" | "accessor"`) populated on methods and fields. Handles both bare-keyword and named-wrapper grammar shapes (`accessibility_modifier`, `override_modifier`).
- **L11 — anonymous default exports**: `export default function() { return <div/> }` now emits `name: "default"`, `kind: "default_export"`, `is_exported: true`. JSX-returning anonymous defaults additionally get `meta.is_react_component: true` for React tool discoverability.
- **L2 + L12 — namespaces and ambient module declarations**: `namespace M { export class C {} }` emits M as `kind: "namespace"` with C parented. `declare module "x" { export function bar(): void }` emits string-named module x with `is_exported: true` (intrinsically module-public). Adds `function_signature` case for ambient function declarations. `declare const X` (no value) now emitted as a symbol.
- **Hardening**: top-level `walk()` wrapped in `try/catch RangeError` — partial-symbol extraction on stack overflow (e.g., 50k-node bundled `.d.ts`). `tree.rootNode.hasError` triggers a one-line warning so silent grammar-version mismatches are observable.

### Import graph — AST-based TS branch

- **L1 — `import type` flag**: TS/TSX files now go through `extractTypeScriptImports` (new `src/utils/ts-imports.ts`) instead of regex. `import type { X } from "./y"` produces `ImportEdge.type_only: true`; mixed `import { type X, Y }` is treated as runtime (any runtime specifier present). `export type { X } from "./y"` re-exports also flagged. AST failure falls back to legacy regex `extractImports` for the file (`type_only: undefined`).
- **L13 — `tsconfig.paths` resolution**: New `src/utils/tsconfig-paths.ts` wraps `get-tsconfig` (production dependency, MIT). Resolves `@alias/*` imports against the nearest `tsconfig.json` walking up from the importer file, follows `extends` chains, applies paths matcher, probes file extensions. Empty-string probe gates with `statSync().isFile()` to reject directory matches that would silently drop edges (regression guard for `@components/Button` → `Button/index.ts`). Two-level cache (`configCache`, `dirToConfigCache`) cleared via `clearTsconfigCache()` at every `index_folder` start.
- **`find_circular_deps` type-only filter**: cycles now exclude `edge.type_only === true` (Python and TS). `undefined` and `false` continue to participate so JS/JSX/PHP cycle detection is preserved and AST-fallback edges still work. Type-only cycles disappear from output — fewer false positives.
- **`addEdge` semantics unchanged**: runtime imports still upgrade prior `type_only` edges; reverse direction (AST type_only after regex runtime) preserves runtime via dedup.
- Reuses existing `getCachedParse` / `setCachedParse` LRU singleton from `src/parser/parse-cache.ts` (no new cache layer).

### Tool layer — stale-index surfacing

- New `loadIndexOrStale(indexPath, currentVersions)` in `src/storage/index-store.ts` returns discriminated union `{ status: "ok", index } | { status: "stale", reason, expected_version, actual_version }`. `getCodeIndex` migrated; on stale logs a structured warning before returning null (instead of silent null). Existing `loadIndex` retained for `saveIncremental` read-mutate-write paths.
- New `staleToMcpError(stale)` in `src/tools/_helpers.ts` converts the union to standard MCP `{ isError: true, content }` envelope. First occupant of `_helpers.ts` (designated home for tool-layer utilities).

### Schema — additive

- `CodeSymbol.implements?: string[]` added (symmetric with existing `extends?`). Optional, additive — non-breaking for MCP clients.
- `meta.modifiers?: string[]`, `meta.accessor_kind?: "get" | "set" | "accessor"`, `meta.is_react_component?: boolean` documented as conventional keys; no schema changes (uses existing `meta?: Record<string, unknown>`).

### Dependencies

- `+ get-tsconfig@^4.13.0` (privatenumber, ~46M weekly, MIT, zero transitive deps). Production dependency.

### Tests

- `tests/parser/typescript-extractor-gaps.test.ts` (NEW, 41 cases): one `describe` per gap (L4, L7, L3, L5, L8/9, L11, L2/L12) plus edge-cases (RangeError guard, grammar errors). Each new case has a `.tsx` parity test.
- `tests/parser/tsconfig-paths.test.ts` (NEW, 8 cases): monorepo extends chain, BOM, cyclic, malformed, missing target, alias-to-directory regression guard, exact-file alias.
- `tests/utils/ts-imports.test.ts` (NEW, 12 cases): all 7 import shapes + 4 re-export shapes + edge cases.
- `tests/integration/type-only-cycle.test.ts` (NEW): `tests/fixtures/type-only-cycle/` fixture pins post-change cycle count = 1 (runtime cycle only).
- `tests/storage/code-symbol-schema.test.ts` (NEW): `implements` field schema validation.
- `tests/parser/_shared.test.ts` (NEW): `makeSymbol` opts plumbing for `implements`.
- `tests/tools/_helpers.test.ts` (NEW): `staleToMcpError` envelope shape.
- 5 existing tests in `typescript-extractor-declarations.test.ts` updated: 3 for the `: : ` → `: ` signature fix, 2 for enum members emission.

### Deferred to follow-up

- `tests/fixtures/heritage-coverage/` corpus + `validate-ts-extractor-gaps.ts` script (Task 17a) — pre-merge gate fixture not yet authored.
- `tests/fixtures/perf-bench/` synthetic 200-file corpus + GHA `perf-baseline.yml` workflow (Task 0 / 17b) — requires CI runner baseline capture before extractor changes; not executable in a single dev session.
- CI workflow `extractor-version-guard.yml` + inventory contract test enumerating all MCP tool callsites of `loadIndex` (Task 16) — full per-tool migration deferred; only `getCodeIndex` migrated to `loadIndexOrStale` so far. ~20 other query-side callers across `src/tools/*.ts` still call `loadIndex` directly and would return null silently on stale rather than the structured warning.
- `conversation-tools.ts:245` migration (Task 14) — separate sub-domain (conversation index, not code index); not load-bearing for this ship gate.

## [0.3.0] — 2026-04-11

Major release: 66 → 72 tools, 5 new language parsers, composite audit tool, agent UX improvements.

### New Language Support

- **Kotlin** — Full tree-sitter parser + symbol extractor. Classes, functions, properties, objects, interfaces, companion objects, data classes, sealed classes. Kotlin import graph for `find_references` and `trace_call_chain`. 6 Kotlin-specific anti-patterns (`search_patterns`): `runblocking-main`, `global-scope-launch`, `mutable-state-flow-expose`, `uncancellable-coroutine`, `blocking-in-suspend`, `lateinit-primitive`. Ktor + Spring Boot route tracing via `trace_route`.
- **PHP/Yii2** — Full PHP extractor with Yii2 framework conventions. 7 PHP-specific tools for active record patterns, RBAC, migrations, events, and module analysis.
- **React** — JSX-aware call graph, component/hook symbol kinds. 14 React anti-patterns. `trace_component_tree` and `analyze_hooks` tools. Context bundle, suggest_queries, and entry point detection for React projects.
- **Hono** — HonoExtractor with tree-sitter scaffold, route detection, subapp route flattening, multi-file import resolution. Middleware chain extraction, rate limit detection.
- **Python** — Full Python extractor with async def, @dataclass, @property, @classmethod, @staticmethod, @abstractmethod, dunder methods, module constants, `__all__` exports, superclasses, nested class walk.
- **Text stub indexing** — 14 extensions (.kt, .kts, .swift, .dart, .scala, .clj, .cljs, .ex, .exs, .lua, .zig, .nim, .gradle, .sbt) now indexed as FileEntry without symbol extraction. `get_file_tree` and `search_text` work on these files. Previously the walker skipped them entirely.

### New Tools (6 → 72 total)

- **`audit_scan`** — Composite tool running `find_dead_code` + `search_patterns` + `find_clones` + `analyze_complexity` in parallel. Returns findings keyed by CQ gate (CQ8, CQ11, CQ13, CQ14, CQ17). One call replaces 5+ sequential tool calls, saving ~30K tokens per audit.
- **`trace_component_tree`** — Trace React component hierarchy from a root component.
- **`analyze_hooks`** — Analyze React hook usage patterns, dependencies, and anti-patterns.
- **`index_status`** — Confirm CWD is indexed without full `list_repos` overhead.
- **`find_perf_hotspots`** — Composite performance pattern scanner (findMany without take, Promise.all without pLimit, *Sync in handlers, .find() in loops).
- **`fan_in_fan_out`** — Import graph in-degree/out-degree analysis with top-N ranking.

### Agent UX Improvements

- **H11 hint code** — When symbol tools return empty results on repos where >30% of files lack a parser (Kotlin/Swift/Dart/etc.), agents now get an explicit hint: "No parser for .kt files → use search_text instead." Eliminates 3-5 wasted tool calls per session.
- **`list_repos(name_contains=)`** — Filter 278 repos down to matching subset. Saves ~8K tokens per session for users with many indexed repos.
- **`get_extractor_versions` structured output** — Returns `parser_languages`, `text_stub_languages`, `profile_frameworks` with explicit note that text tools work on ALL files. Prevents agents from incorrectly concluding CodeSift is useless for unsupported languages.
- **Core tools 14 → 36** — Usage analysis of 5,136 calls across 354 sessions showed 21 hidden tools called directly without discovery in 86% of sessions. Promoted based on actual agent usage data.

### Codex CLI

- **PreToolUse hook** — `codesift setup codex --hooks` now installs PreToolUse hook for Bash tool, redirecting `find`/`grep`/`rg` commands to CodeSift MCP tools. Previously only Stop (conversation indexing) was installed. Codex confirmed to support PreToolUse/PostToolUse for Bash (via stdin, like Gemini).

### Project Profile (`analyze_project`)

- **Phase 1B** — Added identity, dependency_graph, test_conventions, known_gotchas sections.
- **dependency_health + git_health** — Detect outdated deps, missing lockfiles, git velocity.
- **Framework extractors** — NestJS, Next.js, Express, React, Python, PHP, Hono, Yii2 convention extraction.
- **Monorepo support** — Stack detector scans workspace `package.json` in monorepos.
- **Promoted to core** — `analyze_project` and `get_extractor_versions` always visible in ListTools.

### Refactoring

- **hooks.ts** — Consolidated 3 `extractFilePath`/`extractSessionId`/`extractCommand` functions into single `parseHookInput()`. JSON parsed once instead of 3× per hook call. `Object.freeze` on shared empty result. Null-check guards for behavioral equivalence.

### Bug Fixes

- `get_extractor_versions` no longer returns a flat list that agents misinterpret as "supported languages" — now structured with clear separation of parser vs profile extractors.
- Next.js extractor detects API routes, services, Inngest functions, webhooks.
- Compact output tier uses top 30 + aggregates instead of full list.
- Dedup per-path middleware + resolve `imported_from` via import map.
- TS strict mode errors resolved in project-tools.

### Breaking Changes

- `get_extractor_versions` return type changed from `Record<string, string>` to structured `ExtractorVersionsResponse`. Legacy `versions` field preserved for backward compat.
- Core tool count changed from 14 to 36 — affects `instructions.ts` and all rules files.

<!-- Evidence Map
| Section | Source file(s) |
|---------|---------------|
| Kotlin parser | src/parser/extractors/kotlin.ts, src/parser/parser-manager.ts:39 |
| PHP/Yii2 | src/parser/extractors/php.ts, src/tools/project-tools.ts |
| React | src/parser/extractors/react.ts, src/tools/react-tools.ts |
| Hono | src/parser/extractors/hono.ts |
| Python | src/parser/extractors/python.ts |
| Text stub | src/parser/parser-manager.ts:34-50, src/tools/index-tools.ts:63 |
| audit_scan | src/tools/audit-tools.ts |
| H11 hint | src/register-tools.ts:56-87 |
| list_repos filter | src/tools/index-tools.ts:651-662 |
| get_extractor_versions | src/tools/project-tools.ts:1897-1954 |
| Core tools 14→36 | src/register-tools.ts:178-220 |
| Codex hooks | src/cli/setup.ts:386-411 |
| hooks.ts refactor | src/cli/hooks.ts:39-110 |
| Project profile | src/tools/project-tools.ts |
-->
