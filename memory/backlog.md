# Review backlog (zuvo:review)

<!-- fingerprint: file|rule|signature -->

<!-- session 2026-09-23..25 — read this install's usage.jsonl (12,763 calls / 14 d) + daemon.err.log.
     Everything here was OBSERVED and MEASURED in that session and deliberately left unfixed; the
     four defects that were fixed shipped in v0.18.1. Numbers are from that window, not estimates. -->
- [ ] [MED] `src/storage/usage-tracker.ts|telemetry|error-class-other-35pct` — `classifyError` resolves **89 of 251 errors (35%) to `other`**, concentrated in the tools with the most errors: `index_folder` 14, `index_file` 14, `search_patterns` 12, `get_file_outline` 12. Since `error: true` discards the message by design, an `other` row is unrecoverable — the class exists precisely so a past error can be diagnosed without it. Recipe: reproduce one failure per tool, then add the missing classes; the taxonomy is a closed set on purpose, so this is an additive change plus the sanitizer allowlist.
- [ ] [MED] `src/tools/plan-turn-tools.ts|adoption|recommendation-follow-through` — over 14 days `plan_turn` ran **40 times, every call carrying recommendations, and a recommended tool appeared in the next three calls only 5 times (12.5%)**. n is too small to call it a defect and the funnel field was added for exactly this question, so the task is measurement: does the agent ignore the recommendations, or does the surface it names not match what the task needs? Recipe: slice by the recommended tool and by whether the tool was reachable in that session (`isToolHiddenForHost`) before concluding anything.
- [ ] [LOW] `src/server-helpers/response-hints.ts|design|h19-memory-cap-repeats` — the once-per-session H19 mute is bounded at 200 repo names (`H19_REPO_MEMORY_CAP`) because the daemon outlives every session; past the cap the hint starts repeating again. Deliberate — repeating is the safe direction versus an unbounded Set keyed by caller-supplied strings — but a session touching more than 200 repos gets the old behaviour back. Recipe: if that turns out to happen, key the mute by session id with an LRU rather than raising the number.
- [ ] [LOW] `release|friction|npm-version-needs-clean-tree` — `npm version patch` refuses on a shared checkout whenever another agent session has uncommitted files (`memory/backlog.md`, `memory/last-ship.json` at the time), which is the normal state of this tree. The release then has to go through `--no-git-tag-version` plus a hand-made commit and tag, which is easy to get subtly wrong (it also must not sweep the other session's files into the release commit). Recipe: make the release path use `--no-git-tag-version` + explicit path staging by default, and document it in the Release section of CLAUDE.md.

<!-- zuvo:ship 2026-09-23 3608aba..HEAD (v0.18.0) — release review deferrals -->
- [ ] [MED] `src/server.ts|test-coverage|stdio-dual-era-integration` — createStdioClientHooks/startStdioTransport (serveStdio factory, envelope identification, front-load on a 2026-07-28 opening, usedModuleServer fallback) have no automated test; verified only by a hand-rolled protocol probe (60→181 tools for a modern Codex opening). Recipe: an integration test that spawns the built server and speaks both eras (the probe script is in the release session). Defer reason: [structural-refactor (multi-file)] — needs a built-dist test harness.
- [ ] [LOW] `src/cli/hooks/{pre-compact,session}.ts|test-coverage|marker-touch-call-sites` — touchCompactionMarker is unit-tested, its two hook call sites are not (both handlers read stdin and exit the process). Defer reason: [NIT].
- [ ] [LOW] `src/tools/symbol-context-tools.ts|dead-code|formatSymbolsCompact-chain` — no tool handler calls formatSymbolsCompact any more (get_symbols renders per symbol for the ledger); only benchmarks/ import it, yet it is still re-exported through register-tool-loaders.ts and deps.ts. Defer reason: [NIT].
- [ ] [LOW] `src/server-helpers.ts|efficiency|cache-bypasses-dedup` — an exact repeat served from the response cache returns the full body again instead of a pointer (lost saving, not a correctness issue). Defer reason: [NIT].

<!-- zuvo:review 2026-08-03 v0.12.0..HEAD — release review deferrals -->
- [ ] [MED] `src/storage/*|convention|two-forTesting-styles` — src/storage/ now has both `resetXForTesting` (index-store.ts, sqlite-index-store.ts) and `_resetXForTests` (shared-embedding-cache.ts, telemetry/anon-id.ts) live at once with no rule distinguishing them. Pick one for the directory and align. Defer reason: [structural-refactor (multi-file)].
- [ ] [LOW] `src/tools/workspace-scope-helper.ts|duplication|storage-fault-guard` — the `catch (err) { if (isIndexStorageError(err)) throw err; return null; }` idiom is implemented twice (also workspace-tools.ts getIndexOrEmpty); the comments already cross-reference each other. Promote getIndexOrEmpty to a shared location and have resolveWorkspaceScope call it. Defer reason: [structural-refactor (multi-file)].
- [ ] [LOW] `src/storage/embedding-store.ts|duplication|index-path-derivation` — two copies of `indexPath.replace(/\.index\.json$/, ...)`, the same shape `sqlitePathFor` was created to remove for the .db case. Pre-existing (predates v0.12.0). Recipe: `embeddingPathsFor(indexPath)` returning both. Defer reason: [structural-refactor (multi-file)].
- [ ] [MED] `farm|mirror|no-git-dir` — the farm mirrors the working tree without `.git`, so any test shelling out to git fails on an environment gap. Worked around in this repo by skipping (see `docs/runbook/farm-and-ci.md` 2.4); the real fix is mirroring `.git`, which also restores coverage instead of dropping it.

<!-- zuvo:ship 2026-08-03 v0.13.0 — carried pre-existing flake -->

<!-- zuvo:ship 2026-08-03 v0.13.0 — daemon adversarial residuals -->

<!-- zuvo:review 2026-08-02 27fffbc..HEAD — SQLite index migration -->

<!-- zuvo:review 2026-07-11 — 25 commits across 11 refactor branches -->
- [ ] [MED] `src/tools/pg-introspection.ts|CQ11|driver-lifecycle-split` — extract driver discovery/loading from connection and catalog-query lifecycle; characterize loader failure and cleanup. Defer reason: [structural-refactor (multi-file)].
- [ ] [MED] `src/tools/conversation-search-tools.ts|CQ11|search-fusion-symbol-split` — extract result fusion/loading and symbol lookup behind the existing facade while preserving cache identity. Defer reason: [structural-refactor (multi-file)].
- [ ] [MED] `src/server-helpers/response-hints.ts|CQ11|hint-rule-table` — split `buildResponseHint` into ordered per-hint detectors plus a rule table with first-match tests. Defer reason: [structural-refactor (multi-file)].
- [ ] [MED] `src/tools/kotlin-tools.ts|CQ6|unbounded-result-arrays` — add shared `max_results`/`truncated` handling across extension, KMP, and sealed-hierarchy capabilities plus registration schemas and large-index tests. Defer reason: [structural-refactor (multi-file)].
- [ ] **B-review-incomplete-2026-07-10** — rerun `zuvo:review d453ab3..209c975` after external providers are authenticated/reachable; three `--multi` attempts returned zero valid adversarial reviews, so no content-keyed artifact or `reviewed/*` tags were created.

<!-- zuvo:review 2026-05-05 ae96065^..ae96065 — consolidated fixes (Hono mounts, extractors, tools, CLI) -->
- [ ] **R-9** `commands.ts|UX|git-hooks-flag-precedence` — document `--no-git-hooks` always-wins precedence [nit, cross-provider]
- [ ] **R-10** `hono.ts|observability|replay-error-context-lost` — capture `String(err)` once into skip_reasons [nit, cross-provider INFO]

<!-- Pre-existing items (now [x]) shipped in this commit per review evidence: -->

<!-- zuvo:review 2026-05-05 713a4a8..05805db astro-helpers + astro-middleware -->
- [ ] `typescript.ts|contract|enum-symbol-cardinality` — document 1+N symbols per enum for index consumers (R-4)

- [ ] `typescript-constants-tools.ts|coverage|path-alias` — resolve or document tsconfig path imports
- [ ] `typescript.ts|heuristic|react-component-suffix` — tighten ECS-style false positives on `*.Component` vs preserve permissive DX (R-2)
- [ ] `typescript.ts|coverage|signature-heritage-edge` — asserts/predicate returns; arrow param shape; mixin extends call_expression (R-3) [below-threshold cross-review]
- [ ] `_helpers.ts|hardening|stale-message-sanitize` — cap length strip control chars if metadata untrusted (R-5) [nit cross-review]

<!-- zuvo:review 2026-05-05 9e3be29^..9e3be29 react Tier 6 — 9 patterns + severity migration -->
- [ ] `pattern-tools.ts|accuracy|error-boundary-incomplete-description` — claim "React requires both" lifecycles is inaccurate; `cDC + setState` is valid (R-2) [superseded][cross-review]
- [ ] `pattern-tools.ts|precision|rsc-deep-pascalcase-critical` — open-ended `[A-Z]\w*` constructor at severity=critical flags `new Error()`/`new URL()`; denylist + downgrade unknowns (R-3) [superseded][cross-review]
- [ ] `pattern-tools.test.ts|coverage|severity-migration-hardcoded` — derive React-pattern list at runtime so Tier 5 + future tiers can't skip severity gate (R-4) [superseded][cross-review]
- [ ] `pattern-tools.ts|nit|stale-closure-toggle-handler-scope` — `setOpen(!open)` flagged universally; scope to async/effect closures (R-5) [superseded][nit cross-review]
- [ ] `pattern-tools.ts|nit|context-provider-via-variable-ASI` — requires `;` between literal and JSX; loosen to `[;\n]` (R-6) [superseded][nit cross-review]
- [ ] `pattern-tools.ts|nit|react-lazy-prefix-tempered` — `^((?!Suspense)[\s\S])*` fragile on minified files; two-pass indexOf alternative (R-7) [superseded][nit cross-review]
<!-- NOTE: All 7 entries in this block reference Tier 6 code that ae96065 reverted at HEAD — superseded, not actionable until Tier 6 is re-introduced on another branch. -->

- [ ] [LOW] safetensors-loader: adversarial WARNINGs deferred (iter-3, 0 critical): big-endian byte-swap support (currently hard-throw), isValidMeta name implies boolean (rename parseTensorMeta), 100MB header cap as explicit DoS doc. Source: zuvo/context/adversarial-task-1.txt 2026-06-12.
- [ ] [LOW] hf-hub-download: adversarial WARNINGs deferred (final iter, post-cap): no checksum/ETag verification of downloaded model files; hardcoded HF base URL not overridable for mirrors; inflight dedup shares stale rejection within one microtask. Source: zuvo/context/adversarial-task-2.txt 2026-06-12.
- [ ] [MED] static-embedding/tokenize: deferred adversarial findings — custom tokenizer approximates (not replicates) HF unigram pipeline the potion matrix was trained with (validate retrieval quality vs real model before flipping default); model2vec-tokenize.ts ~117 exec lines (>100 util cap); event-loop yield for very large texts batches. Source: zuvo/context/adversarial-task-3.txt 2026-06-12. [POST-CAP: DEFERRED]
- [ ] [MED] indexFolder: 364-line function (CQ11 advisory) — extract resolveSnapshotReuse helper; serial stat+sha in mtime loop could batch (CQ17); snapshot slightly stale if watcher saveIncremental lands between saveIndex and saveHashSnapshot (next cold run rebuilds — accepted). Source: T6 quality review + adversarial 2026-06-12. [POST-CAP noted]
- [ ] [LOW] group-registry: adversarial iter-2 disposition — read-only getGroup/listGroups mask IO failures by design (warn + empty; mutations throw); revisit if groups become multi-writer. Source: adversarial-task-11. [POST-CAP: DEFERRED]
- [ ] [LOW] cross-repo-outbound-lexer: adversarial WARNINGs deferred (single-agent fallback, 0 critical) — non-/path absolute URLs, exotic call forms (got.extend, ky), and lexer perf on huge minified files. Source: zuvo/context/adversarial-task-12-13.txt 2026-06-12. [POST-CAP: DEFERRED]
- [ ] [LOW] cross-repo group orchestration: adversarial WARNINGs deferred (T15 iter3, 0 crit) — defaultRepoResolver path lacks unit tests (real getCodeIndex; covered only by T16 smoke); consumers_of_path scans all group repos each call (no cache); framework detect samples first 200 symbols (may miss endpoints in large repos). Source: adversarial-task-15. [POST-CAP: DEFERRED]

<!-- zuvo:review 2026-06-13 2a6e4f0..ab615b2 — aggregate cross-task review of the 16-commit 4-feature plan (fixes committed 78843ec) -->
- [ ] [LOW] `hf-hub-download.ts|structure|over-100-exec-lines` — ~127 exec lines vs 100 util cap (STRUCT-1); extract downloadToCache + inflight map into hf-hub-download-inner.ts or fold into hf-download-stream.ts. Source: Structure auditor.
- [ ] [LOW] `hash-snapshot.ts|deadcode|deleteHashSnapshot-unused` — exported but only test-used; invalidateCache does a bare unlink(snapshotPath) inline — route it through deleteHashSnapshot to dedup + get ENOENT-swallow (STRUCT-6). Source: Structure auditor.
- [ ] [NIT] util over-exports — `HOST_IS_LE`/`destroyAndWait` (safetensors-loader/hf-download-stream) + `READ_INACTIVITY_MS`/`MAX_ZERO_READS`: underscore-prefix or @internal per project convention; destroyAndWait can be fully unexported (STRUCT-7). Source: Structure auditor.
- [ ] [NIT] `cross-repo-outbound-lexer.ts|encapsulation|export-OutboundCallee-UrlLiteral` — un-export the two internal types (STRUCT-9). DEFERRED: both are referenced by the exported LexerOutboundCall, so un-exporting risks a TS4023 declaration-emit break under the package's `--declaration` — verify build before applying. Source: Structure auditor + post-fix judgment.
- [ ] [NIT] `register-tools.ts|consistency|inline-import-type` — introspectOpts uses an inline `import("./tools/...").IntrospectPgOptions` annotation, inconsistent with sibling handlers; drop the annotation (inferred from introspectPgSchema) (STRUCT-10). Source: Structure auditor.
- [ ] [MED] `cross-repo-contract-tools.ts|CQ6|consumer-scan-no-file-cap` — scanFiles has no per-repo file-count cap; a 50k-file monorepo reads every .ts in batches of 16 (concurrency bounds latency, not memory). Add MAX_SCAN_FILES_PER_REPO (~2000) + truncation warning (CQ-2). Source: CQ auditor.
- [ ] [LOW] `cross-repo-contract-tools.ts|CQ17|sequential-repo-resolve` — collectGroupData awaits resolver(repo) one at a time across up to 20 repos; parallelize with bounded concurrency (p-limit 4) — resolvers are independent (CQ-3). Source: CQ auditor.
- [ ] [NIT] `cross-repo-outbound-lexer.ts|CQ3|nested-backtick-in-interp` — readTemplateContent tracks "/' inside `${}` but not a nested template literal's backtick; `` `/api/${`${id}`}` `` corrupts raw → false-negative dropped fetch (CQ-4). Source: CQ auditor.
- [ ] [LOW] `index-tools.ts|behavior|snapshot-watcher-cold-start-tax` — saveIncremental (watcher edits) bumps updated_at but not the snapshot; next cold start's staleness guard discards it → full re-parse (BEHAV-4). Correct-and-safe by design; revisit only if cold-start cost matters. Source: Behavior auditor.
- [ ] [NIT] `pg-introspection.ts:294,318|deadcode|redactError-return-discarded` — redactError() is pure; its return value is discarded at both catch sites. Leftover from 8320176, which replaced substring classification (`message.includes("timed out")`) with identity comparison (`err === timeoutError`). Two-line delete. Source: Behavior auditor + CQ auditor (independent). (B-1)
- [ ] [NIT] `sql-parens.ts:57|cleanup|orphaned-section-header` — file ends on `// ── Byte-precise end finding ─` whose code moved to sql-end-scanner.ts in the same commit (be9973b). One-line delete. Source: Structure auditor. (B-2)
- [ ] [LOW] `pg-introspection.ts:330|observability|cleanup-deadline-silent` — on timeout, settleCleanup races closeClient() against a 100ms deadline; if client.end() hangs longer the call returns while the socket may still be open. Deliberate tradeoff (the alternative is the unbounded hang the timeout exists to prevent), not a defect — but the deadline winning should surface a cleanup-failure metric rather than passing silently. Adversarial confirmed no double-end (WeakMap dedupe) and no unhandled rejection from the losing Promise.race branch. Source: adversarial pass 4 (codex-5.3). (B-3)
- [ ] [MED] `sql-end-scanner.ts:2-57 + sql-parens.ts:1-55|duplication|four-quote-aware-scanners` — both files independently implement the same "walk chars, track inString/stringQuote with doubled-quote escaping" state machine (4 near-identical loops); the end-scanner pair also tracks `--` comments, the parens pair does not. Recipe: extract one `scanQuoted(source, start, onChar)`; keep the comment-aware variant as the superset and have non-comment-aware paths opt out explicitly. DEFER-REASON: [structural-refactor (multi-file)] — zuvo:refactor territory. Source: Structure auditor (STRUCT-1, conf 60). (B-4)
- [ ] [LOW] `tests/tools/yii3-migration-audit.test.ts|Q17|snapshot-is-implementation-echo` — the new "characterizes the complete category catalog" test asserts toMatchSnapshot() against a .snap generated from the current implementation's own output, so it proves "still equals what the code emitted the day it was written", not "still correct". Hard-code by_severity/decision_signal/php_version_required instead. Source: CQ auditor. (B-7)
- [ ] [LOW] `tests/integration/tools.test.ts|Q15|loose-predicates-on-L1-L2-L3` — new assembleContext assertions use toBeGreaterThan(0)/.some()/.every() and would pass on a wrong symbol/file set. Backstopped by context-levels.test.ts (exact toEqual), so not blocking; tighten if it ever becomes sole coverage. Source: CQ auditor. (B-8)


## Aggregate review 4cad382..b39c0e7 (tool-runtime-opt) — deferred findings
- [ ] B-1 [structural-refactor (multi-file)] Extract `src/register-tools/repo-version.ts` — runtime.ts:56 is ~460 LOC owning registry parse + fs stat + cache keying + registration. Collapse the twin registry loaders (CC 13 / 11) into one mtime-keyed loader returning both maps. Target: runtime.ts ~220 LOC, no node:fs import.
- [ ] B-2 [structural-refactor (multi-file)] Move `src/register-tool-groups/handler-wrappers.ts` → `src/utils/` — zero-import pure utility in a tool-definition-group dir; 7th `withTimeout` in the tree. Ties into existing R-9 (memory/reviews/2026-04-11-25dd3e6-six-new-tools.md:96).
- [ ] B-3 [structural-refactor (multi-file)] Config sprawl: runtime.ts:72 reads process.env directly; add `toolTimeoutMs` to Config (src/config.ts:6) so the boundary owns the clamp. Also route server-helpers.ts:14 REGISTRY_PATH through loadConfig().registryPath (it ignores CODESIFT_DATA_DIR while runtime.ts honors it). Dangerous consequence already neutralised by the R-4 fix; remaining issue is DRY/testability.
- [ ] B-6 [structural-refactor (multi-file)] Outer cache: LRU cap but no TTL sweep — 8 tools x 128 entries x ~105KB = ~107MB worst-case retention in a long-lived daemon. (runtime.ts:68)
- [ ] B-7 [NIT] `withCache` maxEntries LRU eviction has no test (hit/miss/coalesce/reject covered). (handler-wrappers.ts:98)
- [ ] B-9 [pre-existing] buildResponseHint (server-helpers.ts:323) cyclomatic complexity 55; server-helpers.ts has no dedicated test file and is a churn hotspot (309000).

## From review 080ae7c..28ba048 (2026-08-04) — index memory + SQLite honesty

  `resolveSearchHit` (`src/tools/symbol-tools.ts:234`) falls back to the BM25 hit for a colliding id,
  the response says nothing — the same silence `lossy_migration` was added to remove one layer down.
  Recipe: (1) return the collision group from `resolveSearchHit`, (2) thread `ambiguous_id: true` +
  candidate summaries through both tool registrations for `find_and_show` and `get_context_bundle`,
  (3) make the field unconditional, never conditional-on-ambiguity (a conditional shape was the
  earlier BEHAV-class bug in this same file).
- [ ] **B-14 [NIT]** `src/storage/sqlite/accessors.ts:136,163` — `saveIncrementalSqlite` and `removeFileFromIndexSqlite` read `meta.repo` to decide "does an index exist" BEFORE `BEGIN`, so the decision is made outside the transaction it guards — the same check-then-act shape `importLegacyIndexIfEmpty` uses `BEGIN IMMEDIATE` to avoid. Benign TODAY because nothing clears `meta.repo` concurrently, which is why it was left rather than folded into a remediation commit: moving it inside the transaction changes locking on the hottest write path (the postindex hook, one process per edited file) and deserves its own measurement. Source: blind CQ auditor on the B-2 split.
- [ ] **B-3 [NIT]** `indexCacheMemBudgetBytes` (`src/config.ts:76`) duplicates
  `embeddingMemBudgetBytes` (`:53`) — same env-parse + RAM-tier shape. Extract
  `ramTieredBudgetBytes(envVar, tiers)` when a third budget function appears.
  no eslint/biome/oxlint config. Fails CQ40 on every TS file independent of any diff.
  `BEGIN IMMEDIATE` and never re-checks under the lock, so two processes can both run the v1->v2
  migration. Harmless (v2 has no PRIMARY KEY, so the second pass is a redundant copy) but wasteful.

## From review f8979e5..d9e424f (2026-08-04) — IndexSummary / ADR-004 stage 2

- [ ] **B-7 [NIT, pre-existing]** `EXTRACTOR_VERSIONS` (`src/tools/index-shared.ts`) has no entries
  for go, rust, markdown, sql, prisma, swift, dart despite extractors existing for several. This is
  what made R-1's trigger condition reachable.
- [ ] **B-8 [NIT]** `loadIndexSummarySqlite` reads the whole `files` table in one `.all()` with no
  `setImmediate` yield, unlike `readTablePaged`. Harmless while `files` stays orders of magnitude
  smaller than `symbols`; revisit if that stops holding.
  `files`, and the cache-hit call site is outside `getIndexSummary`'s try/catch. Unreachable via the
  typed path, undefended nonetheless.

## From the CQ audit of f8979e5..d9e424f (returned late; 2026-08-04)

  same ~10-line meta-extras block (extractor_version / workspaces / lossy_migration: JSON-parse,
  null-check, assign). Recipe: extract
  `parseIndexMetaExtras(meta: (k: string) => string | undefined): Pick<IndexSummary,
  "extractor_version" | "workspaces" | "lossy_migration">` in `sqlite-index-store.ts` and call it
  from both readers. Deferred rather than done inline: it edits the hot full-load path for a
  maintainability win, which is not a trade to make in the same commit as a correctness fix.
  cache, so a repo whose only traffic is `index_status` re-opens a connection every call while its
  `getCodeIndex` sibling is cached. Either add a lightweight summary cache keyed the same way, or
  state the asymmetry in the doc comment — currently it is neither.
  ("731L") are stale after this diff: `sqlite-index-store.ts` is ~1100L and `index-store.ts` ~806L.

  the string `"laravel", "symfony", "yii2"` and calls it Yii2 detection. Biome caught it: the test
  imported `detectStack` and never called it. Renamed to what it actually checks; a real test needs
  a temp dir with a `composer.json` requiring `yiisoft/yii2`, run through `detectStack`.

## From cross-repo contract refactor (2026-08-10)


## From import graph refactor (2026-08-10)


## From test audit 2026-08-10 — TypeScript constant resolution

- [ ] **B-21 [MEDIUM, Test]** `constant-resolution-tools.test.ts|Q11|defensive-branches` — the suite now passes 23/23 with 92.1% line and 75.55% branch coverage across the split TypeScript resolver, but defensive AST/import-context branches remain uncovered, so critical gate Q11 stays at 0 after the two-iteration test-quality cap. Residual anchors: `src/tools/typescript-constants/file-context.ts:47-50,75-86,126-155`, `src/tools/typescript-constants/symbol-resolver.ts:29-31,156-161`, and `src/tools/typescript-constants/value-evaluator.ts:173-203,273-315,397-417`. Continue with malformed import/export AST fixtures and non-ENOENT read failures; do not weaken exact result/reason assertions. File: `tests/tools/constant-resolution-tools.test.ts:1`. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.

## From route tools refactor and test audit (2026-08-10)

- [ ] **B-24 [MEDIUM, Test]** `route-tools.test.ts|Q8-Q11|framework-edge-inventory` — the 39-test suite has exact positive assertions but no exhaustive negative/error inventory for every framework scanner; targeted branch coverage remains 73.30%. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-25 [MEDIUM, Test]** `route-tools-python.test.ts|Q8-Q11|decorator-edge-inventory` — Python decorator parsing lacks a complete branch-to-test inventory for malformed, stacked, and ambiguous decorators. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-26 [MEDIUM, Test]** `route-formatter.test.ts|Q8-Q11|malformed-render-inputs` — formatter coverage lacks exhaustive empty and malformed route/call-chain inputs. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-27 [MEDIUM, Test]** `tools.test.ts|Q8-Q11|route-integration-errors` — the route integration section covers the happy path but not a complete set of index, filesystem, and parser failures. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-39 [MEDIUM, correctness]** `handler-discovery.ts|ADV|cross-framework-merge` — running all scanners and merging results can misclassify files containing overlapping framework syntax. Source: `zuvo:refactor` adversarial review. Seen: 1. Added: 2026-08-10.

## From test audit 2026-08-10 — Nest extension analyzers

The split suite passes 46/46 and the two audit iterations raised focused coverage from 96.19% to 99.77% lines and from 74.12% to 81.97% branches. Q11 remains 0 because the listed parser alternatives are still unexecuted; preserve exact outputs while adding table-driven `.js`, malformed-decorator/class, and zero-limit fixtures.

- [ ] **B-53 [MEDIUM, Test]** `nest-ext-graphql.test.ts|Q11|parser-fallback-branches` — cover `.js` resolver selection, the per-file pre-limit exit, and operation decorators outside a resolver class. File: `tests/tools/nest-ext-graphql.test.ts:1`. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-54 [MEDIUM, Test]** `nest-ext-websocket.test.ts|Q11|parser-fallback-branches` — cover `.js` gateway selection, a gateway decorator without a following class, and ignored commented handlers. File: `tests/tools/nest-ext-websocket.test.ts:1`. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-55 [MEDIUM, Test]** `nest-ext-schedule.test.ts|Q11|parser-fallback-branches` — cover `.js` candidates, quick-filter exits, ownerless decorators, and fallback dedup alternatives. File: `tests/tools/nest-ext-schedule.test.ts:1`. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-56 [MEDIUM, Test]** `nest-ext-typeorm.test.ts|Q11|parser-fallback-branches` — cover `.js` entity selection and an entity decorator without a following class. File: `tests/tools/nest-ext-typeorm.test.ts:1`. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-57 [MEDIUM, Test]** `nest-ext-microservice.test.ts|Q11|parser-fallback-branches` — cover `.js` controllers, the no-pattern fast path, missing handlers, and the ownerless-controller fallback. File: `tests/tools/nest-ext-microservice.test.ts:1`. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-58 [MEDIUM, Test]** `nest-ext-queue.test.ts|Q11|parser-fallback-branches` — cover `.js`/fast-path filters, ownerless decorators, and default queue/job-name fallbacks. File: `tests/tools/nest-ext-queue.test.ts:1`. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-59 [MEDIUM, Test]** `nest-ext-scope.test.ts|Q11|parser-fallback-branches` — cover `.js` candidates, no-`Injectable` and no-owner fast paths, and reverse-graph set reuse. File: `tests/tools/nest-ext-scope.test.ts:1`. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.
- [ ] **B-60 [MEDIUM, Test]** `nest-ext-openapi.test.ts|Q11|parser-fallback-branches` — cover `.js`/spec filters, empty schema classes, optional decorator metadata, and route/security/parameter fallbacks. File: `tests/tools/nest-ext-openapi.test.ts:1`. Source: `zuvo:test-audit`. Seen: 1. Added: 2026-08-10.

## From telemetry error triage 2026-08-12 (measurements in CLAUDE.md → "Reading the error telemetry")

Triage rule established: slice `error_rate` by `codesift_ver` AND `day` before believing a tool is
broken. The all-time sum said `find_and_show` was failing at 14.1% (one cut read 69.7%); it has been
at 0/100 since `974f92c` (2026-07-16). These four are what survived that slicing.

  **The first diagnosis filed here was wrong** and is kept as the correction: it blamed npm omitting `optionalDependencies`, then npm 11 vs npm 10. Isolating one variable at a time killed both — same lockfile, same host: `npm ci --ignore-scripts` → 238 packages, transformers present; `npm ci` → 207, absent; identical on npm 10.9.8 and 11.16.0, and `--include=optional` changed nothing. The cause is an install SCRIPT: `onnxruntime-node`'s postinstall finds no `nvcc`, **assumes CUDA 12**, downloads a multi-hundred-MB GPU tarball from GitHub releases, dies on `Error: socket hang up` via an unhandled error event — and npm drops the failed optional package together with `@huggingface/transformers`, which depends on it, then **exits 0**.


<!-- refactor-radar session 2026-09-25 (tgm-access) -->
- [ ] [MED] `src/tools/index-folder + audit-scan|timeout|no-progress-on-worktree` — On a linked worktree of zuvo-plugin (1,029 files) `index_folder` ran past the host's 300 s MCP idle timeout twice without a progress event (also with `include_paths` scoped to 2 directories), and `audit_scan` scoped to 4 test files (`checks=CQ8,CQ13,CQ14`) timed out twice the same way; per-file `index_file` worked (28–42 s each). Long operations need progress notifications or a background job id, otherwise the host aborts them and skills lose their mandatory tools. Source: zuvo:test-audit Validity Gate. Seen: 1. Added: 2026-09-25.
- [ ] [MED] `src/tools/index-folder|timeout|worktree-index-times-out` — `index_folder(path=<linked worktree>, include_paths=["apps/api/**"], watch=false)` returned only the MCP client error "The operation timed out" — no partial index, no progress, no hint whether the daemon kept working. Together with the include_paths entry above this leaves the documented H19 remedy ("index_folder the worktree once") unusable on tgm-sized trees. Recipe: return immediately with a job id / progress handle for large folders, or report the file count it is about to index and refuse above the client timeout budget with a message naming the narrowing option that actually works.
- [ ] [LOW] `src/server.ts|availability|partial-tool-surface-drop` — mid-session the client reported 28 `mcp__codesift__*` tools as "no longer available (their MCP server disconnected)" while the rest of the surface (search_text, index_folder, find_references…) stayed callable. A partial drop looks like neither a crash nor a healthy server. Unverified whether this was a daemon restart racing a lazy tool surface or a client-side artifact. Recipe: correlate with the daemon boot trace / OOM entries for 2026-09-27 ~11:40Z before acting.

## Findings carried from the v0.19.0 ship review (2026-09-28)

Six providers (cursor-agent, codex-5.3, byteplus-3, claude, kimi, muse) produced 16 CRITICAL records
over `v0.18.1..3cf4330`. Four were real and fixed in-run; these are the ones deliberately NOT fixed,
with the reason.

- **Conversation change detection is mtime-only.** A file rewritten with a preserved or
  same-granularity mtime is missed. A proper fix compares SIZE as well, which needs a stored size on
  `FileEntry` — a schema decision, not a patch. Low likelihood for append-only JSONL logs written by
  the editor, which move the mtime on every append. (`src/tools/conversation-index-tools.ts`)
- **`prune` may checkpoint a WAL whose database another process has open.** `PRAGMA
  wal_checkpoint(TRUNCATE)` on a busy database is refused rather than destructive, and the call is
  wrapped, so the log is left exactly as it was — but it can briefly contend for the write lock.
  Bounded and non-destructive; worth revisiting if prune ever runs while indexing does.
  (`src/cli/commands-maintenance.ts`)
- **The code index and its BM25 file are linked by a mutable `updated_at`, non-atomically.** If a
  write lands between reading the value back and stamping the header, the header is stale and the next
  search rejects the file and rebuilds. Costs a rebuild, never a wrong answer — the staleness check is
  what protects correctness. (`src/tools/conversation-index-tools.ts`)
- **`DEAD_PID` in two test files is captured once at module load.** If the OS recycled that pid mid-run
  the liveness assertions would invert. Test-only flake risk, vanishingly unlikely within one run on a
  monotonic pid allocator. (`tests/storage/orphan-temp-of-live-repo.test.ts`, `tests/cli/prune.test.ts`)

Recorded as false positives, with the reason, so they are not re-litigated:
`cleanupOrphanTempFiles(path)` takes the TARGET path and derives the directory itself (that is its
signature at every call site); the "unbounded peak during `Promise.all`" finding quotes the comment's
description of the PRE-fix behaviour, which the bounded worker pool replaced (measured peak
1,191 MB); a partially-failed incremental pass self-heals, because the unwritten file keeps its old
recorded mtime and is reprocessed next run; `appendSharedCache` is synchronous, so the seed helper has
nothing to await; and the conversation tests use a unique repo name per tmpdir, so module state cannot
leak between them.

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
- **B-STRUCT-2 `incrementalConversationUpdate` is 149 lines and its file went 200L to 528L**
  (`src/tools/conversation-index-tools.ts:238`). The file-size violation was created entirely by this
  release. Recipe: move `conversationsUnchanged`, `incrementalConversationUpdate` and
  `CONVERSATION_AMEND_MAX_SHARE` into a new `src/tools/conversation-incremental.ts` imported by
  `indexConversations` — the same split `storage/index-json-mutations.ts` already is from
  `index-store.ts`. That alone brings the file back under 300L.

Coverage gaps the CQ audit named. The first is CLOSED in this release
(`tests/server/health-cache-report.test.ts` covers `cache-report.ts`, the `/health` caches block and
the opt-out); the rest are open:

- **B-COV-2** no test asserts `CONVERSATION_SEARCH_CONCURRENCY` actually bounds in-flight searches —
  the fan-out's correctness is covered, its boundedness is not. Instrument `searchOne` and assert
  peak concurrency at or below the configured value.
- **B-COV-3** `MAX_EMBEDDING_ENTRIES = 64` in `conversation-cache.ts` has no eviction test (seed 65+).
- **B-COV-4** `saveEdgeCache`'s new `cleanupOrphanTempFiles` call is untested at the integration
  point; only the primitive is tested standalone.
- **B-CQ14-1** `evictBM25OverBudget` (`index-tools/state.ts`) and `evictOverBudget`
  (`conversation-cache.ts`) are near-identical LRU policy, just under the duplication threshold. A
  shared `evictLRUOverBudget(map, budget, pinned, onEvict?)` would close it. The two already share
  their *pricing* functions after this release; this is the second-order duplication of the *policy*.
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

- **B-0210-1 [structural-refactor (multi-file)] one `SymbolQuery` predicate.** `applySymbolQuery`
  (storage/index-store.ts) and `filterCachedSymbols` (tools/index-tools/registry.ts) are line-for-line
  twins, and registry.ts still says they must not share — narrow-reads.ts now imports from storage, so
  that reason is gone. Recipe: move the predicate into storage/narrow-filters.ts next to
  `filterByFiles`; make both call sites use it; keep the SQL `buildPredicate` as the only other
  statement of the rule and let the backend-parity tests guard the pair.
- **B-0210-2 [structural-refactor (multi-file)] one test helper.** tests/helpers/index-accessors-from-fixture.ts
  (24 suites) and tests/helpers/narrow-index-mock.ts (32 suites) implement the same contract with
  different summary-count and option-forwarding behaviour. Recipe: keep the fixture helper (it forwards
  options), port the mock's callers to it, delete the mock.
- **B-0210-3 [structural-refactor (multi-file)] child-run orchestration out of folder-indexer.ts.**
  It grew 639 → 810 lines (`indexFolder` is 534). Recipe: move `childRunsByKey`,
  `childRunTailByRoot`, `indexFolderInChild`, `adoptChildIndex` into out-of-process.ts (or a sibling
  `child-runs.ts`), leaving `indexFolder` one `if (shouldIndexOutOfProcess()) return …` call.
- **B-0210-4 [structural-refactor (multi-file)] resolve the repo once per tool call.** Every narrow
  read calls `resolveRegisteredRepoMeta`, which reads and parses registry.json (~1,500 repos here).
  Tools that read per parent/file in a loop (yii-modules, php-god-model, php-active-record,
  php-view, yii-console, django-view-security, nest-lifecycle, sql-orphan-table) pay it N times.
  Recipe: an accessor variant taking the resolved meta, or a batched `parent IN (…)` read like
  `findRepoSymbolsInFiles`; measure on a 1,000-controller fixture before and after.
- **B-0210-6 [NIT] dead `resolveHonoEntryFile` / `resolveSymbolPosition`.** Both are now reference
  implementations their tests pin (and `positionOfSymbol`'s column logic is covered through the
  latter). Fold the tests onto the live functions, then delete.
- **B-0210-7 [NIT] chunked `limit`/order in `streamSymbolsSqlite` / `findSymbolsSqlite` for >900 ids.**
  No caller passes that many ids with a limit today; the cached and DB paths would disagree if one did.
- **B-0210-8 [NIT] test depth.** The new parity tests use fixtures under one stream page, so
  multi-page early-stop, the 200-symbol framework sample boundary and the stale-index → not-found
  invariant are untested; `index-out-of-process` has no crash/no-marker/bad-request child case.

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
- [ ] B-annotations-BUG-ed20d5ff src/register-tools/annotations.ts:103 — [BUG] semantic_search, codebase_retrieval and index_folder report openWorldHint=false although they send repository code to Voyage/OpenAI when that embedding provider is configured | evidence: annotations.ts puts semantic_search/codebase_retrieval in LOCAL_READ_TOOLS and index_folder at REPEATABLE_WRITE (closed world); src/search/semantic.ts:273 POSTs to api.voyageai.com, :295 to api.openai.com. Missed in the 0.26.4 classification (PR #80), which marked only the PyPI/OSV/pg/clone/POST tools open world. | fix: Mark every tool that can call the embedding provider (semantic_search, codebase_retrieval, index_folder, index_file, index_repo; check plan_turn's semantic signal) openWorldHint=true, or set it at registration from the configured provider (local/ollama = closed). Pin the list in tests/tools/registe… | severity: medium | source: drive-by:session-2026-11-03 | conf: 85 | seen: 1 | ledger: F-ed20d5ffd31e | 2026-11-03 [branch:docs/session-backlog-2026-11-03]
- [ ] B-mcp-annotations-client-use-PROCESS-a5ddf46b subject:mcp-annotations-client-use — [PROCESS] Nobody checked whether Claude Code or Codex act on the MCP annotations shipped in 0.26.4 | evidence: PR #80 added readOnlyHint/destructiveHint/idempotentHint/openWorldHint to all tools and tests that they reach tools/list; whether any client uses them (permission prompts, parallel read-only calls, a destructive warning) was assumed, not measured. | fix: Check each client once: Claude Code permission prompt for rename_symbol vs search_text, Codex approval mode, parallel calls; write the result in CLAUDE.md next to the annotations section. If no client uses them, they stay documentation, and the classification needs less care. | severity: low | source: drive-by:session-2026-11-03 | conf: 60 | seen: 1 | ledger: F-a5ddf46bcd0a | 2026-11-03 [branch:docs/session-backlog-2026-11-03]
- [ ] B-auto-prune-CQ-687d55eb src/cli/auto-prune.ts:168 — [CQ] scheduleAutoPrune swallows every runAutoPruneOnce error, so a sweep that fails before spawning leaves no trace | evidence: catch(() => {}) in scheduleAutoPrune; auto-prune.log only receives the CHILD's output, so a failure in the stamp write, openSync or spawn itself is invisible. Raised as CRITICAL by two reviewers in PR #81 round 2 and left out as pre-existing. | fix: Append one line {at, error} to <dataDir>/auto-prune.log in the catch (best-effort, never throws). Test: spawnChild throws, the log has the line. | severity: low | source: drive-by:session-2026-11-03 | conf: 70 | seen: 1 | ledger: F-687d55ebd58c | 2026-11-03 [branch:docs/session-backlog-2026-11-03]
- [ ] B-auto-prune-CQ-cc5ae05b src/cli/auto-prune.ts:162 — [CQ] The auto-prune in-flight flag serialises one scheduler only; two daemons on one data dir can still both sweep | evidence: Stamp read-then-write in runAutoPruneOnce is not atomic across processes. Today one daemon per machine (commands-daemon.ts:194 is the only caller). Rejected in PR #81 review for that reason, recorded in CLAUDE.md. | fix: Only if a second daemon per data dir ever becomes possible: take an O_EXCL lock file next to last-prune.json for the read-stamp-spawn sequence. | severity: low | source: drive-by:session-2026-11-03 | conf: 40 | seen: 1 | ledger: F-cc5ae05ba500 | 2026-11-03 [branch:docs/session-backlog-2026-11-03]
- [ ] B-pattern-execution-regressions.test-TEST-GAP-24ad3f8c tests/tools/pattern-execution-regressions.test.ts:56 — [TEST-GAP] pattern-execution-regressions 'excludes test files…' flaked once in CI (withTests found no only.test.ts match) | evidence: CI run 41583046787 job test (24) on PR #83 (2026-11-03, touched only event-loop-yields.test.ts): line 56 'expected false to be true', test 311ms, no [search_patterns]/[parser] warning in the log. Rerun of the same SHA green. Not reproduced: farm 30/30 isolated (runid 1793683460-2799300-582), 40/40 with 8 parallel copies (1793683742-3028206-6000); main CI green on every run since 2026-10-28. The 'test-only' marker sits in a string literal, so the sourceOnly file scan rejects it by design and the only possible hit is the symbol scan of 'marker' — the miss means the symbol stream returned no sou… | fix: Before the two assertions, assert the fixture index holds the 'marker' symbol of src/only.test.ts with source (and that productionOnly.scanned_symbols > 0); on the next occurrence that pins the miss to indexFolder/streamRepoSymbols vs the include_tests filter. Root-cause only once it recurs with th… | severity: LOW | source: base-branch-flakes | conf: 70 | seen: 1 | ledger: F-24ad3f8c7090 | 2026-11-03 [branch:chore/backlog-pattern-exclusion-flake]

## B-20261129-BOUNDARIES-COMPLEXITY-TIMEOUT-LARGE-APP check_boundaries / analyze_complexity time out at 90 s on a 2,333-file app (2026-11-21) — FIXED 1dc61e9b + 74b3b510 + #139/#149 (600 s budget, partial results) [FIXED 1dc61e9b + 74b3b510 + #139/#149 (600 s budget, partial results) — verified 2026-12-08 against origin/main]
- **What:** during an architecture review of tgm-survey-platform `apps/runner` (2,333 files), `check_boundaries` and `analyze_complexity` with the app as scope hit the 90 s tool timeout and returned nothing; the agent fell back to madge/manual reads.
- **Fix:** stream or paginate results (`token_budget`/`max_files`), or return partial results with a `[truncated]` marker before the timeout instead of failing.
- Source: tgm-survey-platform architecture review 2026-11-21 (Codex lanes).

<!-- 2026-12-08 tgm-survey-platform session: stale ?cwd= in ~/.claude.json -->
- [ ] [MED] `src/cli/setup/mcp.ts|correctness|project-cwd-pins-deleted-worktree` — five Claude Code project entries in `~/.claude.json` (tgm-survey-platform, tgm-survey-tester, QuotasMobi, data-lab, tgm-collect) had the codesift URL pinned to `?cwd=<repo>-worktrees/<branch>`, a linked worktree since deleted, while the entry key was the main checkout. The daemon then logs `ignoring ?cwd=… — no such directory` and every tool without `repo=` fails ("daemon does not know your working directory"); `search_text` with an explicit repo then hit the 8 s cap on a whole-repo scan. Fixed by hand 2026-12-08 (cwd = the entry's own key). Fix: when the project-scoped entry is written from a linked worktree, pin the main checkout (`git rev-parse --git-common-dir`) or the entry key, never the worktree; and in `server.ts` fall back to the client's project root / roots when the declared cwd no longer exists instead of resolving nothing. Add a `codesift doctor` check that lists `?cwd=` values pointing at missing directories.
- [ ] B-tar-dependabot-alerts-2026-12-PROCESS-d3951e80 subject:tar-dependabot-alerts-2026-12 — [PROCESS] tar 7.5.22 in package-lock.json has 21 open Dependabot alerts (20 high), patched in 8.0.0 — needs an override/upgrade with a farm test run | evidence: - | fix: - | severity: high | source: user | conf: 90 | seen: 1 | ledger: F-d3951e80ad95 | 2026-12-08
