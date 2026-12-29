# Review backlog (zuvo:review)

<!-- fingerprint: file|rule|signature -->

<!-- session 2026-09-23..25 — read this install's usage.jsonl (12,763 calls / 14 d) + daemon.err.log.
     Everything here was OBSERVED and MEASURED in that session and deliberately left unfixed; the
     four defects that were fixed shipped in v0.18.1. Numbers are from that window, not estimates. -->




## Aggregate review 4cad382..b39c0e7 (tool-runtime-opt) — deferred findings

## From review 080ae7c..28ba048 (2026-08-04) — index memory + SQLite honesty


## From review f8979e5..d9e424f (2026-08-04) — IndexSummary / ADR-004 stage 2


## From the CQ audit of f8979e5..d9e424f (returned late; 2026-08-04)



## From cross-repo contract refactor (2026-08-10)


## From import graph refactor (2026-08-10)


## From test audit 2026-08-10 — TypeScript constant resolution


## From route tools refactor and test audit (2026-08-10)


## From test audit 2026-08-10 — Nest extension analyzers

The split suite passes 46/46 and the two audit iterations raised focused coverage from 96.19% to 99.77% lines and from 74.12% to 81.97% branches. Q11 remains 0 because the listed parser alternatives are still unexecuted; preserve exact outputs while adding table-driven `.js`, malformed-decorator/class, and zero-limit fixtures.


## From telemetry error triage 2026-08-12 (measurements in CLAUDE.md → "Reading the error telemetry")

Triage rule established: slice `error_rate` by `codesift_ver` AND `day` before believing a tool is
broken. The all-time sum said `find_and_show` was failing at 14.1% (one cut read 69.7%); it has been
at 0/100 since `974f92c` (2026-07-16). These four are what survived that slicing.

  **The first diagnosis filed here was wrong** and is kept as the correction: it blamed npm omitting `optionalDependencies`, then npm 11 vs npm 10. Isolating one variable at a time killed both — same lockfile, same host: `npm ci --ignore-scripts` → 238 packages, transformers present; `npm ci` → 207, absent; identical on npm 10.9.8 and 11.16.0, and `--include=optional` changed nothing. The cause is an install SCRIPT: `onnxruntime-node`'s postinstall finds no `nvcc`, **assumes CUDA 12**, downloads a multi-hundred-MB GPU tarball from GitHub releases, dies on `Error: socket hang up` via an unhandled error event — and npm drops the failed optional package together with `@huggingface/transformers`, which depends on it, then **exits 0**.


<!-- refactor-radar session 2026-09-25 (tgm-access) -->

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

## B-20261129-BOUNDARIES-COMPLEXITY-TIMEOUT-LARGE-APP check_boundaries / analyze_complexity time out at 90 s on a 2,333-file app (2026-11-21) — FIXED 1dc61e9b + 74b3b510 + #139/#149 (600 s budget, partial results) [FIXED 1dc61e9b + 74b3b510 + #139/#149 (600 s budget, partial results) — verified 2026-12-08 against origin/main]
- **What:** during an architecture review of tgm-survey-platform `apps/runner` (2,333 files), `check_boundaries` and `analyze_complexity` with the app as scope hit the 90 s tool timeout and returned nothing; the agent fell back to madge/manual reads.
- **Fix:** stream or paginate results (`token_budget`/`max_files`), or return partial results with a `[truncated]` marker before the timeout instead of failing.
- Source: tgm-survey-platform architecture review 2026-11-21 (Codex lanes).

<!-- 2026-12-08 tgm-survey-platform session: stale ?cwd= in ~/.claude.json -->
