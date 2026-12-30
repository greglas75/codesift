# Indexing and storage

Background, measurements and incident history. The binding rules are summarised in `CLAUDE.md`.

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

**What a seed copies, and when it is thrown away (2026-12-24..30).** The donor must carry the current
`EXTRACTOR_VERSIONS` and cover the whole repo: an older or scoped index would be copied, reported as success and
then refused by every tool. `pruneFilesNotInWorktree` leaves out donor files that are neither on disk here nor
tracked by git; git diff never names ignored files, so without it every descendant inherited them (195k files in an
index of a 55k-file repo). The catch-up then refuses the copy when more than `catchUpCeiling` files differ
(max(100, 10%)); a path the copy does not hold is not counted. The daemon log says which case it was: `Seeded … from
…`, then `caught up … text index reused|built|none` or `seed not usable (N files differ …) — full index`.
After a release that bumps an extractor every existing index is stale: refresh the main checkouts first (they are the
donors), then the worktrees still in use.

The text index is seeded too (`worktree-seed-bm25.ts`): the donor's `<hash>.bm25n.bin` is loaded, the files that
differ are re-applied, and it is saved under the worktree. "Differ" is judged against the copy BEFORE the catch-up,
whose rows still carry the donor's mtimes, plus the overlay's own rows after it. A donor file saved by another codesift
version cannot be used, so after every release the index child builds one until the donor is searched or indexed
again. A donor whose ids the base renamed gives none. Import
centrality stays the donor's, as after any `update_file`. Without this the first search paid the build. A new
rdesigner worktree, indexing + first search: ryzen-dev 20 + 174 s on 0.26.15, 7 + 2 s on 0.26.16; Mac 54 + 69 s and
36 + 5 s (its load differed between runs).

Vectors cloned into a seeded worktree are rebased to the BASE prefix (most rows carry it). The Rust
store embeds the SQL — after changing it, rebuild the addon (`npm run build:native`).

**The triggers need a SQLite that accepts `main.<table>` in a TEMP trigger: 3.53 does (Node 24, the
Rust store), 3.51 does not (node:sqlite on Node 22: "qualified table names are not allowed …").**
`overlayWritesSupported` probes it once per SQLite. Without it the seed declines (a full index runs),
a re-walk writes the whole index (the overlay becomes plain), and an overlay another process made
opens with its views only. CI runs Node 24 (since 2026-10-15; it was 22, where the overlay suites
skipped). The one seed test for the decline path
runs only where SQLite is older than 3.53: `CODESIFT_NATIVE=0` (the addon bundles its own SQLite) AND an old Node 22,
e.g. `npx -y -p node@22.16.0 -c '…'` (3.49); the latest Node 22 already ships 3.54 and skips it.

### index_folder sanity check is now visible + self-healing (NEW)
When a re-walk finds <50% of the previously indexed file count, index_folder keeps the old index — but now returns `status: "rejected_partial"` + `reason` + `hint` instead of silently echoing the old counts as success (pre-fix this skipped saveIndex AND registerRepo, so the repo could vanish from the registry while the tool reported OK). Before rejecting, it samples the old index's paths on disk: if ≥50% no longer exist (e.g. deleted `.worktrees/` swept by an older walker), the old index is treated as stale and the new one is accepted (auto-heal — breaks the poisoned-baseline deadlock where every honest reindex was rejected forever).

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

## A `SymbolQuery` has one in-memory answer, and the SQL must match it (2026-12-25)

`filterBySymbolQuery` (`storage/narrow-filters.ts`) serves the resident index and the JSON backend; the
SQL is `buildPredicate` in `sqlite/queries.ts` and its copy in `store.rs`. A new predicate goes into all
of them, or one path returns more rows than asked for without an error.

**More than 900 ids** do not fit one statement. Answering chunk by chunk returned rows in the order the
ids were asked for, so `limit` kept other symbols than the in-memory filter, and an id repeated in two
chunks came back twice. `streamManyIds` reads the matching rowids first, then the rows in rowid order.
Both read paths route these queries through `streamManyIds` before calling the native store.
The Rust reader runs one symbol query and still batches lookups by rowid for the call graph.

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

## An extractor version bump did not reach unchanged files (2026-12-25)

`index_folder` reuses a file's stored symbols while its mtime (or sha1) is unchanged, and stamps the
CURRENT `EXTRACTOR_VERSIONS` on the index it writes. Together that meant a bump was recorded without
being applied: `getCodeIndex` reported the index stale, the caller ran `index_folder`, every unchanged
file kept the old extractor's symbols, and the new stamp hid it from then on.

- `snapshot-reuse.ts` now refuses reuse for a language whose stored version differs. A framework key
  (`react`, `hono`, …) names no file language, so its bump re-extracts everything; `monorepo` does not,
  because workspaces are resolved on every run.
- A scoped or capped run saves files it did not walk. Those from an older extractor are marked `stale`,
  so the next walk that reaches them parses them.
- **Giving an existing language its first version entry must not invalidate anything.** A missing key on
  an index that holds the language reads as a mismatch, and nearly every index holds Markdown. Add the
  language to `VERSIONED_LATER` (`storage/index-version.ts`): its absence then means 1.0.0, and the first
  real bump works as usual. A language added together with its extractor needs no entry there.
- `tsx`, `sql-jinja` and `gradle-kts` files follow the `typescript`, `sql` and `kotlin` keys.

The hash snapshot is discarded when the index was written after it (any watcher edit does that). This
does not cause a full re-parse: unchanged files are still reused by mtime and only hashed again. The
snapshot cannot be carried forward safely, because its shas are not tied to the content an incremental
write parsed.

## A file could be indexed with no symbols when parsers started together (2026-12-25)

`Parser.init()` of web-tree-sitter does not share a start in progress: overlapping calls each instantiate
the WASM runtime, and the last to finish replaces the module-wide one. A parser created before that then
parses against a runtime that does not hold its grammar, and returns a null or empty tree without an
error, so the file was stored with zero symbols and nothing was logged. Files are parsed in parallel, so
this could hit the first batch of any process (or pool worker) that parses through WASM. It explains the
one-off miss in `pattern-execution-regressions`. Start the runtime only through `initParser()`, which
keeps one shared promise; `tests/parser/parser-concurrent-init.test.ts` reproduces the overlap.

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
another connection still needs is left and not counted. 4.17 GB → 0.01 GB. The checkpoint runs
PASSIVE first and TRUNCATE only when nothing is left to copy, because TRUNCATE holds the write lock
while it copies. A refused `wal_checkpoint` does not throw: read `busy` from the row it returns.

**What was NOT the cause, so nobody re-runs it:** deleted worktrees. The obvious hypothesis was that
most of the 1,535 indexes belonged to worktrees agents had removed — measured, **4** of 1,511
registry roots were gone, holding 0.1 GB. The 94 GB in 153 worktree indexes is the cost of worktrees
that still exist, which is a workflow question, not a retention bug. Data dir 141 GB → 111 GB.

## Automatic retention and what `prune --dry-run` can show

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

**Read `stale_repos` for the next pass.** The dry run's `freed_gb` covers files eligible for removal
on this pass, including superseded BM25 caches. Measured here:
predicted 0.48 GB, actual 0.48 GB then **58.26 GB**. 98 GB → 43 GB.

**WALs and VACUUM have their own counters.** In a dry run, `wal_candidates` and
`wal_candidate_bytes` count logs of at least 64 KiB with a database left after the artifact sweep.
This is an upper bound because a reader can prevent truncation. Only a real checkpoint contributes
to `wal_checkpointed` and `wal_reclaimed_gb`. For each VACUUM candidate, prune checks available
space on the database filesystem against the larger of the file size and the SQLite page count
times page size. `vacuum_skipped_low_space` counts candidates below that threshold.

## Auditing the registry — three traps, all hit on 2026-08-17

**`index_path` is an identifier, not a path that must exist.** It always carries the canonical
`.index.json` name and `sqlitePathFor()` derives the `.db` from it, so on a SQLite-backed install the
`.json` is normally absent. The "never deleted" note above covers indexes that were *migrated* from
JSON; one born SQLite never had a `.json` to keep. Auditing by `existsSync(entry.index_path)`
therefore reports **602 of 608 entries broken** on a completely healthy data dir. Verify with a live
`index_status` before believing any registry audit.

**`prune` is two-pass by design, and `--dry-run` cannot show the second pass.** Run 1 unregisters
stale repos; their artifacts get "one full run of retention" (the guard is
`live.has(hash) || staleHashes.has(hash)` in `cli/prune/reclaim.ts`), so run 2 collects them.
Only a real run writes the registry, so a dry run never advances that state. Measured: dry-run
`freed_gb: 2.1` / 9 files,
against **17.08 GB / 374 files** on the real second pass — 65 GB → 46 GB overall. Read `stale_repos`
in the dry-run output to see which repositories would be unregistered.

**A root on a volume that is not mounted is not gone.** Prune keeps the index when the volume directory
(`/Volumes/<v>`, `/mnt/<v>`, `/media/<user>/<v>`) or a mount point below it is missing or empty, when the path runs through a link
whose target is missing, and on any error other than absence. A missing parent directory is normal: agents
delete `worktrees/<id>/` with the repository in it. Other mount points are not recognised. The report gives the count in `unavailable_roots` and
up to five paths in `unavailable_examples`.

**The `.db` file is the source of truth for registry membership, not the registry.** `prune` opens
each database, reads `meta.repo` / `meta.root`, and if the root still exists it **re-registers** the
entry (`rescued_repos`). When several unregistered databases claim the same name and root, the
highest `meta.updated_at` wins, with file mtime as a fallback for older indexes. Deleting a row from
`registry.json` to drop a repo is therefore futile — it comes back on the next prune.
Delete the artifacts (`<hash>.index.db`, `-wal`, `-shm`,
`.snapshot.json`, embeddings/chunks) and the row stops returning. Confirm the target first with
`sqlite3 <db> "select key,value from meta"`; a stray `local/tmp` rooted at `/private/tmp` had
indexed 16,514 scratch files (617 MB) and looked like a real repo in the registry.
