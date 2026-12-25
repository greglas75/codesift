# Architecture, tools and source layout

Background, measurements and incident history. The binding rules are summarised in `CLAUDE.md`.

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
