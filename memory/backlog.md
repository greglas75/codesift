# Review backlog (zuvo:review)

<!-- fingerprint: file|rule|signature -->

<!-- session 2026-09-23..25 — read this install's usage.jsonl (12,763 calls / 14 d) + daemon.err.log.
     Everything here was OBSERVED and MEASURED in that session and deliberately left unfixed; the
     four defects that were fixed shipped in v0.18.1. Numbers are from that window, not estimates. -->
- [ ] [MED] `src/server.ts|test-coverage|stdio-dual-era-integration` — createStdioClientHooks/startStdioTransport (serveStdio factory, envelope identification, front-load on a 2026-07-28 opening, usedModuleServer fallback) have no automated test; verified only by a hand-rolled protocol probe (60→181 tools for a modern Codex opening). Recipe: an integration test that spawns the built server and speaks both eras (the probe script is in the release session). Defer reason: [structural-refactor (multi-file)] — needs a built-dist test harness.
- [ ] [LOW] `src/cli/hooks/{pre-compact,session}.ts|test-coverage|marker-touch-call-sites` — touchCompactionMarker is unit-tested, its two hook call sites are not (both handlers read stdin and exit the process). Defer reason: [NIT].
- [ ] [MED] `farm|mirror|no-git-dir` — the farm mirrors the working tree without `.git`, so any test shelling out to git fails on an environment gap. Worked around in this repo by skipping (see `docs/runbook/farm-and-ci.md` 2.4); the real fix is mirroring `.git`, which also restores coverage instead of dropping it.

<!-- zuvo:ship 2026-08-03 v0.13.0 — carried pre-existing flake -->

<!-- zuvo:ship 2026-08-03 v0.13.0 — daemon adversarial residuals -->

<!-- zuvo:review 2026-08-02 27fffbc..HEAD — SQLite index migration -->

<!-- zuvo:review 2026-07-11 — 25 commits across 11 refactor branches -->


- [ ] [LOW] safetensors-loader: adversarial WARNINGs deferred (iter-3, 0 critical): big-endian byte-swap support (currently hard-throw), isValidMeta name implies boolean (rename parseTensorMeta), 100MB header cap as explicit DoS doc. Source: zuvo/context/adversarial-task-1.txt 2026-06-12.
- [ ] [LOW] hf-hub-download: adversarial WARNINGs deferred (final iter, post-cap): no checksum/ETag verification of downloaded model files; hardcoded HF base URL not overridable for mirrors; inflight dedup shares stale rejection within one microtask. Source: zuvo/context/adversarial-task-2.txt 2026-06-12. [PARTIAL f1cb4598 — PR #160 added checksum verification; still open: hardcoded HF base (no mirror), concurrent in-flight download handling — 2026-12-09]
- [ ] [MED] static-embedding/tokenize: deferred adversarial findings — custom tokenizer approximates (not replicates) HF unigram pipeline the potion matrix was trained with (validate retrieval quality vs real model before flipping default); model2vec-tokenize.ts ~117 exec lines (>100 util cap); event-loop yield for very large texts batches. Source: zuvo/context/adversarial-task-3.txt 2026-06-12. [POST-CAP: DEFERRED]
- [ ] [LOW] cross-repo-outbound-lexer: adversarial WARNINGs deferred (single-agent fallback, 0 critical) — non-/path absolute URLs, exotic call forms (got.extend, ky), and lexer perf on huge minified files. Source: zuvo/context/adversarial-task-12-13.txt 2026-06-12. [POST-CAP: DEFERRED]
- [ ] [LOW] `hf-hub-download.ts|structure|over-100-exec-lines` — ~127 exec lines vs 100 util cap (STRUCT-1); extract downloadToCache + inflight map into hf-hub-download-inner.ts or fold into hf-download-stream.ts. Source: Structure auditor.
- [ ] [NIT] util over-exports — `HOST_IS_LE`/`destroyAndWait` (safetensors-loader/hf-download-stream) + `READ_INACTIVITY_MS`/`MAX_ZERO_READS`: underscore-prefix or @internal per project convention; destroyAndWait can be fully unexported (STRUCT-7). Source: Structure auditor.
- [ ] [NIT] `cross-repo-outbound-lexer.ts|encapsulation|export-OutboundCallee-UrlLiteral` — un-export the two internal types (STRUCT-9). DEFERRED: both are referenced by the exported LexerOutboundCall, so un-exporting risks a TS4023 declaration-emit break under the package's `--declaration` — verify build before applying. Source: Structure auditor + post-fix judgment.


## Aggregate review 4cad382..b39c0e7 (tool-runtime-opt) — deferred findings

## From review 080ae7c..28ba048 (2026-08-04) — index memory + SQLite honesty


## From review f8979e5..d9e424f (2026-08-04) — IndexSummary / ADR-004 stage 2


## From the CQ audit of f8979e5..d9e424f (returned late; 2026-08-04)



## From cross-repo contract refactor (2026-08-10)


## From import graph refactor (2026-08-10)


## From test audit 2026-08-10 — TypeScript constant resolution


## From route tools refactor and test audit (2026-08-10)

- [ ] **B-24 [MEDIUM, Test]** `route-tools.test.ts|Q8-Q11|framework-edge-inventory` — the 39-test suite has exact positive assertions but no exhaustive negative/error inventory for every framework scanner; targeted branch coverage remains 73.30%. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10. [PARTIAL fe51bea6 — PR #169 — verified 2026-12-25; left: `@Controller(CONSTANT)` gives an empty prefix, `@All`/`@Head`/`@Options` skipped, Flask `@app.get` labelled FastAPI, a Kotlin file with several controllers uses the first class prefix for all, Spring mapping with only a comment in the parentheses missed]

## From test audit 2026-08-10 — Nest extension analyzers

The split suite passes 46/46 and the two audit iterations raised focused coverage from 96.19% to 99.77% lines and from 74.12% to 81.97% branches. Q11 remains 0 because the listed parser alternatives are still unexecuted; preserve exact outputs while adding table-driven `.js`, malformed-decorator/class, and zero-limit fixtures.

- [ ] **B-60 [MEDIUM, Test]** `nest-ext-openapi.test.ts|Q11|parser-fallback-branches` — cover `.js`/spec filters, empty schema classes, optional decorator metadata, and route/security/parameter fallbacks. File: `tests/tools/nest-ext-openapi.test.ts:1`. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10. [PARTIAL fe51bea6 — PR #169 — verified 2026-12-25; left: `@ApiResponse type: [X]` has no content, `@Get([...])` array paths ignored, array param types lose `[]`]

## From telemetry error triage 2026-08-12 (measurements in CLAUDE.md → "Reading the error telemetry")

Triage rule established: slice `error_rate` by `codesift_ver` AND `day` before believing a tool is
broken. The all-time sum said `find_and_show` was failing at 14.1% (one cut read 69.7%); it has been
at 0/100 since `974f92c` (2026-07-16). These four are what survived that slicing.

  **The first diagnosis filed here was wrong** and is kept as the correction: it blamed npm omitting `optionalDependencies`, then npm 11 vs npm 10. Isolating one variable at a time killed both — same lockfile, same host: `npm ci --ignore-scripts` → 238 packages, transformers present; `npm ci` → 207, absent; identical on npm 10.9.8 and 11.16.0, and `--include=optional` changed nothing. The cause is an install SCRIPT: `onnxruntime-node`'s postinstall finds no `nvcc`, **assumes CUDA 12**, downloads a multi-hundred-MB GPU tarball from GitHub releases, dies on `Error: socket hang up` via an unhandled error event — and npm drops the failed optional package together with `@huggingface/transformers`, which depends on it, then **exits 0**.


<!-- refactor-radar session 2026-09-25 (tgm-access) -->
- [ ] [LOW] `src/server.ts|availability|partial-tool-surface-drop` — mid-session the client reported 28 `mcp__codesift__*` tools as "no longer available (their MCP server disconnected)" while the rest of the surface (search_text, index_folder, find_references…) stayed callable. A partial drop looks like neither a crash nor a healthy server. Unverified whether this was a daemon restart racing a lazy tool surface or a client-side artifact. Recipe: correlate with the daemon boot trace / OOM entries for 2026-09-27 ~11:40Z before acting.

## Findings carried from the v0.19.0 ship review (2026-09-28)

Six providers (cursor-agent, codex-5.3, byteplus-3, claude, kimi, muse) produced 16 CRITICAL records
over `v0.18.1..3cf4330`. Four were real and fixed in-run; these are the ones deliberately NOT fixed,
with the reason.

- **`prune` may checkpoint a WAL whose database another process has open.** `PRAGMA
  wal_checkpoint(TRUNCATE)` on a busy database is refused rather than destructive, and the call is
  wrapped, so the log is left exactly as it was — but it can briefly contend for the write lock.
  Bounded and non-destructive; worth revisiting if prune ever runs while indexing does.
  (`src/cli/commands-maintenance.ts`)

### Separate: a hole in the push gate itself, not in this repo

`pg_uncovered_files` reported **0 uncovered files** for this release. Removing the twelve
`files: *` artifacts from `memory/reviews/` and re-running it reported all 12. Those artifacts are
from July and August, months before this code existed, so the gate's "already reviewed" verdict was
blanket coverage rather than evidence — and it satisfies `pre-push-gate.sh` the same way. Belongs to
`zuvo`'s `hooks/lib/pipeline-gate-lib.sh`, not to codesift. This release was reviewed at full depth
anyway, on the grounds that no honest per-file evidence line could be written.

## Deferred from the v0.19.0 ship review — structural, with recipes (2026-09-28)

Both are real, both are `zuvo:refactor` work, and neither is a correctness problem. Deferred per
`zuvo:review` Phase 2: a structural refactor surfaced on an unrelated diff is scope creep and must
not block a merge.

- **B-STRUCT-1 `handlePruneLocked` is 423 lines doing four unrelated reclaim jobs**
  (`src/cli/commands-maintenance.ts:19`). The 293-line baseline already broke the 50-line function
  limit; this release added ~130 more as three further inline sweeps. Recipe: extract
  `reclaimOrphanTempTails`, `reclaimSupersededBm25Files` and `checkpointOrphanWals`, leaving
  `handlePruneLocked` an orchestrator. They are already comment-delimited and share nothing but
  `dataDir`, `dryRun` and the `files`/`bytes` counters, so each extracts cleanly. The pre-existing
  shared-cache-version sweep just below them is already its own block — match that shape.

- **B-CI-1** (pre-existing) the CI workflow runs the build but never the linter, so it enforces the
  typecheck half of the lint script and not the Biome half.

## B-FLAKE-1 `tests/tools/explore-tools.test.ts` fails 1 run in 2–3, measured (2026-09-28) — FIXED 6cdd08e4 [FIXED 6cdd08e4 — verified 2026-12-08 against origin/main]

Found while shipping v0.19.0, in a file that release does not touch. It reddens full-suite runs at a
rate high enough to make every red ambiguous, which is worse than the test being absent.

**Measured, isolated (`rt --repeat`):** 1/12, then 2/6, then 4/8 — so somewhere around a third,
possibly rising with host load. Plus three separate full-suite reds in one session, in two different
cases of the same file (`shows the head of a single line longer than the budget` and `does not record a
clipped body as shown`).

**Symptom:** `explore` answers `No symbols match "<fixture symbol>"` for a repo the `beforeEach`
just indexed with an awaited `indexFolder(root)`.

**A hypothesis that was tried and does NOT fix it:** the test reuses one repo NAME
(`local/explore-project`) across tests while giving each a fresh `CODESIFT_DATA_DIR`, and the
module-level caches (`codeIndexes`, `bm25Indexes`, the registry cache) are keyed by name — so a
previous test's index, or a registry row pointing at a since-removed tmpdir, could survive into the
next test. Clearing both (`releaseCachedIndexes()` + `_resetRegistryCacheForTests()` in `beforeEach`)
measured 4/8, i.e. no improvement. Reverted; recorded here so the next attempt does not start there.

**What to try next, in order:** (1) give each test a UNIQUE repo name by making the fixture directory
basename unique, which removes name-keyed collision as a possibility rather than trying to clear it;
(2) assert `index_status` inside `beforeEach` so the failure is attributed at setup rather than at the
first `explore` call; (3) check whether `indexFolder`'s watcher or its detached wiki-regen child
mutates the index after the await returns.

## Deferred from the v0.21.0 review (70d3bf1..7866d32, 2026-10-08)

Review: `memory/reviews/2026-10-08-v0-21-0-adr004-stage2.md`. Fixed in the same run: child
timeouts, cache drop on child failure, the write barrier, out-of-process before listen, astro routes
N+1, row-wise push, rankMatches storage-error rethrow, child payload checks, mock fidelity, nest
lifecycle id pairing, a cross-root cap on concurrent index children. What follows was deferred, each with its defer-reason.


## B-SEED-CHUNKS-1 [P1] a seeded chunk generation hides the full symbol embeddings (measured 2026-10-13, Mac) — FIXED 8ef78354 [FIXED 8ef78354 — verified 2026-12-08 against origin/main]
- **Status:** FIXED in 8ef78354. Root cause: the donor `ux-filter-bar-1012` was indexed during `git worktree add` (7 files) and its
  complete-for-that-index set was cloned as a donor. Now a donor must cover half of its own and the target's index, an own
  fragment no longer blocks a clone, and search answers from symbol vectors when the chunks are a fragment.
- **What:** `~/.codesift/070610b3cab3.chunk-index.json` (local/rdesigner = main checkout
  `~/DEV/tgm-survey-platform`, 25,010 files / 461,824 symbols, `embeddings.vec` 1.48 GB) pointed at
  generation `85916.a7db03a5…` with `id_rebase {from: "local/rdesigner@ux-filter-bar-1012:", to: "local/rdesigner:"}`
  — 163 chunks from 7 reporting/frequencies files (524,040 B, md5 0fc3ffeffa026153d5ddb4420e8b9857).
  `handleSemanticQuery` (dist/retrieval/semantic-handlers.js: `resolveChunkIndexPaths` → `loadChunks`;
  the chunk ranking runs whenever `ctx.chunks` exists) uses symbol embeddings only when a repo has NO
  chunks, so every semantic_search on the main checkout answered from those 7 files; with
  `file_pattern=apps/api/src` it returned 0 results.
- **Spread:** the byte-identical generation (same md5) is active in 9 repos — local/rdesigner and the
  worktrees ux-filter-bar-1012 (source), privacy-pr1a, tgm-wt-labfix-conjoint, tgm-wt-acbc-hb-cohort-overflow,
  tgm-wt-methods-lab, tgm-wt-lab-demo-merge, tgm-wt-lane-turf-1, tgm-wt-labfix-maxdiff (all `id_rebase` from
  ux-filter-bar-1012). A full chunk rebuild for the main checkout stopped at 18:33
  (`070610b3cab3.chunk-embeddings.partial.ndjson`, 511 MB) and never became active.
- **Fix:** a chunk seed must not become active when it covers a fraction of the target's files (compare
  the seed's file set with the target's `file_count`; below ~90%, keep using symbol embeddings until the
  target's own chunk build finishes), and the parent checkout must never take a seed FROM a worktree.
  Regression test: target with N symbol-embedded files + a seeded chunk set covering 7 → semantic_search
  with a file_pattern outside those 7 returns symbol hits.
- **Workaround in place:** the main checkout's pointer was renamed to
  `070610b3cab3.chunk-index.json.disabled-20261013-ux-filter-bar-seed` (restore: mv it back).

## B-PRECHECK-BASH-OUTSIDE-REPO precheck-bash blocks grep/rg that searches OUTSIDE the indexed repo (2026-10-18, codesift 0.26.0) — FIXED 7f2fb261 [FIXED 7f2fb261 — verified 2026-12-08 against origin/main]

- **What:** The PreToolUse hook `codesift precheck-bash` refused every grep/rg command while the session's cwd
  was an indexed repo, including `cd ~/DEV && rg -l … .` (a sweep across ~30 sibling repos, most of them not
  indexed) and `grep -rniE … scripts/lib/*.sh`. The message was "Current repo is indexed by CodeSift. Use
  CodeSift MCP tools instead". search_text cannot reach repos that are not indexed, so the agent fell back to a
  python os.walk script. That script did the same search with no guard, ran slower and timed out into the
  background.
- **Fix:** resolve the command's search root (the `cd` target and the path arguments). Block only when the root
  lies inside an indexed repo. Allow when it is a parent of several repos or an unindexed directory, and say
  why in the hint. Regression: `cd ~/DEV && rg -l foo .` passes; `rg foo src/` inside an indexed repo is still
  blocked.
- Source: zuvo-plugin session 2026-10-18 (observed twice).
- [ ] B-mcp-connection-drops-PROCESS-b760f375 subject:mcp-connection-drops — [PROCESS] the CodeSift MCP connection dropped repeatedly in one long session (ECONNRESET, then ECONNREFUSED on 127.0.0.1:7077); its tools vanished until a manual /mcp reconnect | evidence: zuvo-plugin session d92758c6, 2026-10-13..20: 'codesift (ECONNRESET): TypeError dialing http://127.0.0.1:7077…' at start, /mcp 'Reconnected to codesift' twice on 2026-10-15, then 'codesift (ECONNREFUSED)' with all 60 tools removed on 2026-10-16 and 10-18; the precheck hooks kept denying grep/find meanwhile (B-pre-tool-use-BUG-670209c5) | fix: find why the HTTP server on :7077 resets/stops (logs, restarts, memory), add a supervisor or client-side reconnect, and make SessionStart report a dead server | severity: medium | source: drive-by:dup-map | conf: 80 | seen: 1 | ledger: F-b760f375ace3 | 2026-10-20
- [ ] B-auto-prune-CQ-687d55eb src/cli/auto-prune.ts:168 — [CQ] scheduleAutoPrune swallows every runAutoPruneOnce error, so a sweep that fails before spawning leaves no trace | evidence: catch(() => {}) in scheduleAutoPrune; auto-prune.log only receives the CHILD's output, so a failure in the stamp write, openSync or spawn itself is invisible. Raised as CRITICAL by two reviewers in PR #81 round 2 and left out as pre-existing. | fix: Append one line {at, error} to <dataDir>/auto-prune.log in the catch (best-effort, never throws). Test: spawnChild throws, the log has the line. | severity: low | source: drive-by:session-2026-11-03 | conf: 70 | seen: 1 | ledger: F-687d55ebd58c | 2026-11-03 [branch:docs/session-backlog-2026-11-03]
- [ ] B-auto-prune-CQ-cc5ae05b src/cli/auto-prune.ts:162 — [CQ] The auto-prune in-flight flag serialises one scheduler only; two daemons on one data dir can still both sweep | evidence: Stamp read-then-write in runAutoPruneOnce is not atomic across processes. Today one daemon per machine (commands-daemon.ts:194 is the only caller). Rejected in PR #81 review for that reason, recorded in CLAUDE.md. | fix: Only if a second daemon per data dir ever becomes possible: take an O_EXCL lock file next to last-prune.json for the read-stamp-spawn sequence. | severity: low | source: drive-by:session-2026-11-03 | conf: 40 | seen: 1 | ledger: F-cc5ae05ba500 | 2026-11-03 [branch:docs/session-backlog-2026-11-03]

## B-20261129-BOUNDARIES-COMPLEXITY-TIMEOUT-LARGE-APP check_boundaries / analyze_complexity time out at 90 s on a 2,333-file app (2026-11-21) — FIXED 1dc61e9b + 74b3b510 + #139/#149 (600 s budget, partial results) [FIXED 1dc61e9b + 74b3b510 + #139/#149 (600 s budget, partial results) — verified 2026-12-08 against origin/main]
- **What:** during an architecture review of tgm-survey-platform `apps/runner` (2,333 files), `check_boundaries` and `analyze_complexity` with the app as scope hit the 90 s tool timeout and returned nothing; the agent fell back to madge/manual reads.
- **Fix:** stream or paginate results (`token_budget`/`max_files`), or return partial results with a `[truncated]` marker before the timeout instead of failing.
- Source: tgm-survey-platform architecture review 2026-11-21 (Codex lanes).

<!-- 2026-12-08 tgm-survey-platform session: stale ?cwd= in ~/.claude.json -->
- [ ] [MED] `src/cli/setup/mcp.ts|correctness|project-cwd-pins-deleted-worktree` — five Claude Code project entries in `~/.claude.json` (tgm-survey-platform, tgm-survey-tester, QuotasMobi, data-lab, tgm-collect) had the codesift URL pinned to `?cwd=<repo>-worktrees/<branch>`, a linked worktree since deleted, while the entry key was the main checkout. The daemon then logs `ignoring ?cwd=… — no such directory` and every tool without `repo=` fails ("daemon does not know your working directory"); `search_text` with an explicit repo then hit the 8 s cap on a whole-repo scan. Fixed by hand 2026-12-08 (cwd = the entry's own key). Fix: when the project-scoped entry is written from a linked worktree, pin the main checkout (`git rev-parse --git-common-dir`) or the entry key, never the worktree; and in `server.ts` fall back to the client's project root / roots when the declared cwd no longer exists instead of resolving nothing. Add a `codesift doctor` check that lists `?cwd=` values pointing at missing directories.
- [ ] B-conversation-index-tools-BUG-02135c29 src/tools/conversation-index-tools.ts:71 — [BUG] Two project roots with the same directory name share one conversation repo name (conversations/<basename>), so indexing the second replaces the first in the registry and caches and searches of one ca… | evidence: - | fix: - | severity: high | source: user | conf: 88 | seen: 1 | ledger: F-02135c2931e9 | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-conversation-symbol-lookup-BUG-4a063b33 src/tools/conversation-symbol-lookup.ts:57 — [BUG] findConversationsForSymbol with an unknown repo silently searches the current project conversations instead of reporting that the repo was not found | evidence: - | fix: - | severity: medium | source: user | conf: 88 | seen: 1 | ledger: F-4a063b33937b | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-conversation-symbol-lookup-BUG-fa785e5b src/tools/conversation-symbol-lookup.ts:36 — [BUG] findConversationsForSymbol for a name that does not exist searches conversations for the closest fuzzy symbol match instead of the requested name | evidence: - | fix: - | severity: medium | source: user | conf: 82 | seen: 1 | ledger: F-fa785e5b6705 | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-conversation-symbol-lookup-BUG-a70cd72d src/tools/conversation-symbol-lookup.ts:67 — [BUG] findConversationsForSymbol returns session_count of the returned page only (limit 5 gives at most 5), not of all matching sessions | evidence: - | fix: - | severity: low | source: user | conf: 88 | seen: 1 | ledger: F-a70cd72d448b | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-server-helpers-BUG-00ab0010 src/server-helpers.ts:390 — [BUG] H10 (snapshot reminder after 50 calls) never reaches an agent: the 50th call sets h10Emitted before formatResponse builds the hint, and the hint returns null once the flag is set | evidence: - | fix: - | severity: medium | source: user | conf: 90 | seen: 1 | ledger: F-00ab0010c831 | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-response-hints-BUG-e64189e5 src/server-helpers/response-hints.ts:28 — [BUG] Hint counters (H2, H3, H5, H8, H12) are module-level, so in the shared daemon calls of one client trigger or mute hints of another; H19 is already keyed per caller tree | evidence: - | fix: - | severity: medium | source: user | conf: 88 | seen: 1 | ledger: F-e64189e5ccc0 | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-config-BUG-e51d0d2d src/config.ts:90 — [BUG] CODESIFT_MAX_INDEX_CACHE_MB=1e3 gives a 1 MB cache budget instead of 1000 MB because the value is read with parseInt | evidence: - | fix: - | severity: low | source: user | conf: 90 | seen: 1 | ledger: F-e51d0d2dafbc | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-yii3-migration-categories-infrastructure-BUG-7dfa9c9e src/tools/yii3-migration-categories-infrastructure.ts:28 — [BUG] A web controller declared as "extends Controller" is counted as a Yii3 console controller to migrate | evidence: - | fix: - | severity: medium | source: user | conf: 85 | seen: 1 | ledger: F-7dfa9c9e12df | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-yii3-migration-categories-model-view-BUG-b220241f src/tools/yii3-migration-categories-model-view.ts:43 — [BUG] Form models calling ->load(\\Yii::$app->request->post()) with a leading backslash are not counted by the Yii3 form-model category | evidence: - | fix: - | severity: low | source: user | conf: 88 | seen: 1 | ledger: F-b220241fdb62 | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-sql-scan-BUG-4e001a3f src/parser/extractors/sql-scan.ts:8 — [BUG] SQL scanners ignore block comments and $$ bodies, so a ; or ) inside either ends the statement early and truncates the symbol | evidence: - | fix: - | severity: medium | source: user | conf: 80 | seen: 1 | ledger: F-4e001a3f4d2e | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-python-decorators-BUG-e55fb4a4 src/tools/route-tools/python-decorators.ts:83 — [BUG] trace_route misses FastAPI routes registered on APIRouter(prefix="/x"): the prefix is never joined with the decorator path | evidence: - | fix: - | severity: medium | source: user | conf: 88 | seen: 1 | ledger: F-e55fb4a47ccf | 2026-12-25 [branch:docs/backlog-wave2]
- [ ] B-pg-driver-BUG-c27428ad src/tools/pg-driver.ts:42 — [BUG] Any failure while importing pg (a broken install, a missing transitive dependency) is reported as "pg not installed", hiding the real error | evidence: - | fix: - | severity: low | source: user | conf: 85 | seen: 1 | ledger: F-c27428adf5a0 | 2026-12-25 [branch:docs/backlog-wave2]
