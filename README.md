# CodeSift -- Token-efficient code intelligence for AI agents

CodeSift indexes your codebase with tree-sitter AST parsing and gives AI agents 150 MCP tools (55 core + 95 discoverable) via CLI or MCP server. It uses 61-95% fewer tokens than raw grep/Read workflows on typical code navigation tasks.

**Works with:** Claude Code, Cursor, Codex, Gemini CLI, Zed, Aider, Continue — any MCP client.

## Install

**Bulletproof one-liner** (clears stale cache, installs latest, auto-configures all platforms):

```bash
npm cache clean --force && npm i -g codesift-mcp@latest
```

`npm cache clean --force` clears stale registry metadata that can cause `ETARGET` errors. The `postinstall` script then runs `codesift setup all` automatically.

**Restart your AI client** (close + reopen) so the new MCP server is picked up. New terminal sessions in your IDE work fine — no need to quit the IDE itself.

**Windows: close every MCP client before upgrading** (Claude Code, Codex, Cursor, …). A running
CodeSift server holds native `.node` files open (`onnxruntime-node`, `@huggingface/transformers`),
Windows will not let npm replace an open file, and the upgrade fails with `EBUSY` / `EPERM`.

To configure individual platforms manually:

```bash
codesift setup claude    # Claude Code — config + rules + hooks + CLAUDE.md
codesift setup codex     # Codex CLI — config + AGENTS.md rules
codesift setup cursor    # Cursor IDE — config + .cursor/rules
codesift setup gemini    # Gemini CLI — config + GEMINI.md rules
codesift setup antigravity # Google Antigravity — MCP config and CLI write hook
codesift setup all       # All platforms at once
```

**Verify installed version:**

```bash
codesift --version
```

**What `setup` installs (all by default):**

| Component | What it does | Opt-out |
|-----------|-------------|---------|
| **MCP config** | Registers codesift-mcp server | (required) |
| **Rules file** | Tool mapping, hints, ALWAYS/NEVER rules for your AI agent | `--no-rules` |
| **Hooks** (where supported) | Auto-index after Edit/Write, redirect large Read/Bash flows to CodeSift | `--no-hooks` |

Additionally, every MCP client receives ~800 tokens of compact guidance automatically via the MCP `instructions` field — zero setup needed.

## Update

```bash
npm update -g codesift-mcp
codesift setup all              # Updates rules files to latest version
codesift setup all --force      # Force-update even if you modified rules
```

`setup` writes the absolute `codesift-mcp` bin path when available. This avoids
per-session `npx` cache drift and stale `dist/server.js` paths. Re-run `setup`
after updating to refresh rules files and repair old MCP config entries.

## Quick start

```bash
# Index a project
codesift index /path/to/project

# Search for a function
codesift symbols local/my-project "createUser" --kind function --include-source

# Semantic search (requires embedding provider)
codesift retrieve local/my-project \
  --queries '[{"type":"semantic","query":"how does caching work?"}]'

# Build the project wiki — agents read it on every new session
codesift wiki-generate
```

> **Wiki tip:** `setup --hooks` (on by default) wires a SessionStart hook that injects a
> project overview into every new agent session, plus a PostToolUse hook that auto-refreshes
> it. Both are silent no-ops until you run `codesift wiki-generate` once in the repo — skip it
> and the wiki never reaches your agent. This is the #1 reason wiki adoption stays at zero.

## Benchmark results

### Combo benchmark (real-world tool sequences)

772 real tasks from usage.jsonl — exact query sequences agents used across 33+ repos. Native (grep/find/read) vs CodeSift.

| Sequence | Runs | Tok native | Tok Sift | Delta | Wins |
|----------|------|-----------|----------|-------|------|
| pat→st→pat→st (4-gram) | 37 | 377,258 | 36,758 | **-90%** | 28/37 |
| pat→st→pat | 39 | 186,436 | 20,500 | **-89%** | 31/39 |
| st→pat→st→pat | 35 | 307,490 | 35,905 | **-88%** | 25/35 |
| ss→st | 78 | 202,837 | 36,408 | **-82%** | 35/78 |
| st→pat→st | 40 | 250,240 | 44,424 | **-82%** | 27/40 |
| st→tree→st | 28 | 262,703 | 61,093 | **-77%** | 22/28 |
| tree→st | 57 | 380,324 | 133,578 | **-65%** | 44/57 |
| **AGGREGATE** | **772** | **5,130,240** | **1,994,825** | **-61%** | **542/772** |

### Per-tool (single-tool benchmark)

| Tool | Tok native | Tok Sift | Delta |
|------|-----------|----------|-------|
| search_text vs rg | 1,015,245 | 49,718 | **-95%** |
| search_symbols vs rg | 192,486 | 34,186 | **-82%** |
| get_file_outline vs Read | 91,796 | 58,229 | **-37%** |

## Performance features

| Feature | Description | Impact |
|---------|-------------|--------|
| **mtime-based incremental indexing** | Skip files with unchanged mtime on reindex | 5.6x faster reindex (57s → 10s on 778-file repo) |
| **index_file** | Re-index a single file without full repo walk | 9ms when the file is unchanged (short-circuit); a changed file costs one row write, not a whole-index rewrite |
| **SQLite index** | Normalized per-repo DB in WAL mode; incremental writes touch one file's rows ([details](#index-storage)) | 10.8x faster single-file re-index, ~17800x faster warm index load |
| **detail_level** on search_symbols | `compact` (~15 tok/result), `standard`, `full` | compact is 63% fewer tokens than standard |
| **token_budget** on search_symbols | Pack results to token limit instead of guessing top_k | Precise budget control |
| **Centrality bonus** in BM25 | Symbols in frequently-imported files rank higher | Core utilities surface first in search |
| **Response dedup cache** | Identical calls within 30s return cached result | Eliminates duplicate API calls |
| **In-flight dedup** | Parallel identical requests coalesce into one | Prevents race condition duplicates |
| **Auto-grouping** | Force group_by_file when output exceeds 80K chars | Prevents 100K+ token responses |
| **Relevance-gap filtering** | Cut search results below 15% of top score | 50→21 results (cleaner output) |
| **Semantic chunking** | Chunk by symbol boundaries, not fixed lines | Functions stay intact for semantic search |
| **Token savings display** | "Saved ~X tokens ($Y)" on every response | Visible ROI per call |
| **Framework-aware dead code** | Whitelist React hooks, NestJS lifecycle, Next.js handlers | <10% false positives (was ~40%) |
| **Mermaid diagrams** | `detect_communities`, `get_knowledge_map`, `trace_route` output Mermaid | Paste-ready architecture diagrams |
| **HTML report** | `generate_report` → standalone browser report | Complexity, dead code, hotspots, communities |
| **Progressive cascade** | >15K tok → compact format, >25K → counts only, >30K → truncate | Auto-adjusting response size |
| **Tool visibility** | Non-core tools hidden via MCP `disable()`, discoverable on demand | ~10K fewer tokens in system prompt |
| **MCP instructions** | ~800 tok of agent guidance sent automatically to every client | Zero-setup onboarding |
| **Ranked search** | `search_text(ranked=true)` classifies hits by containing symbol, deduplicates | Saves 1-3 follow-up calls |
| **PreToolUse hooks** | Redirect large-file Read to CodeSift outline/search | Prevents 5K+ token file dumps |
| **PostToolUse hooks** | Auto-reindex after Edit/Write | Always-fresh index |
| **Sequential hints** | Prepended hints (H1-H9) suggest batching after 3+ consecutive calls | Guides agents toward efficient usage |
| **Wiki generation** | `generate_wiki` produces markdown wiki from code topology | Architecture docs from Louvain communities + hubs + surprises |
| **Lens HTML** | Self-contained HTML dashboard with D3 chord diagram | Visual architecture overview in one file |
| **Wiki hook inject** | PreToolUse injects community context on file Read | Agent gets architectural context automatically |

## CLI commands

### Indexing

| Command | Description |
|---------|-------------|
| `codesift index <path>` | Index a local folder (mtime-based incremental — skips unchanged files) |
| `codesift index-repo <url>` | Clone and index a remote git repository |
| `codesift repos` | List all indexed repositories |
| `codesift invalidate <repo>` | Clear index cache for a repository |

### Search

| Command | Description |
|---------|-------------|
| `codesift search <repo> <query>` | Full-text search across all files |
| `codesift symbols <repo> <query>` | Search symbols by name/signature (supports `--detail compact\|standard\|full` and `--token-budget N`) |

### Outline

| Command | Description |
|---------|-------------|
| `codesift tree <repo>` | File tree with symbol counts |
| `codesift outline <repo> <file>` | Symbol outline of a single file |
| `codesift repo-outline <repo>` | High-level repository outline |

### Symbol retrieval

| Command | Description |
|---------|-------------|
| `codesift symbol <repo> <id>` | Get a single symbol by ID |
| `codesift symbols-batch <repo> <ids...>` | Get multiple symbols by ID |
| `codesift find <repo> <query>` | Find symbol and show source |
| `codesift refs <repo> <name>` | Find all references to a symbol |
| `codesift context-bundle <repo> <name>` | Symbol + imports + siblings + types used in one call |

### Graph & analysis

| Command | Description |
|---------|-------------|
| `codesift trace <repo> <name>` | Trace call chain (callers/callees). Supports `--format mermaid` for flowchart output. |
| `codesift impact <repo> --since <ref>` | Blast radius of git changes + affected tests + risk scores per file |
| `codesift context <repo> <query>` | Assemble relevant code context. Supports `--level L0\|L1\|L2\|L3` for compression. |
| `codesift knowledge-map <repo>` | Module dependency map with circular dependency detection |
| `codesift trace-route <repo> <path>` | Trace HTTP route → handler → service → DB calls (NestJS/Next.js/Express/Ktor/Spring Boot Kotlin) |
| `codesift communities <repo>` | Louvain community detection — discover code clusters from import graph |

### Code analysis

| Command | Description |
|---------|-------------|
| `codesift dead-code <repo>` | Find exported symbols with zero external references |
| `codesift complexity <repo>` | Cyclomatic complexity + nesting depth per function |
| `codesift clones <repo>` | Copy-paste detection (hash bucketing + line similarity) |
| `codesift dup-check [--base <ref>]` | Gate for new code: is anything added since `merge-base <base> HEAD` (incl. uncommitted and untracked files) a copy of existing code? Exit 1 on findings — for pre-push hooks and reviews. Suppress with `// codesift-dup-ok: <reason>` |
| `codesift hotspots <repo>` | Git churn x complexity = risk-ranked file list |
| `codesift patterns <repo> <pattern>` | Structural anti-pattern search (33 built-in + custom regex) |

### Wiki & Lens

| Command | Description |
|---------|-------------|
| `codesift wiki-generate` | Generate wiki pages + Lens HTML from code topology (communities, hubs, surprises, hotspots) |
| `codesift wiki-generate --focus src/tools` | Scope wiki to a specific directory |
| `codesift wiki-generate --no-lens` | Skip Lens HTML generation |
| `codesift wiki-lint <wiki-dir>` | Check wiki for broken links, orphan pages, stale content |

Output goes to `.codesift/wiki/` in the repo root. Includes markdown pages with `[[wikilinks]]`, backlinks, community summaries, and a self-contained `codesift-lens.html` with D3 chord diagram and force-directed graph.

### Cross-repo

| Command | Description |
|---------|-------------|
| `codesift cross-search <query>` | Search symbols across ALL indexed repositories |
| `codesift cross-refs <name>` | Find references across ALL indexed repositories |

### Diff

| Command | Description |
|---------|-------------|
| `codesift diff <repo> --since <ref>` | Structural diff between git refs |
| `codesift changed <repo> --since <ref>` | List changed symbols between refs |

### Batch & utility

| Command | Description |
|---------|-------------|
| `codesift retrieve <repo> --queries <json>` | Batch multiple queries in one call |
| `codesift stats` | Show usage statistics |
| `codesift generate-claude-md <repo>` | Generate CLAUDE.md project summary |
| `codesift list-patterns` | List all built-in anti-pattern names |

## MCP tools (146 total — 55 core + 95 discoverable)

When running as an MCP server, CodeSift exposes 51 core tools directly. The remaining 95 niche tools are discoverable via `discover_tools` and `describe_tools`, or via `plan_turn` which routes a natural-language task to the best-fit tools and auto-reveals any hidden ones.

`index_folder` and `audit_scan` send stage updates when the MCP request supplies
`params._meta.progressToken`. On the shared daemon, `index_folder` returns its usual
result if it finishes within five seconds. Otherwise it returns `status: "running"`
with a `job_id` and current stage. Use `background: true` to get the handle immediately.
Poll with `index_folder({ job_id })` until the status is `completed` (with the usual
index result) or `failed` (with an error). Keep polling the same daemon. Handles do not
survive a restart. Finished handles expire after an hour or sooner if the daemon
needs room in its 128-job registry.

| Category | Tools |
|----------|-------|
| **Indexing** | `index_folder` (mtime skip, dirty propagation), `index_repo`, `index_file` (single-file reindex, 9ms), `list_repos`, `invalidate_cache` |
| **Search** | `search_symbols` (detail_level: compact/standard/full, token_budget, kind filter incl. `component`/`hook`), `search_text` (auto_group, group_by_file, ranked) |
| **Outline** | `get_file_tree`, `get_file_outline`, `get_repo_outline`, `suggest_queries` (React-aware: suggests component/hook queries when detected) |
| **Symbol retrieval** | `get_symbol`, `get_symbols`, `find_and_show`, `get_context_bundle` (React enrichment: hooks_used, child_components, parent_components, wrapper pattern) |
| **References & graph** | `find_references` (LSP-enhanced), `trace_call_chain` (JSX-aware: `<Component>` = call edge; `filter_react_hooks` option), `impact_analysis`, `trace_route` (HTTP route → handler → DB — NestJS/Next.js/Express/Ktor/Spring Boot/Yii2/Laravel) |
| **React** | `trace_component_tree` (BFS JSX composition tree with Mermaid output), `analyze_hooks` (hook inventory, Rule of Hooks violations, custom hook composition), `analyze_renders` (re-render risk: inline props, missing memo, children-aware threshold, markdown output), `analyze_context_graph` (createContext → Provider → useContext consumer mapping) |
| **LSP bridge** | `go_to_definition` (LSP + index fallback), `get_type_info` (hover), `rename_symbol` (cross-file type-safe rename) |
| **Context & knowledge** | `assemble_context` (level: L0/L1/L2/L3), `get_knowledge_map`, `detect_communities` (Louvain) |
| **Conversation search** | `index_conversations`, `search_conversations`, `find_conversations_for_symbol` |
| **Diff** | `diff_outline`, `changed_symbols` |
| **Batch retrieval** | `codebase_retrieval` (batch multiple sub-queries with shared token budget, incl. `type: "conversation"`) |
| **Security** | `scan_secrets` (AST-aware secret detection, ~1,100 rules, masked output) |
| **PHP / Yii2** | `resolve_php_namespace` (PSR-4 FQCN→file), `trace_php_event` (event→listener chain), `find_php_views` (render→view mapping), `resolve_php_service` (Yii::\$app→concrete class), `php_security_scan` (compound: SQL injection, XSS, eval, exec, unserialize), `php_project_audit` (meta-tool — includes ActiveRecord analysis, N+1 detection, god-model detection via `checks=` parameter) |
| **Analysis** | `find_dead_code` (framework-aware incl. React/Next.js route entry points), `analyze_complexity` (React: hook_count, state_count, effect_count, jsx_depth), `find_clones`, `analyze_hotspots`, `search_patterns` (33 built-in: JS/TS ×9, React ×20, Kotlin ×6, PHP ×4), `list_patterns`, `frequency_analysis` (AST subtree clustering), `find_perf_hotspots` (6 perf anti-patterns: unbounded queries, sync I/O, N+1 loops, unbounded parallel, missing pagination, expensive recompute), `explain_query` (Prisma→SQL with EXPLAIN ANALYZE), `audit_scan` (5-gate composite: dead code + clones + patterns + complexity + hotspots) |
| **Architecture** | `classify_roles` (symbol role classification via call graph), `check_boundaries` (architecture boundary enforcement), `ast_query` (structural grep via tree-sitter), `fan_in_fan_out` (import graph coupling: most-imported, most-dependent, hub files, coupling score 0-100), `co_change_analysis` (temporal coupling from git history: Jaccard similarity, cluster detection), `architecture_summary` (one-call composite: stack + communities + coupling + circular deps + LOC + entry points, Mermaid output) |
| **Cross-repo** | `cross_repo_search`, `cross_repo_refs` |
| **Report** | `generate_report` (standalone HTML with complexity, dead code, hotspots, communities), `generate_wiki` (markdown wiki pages + Lens HTML from code topology — communities, hubs, surprises, hotspots, framework pages) |
| **Tool discovery** | `discover_tools` (keyword search across hidden tools), `describe_tools` (full schema on demand, optional `reveal`) |
| **Discovery** | `plan_turn(query=...)` — route natural-language task description to best-fit tools, symbols, and files; returns ranked recommendations with confidence scores, reveal_required hints, and gap analysis |
| **Meta** | `index_status` (check if repo is indexed: file/symbol counts, language breakdown, text_stub languages), `analyze_project` (stack + conventions detection), `get_extractor_versions` (parser language support) |
| **Utility** | `generate_claude_md` (architecture + behavioral guidance), `usage_stats` (with token savings tracking) |

### Bounded boundary checks

`check_boundaries` checks at most 512 matching indexed files per call (`max_files` can lower this limit). A partial page always reports `incomplete: true` and `passed: false`, even on the last page, because it cannot certify earlier pages. Start at offset 0; follow each `next_offset` as `file_offset`, passing the returned `index_updated_at` and the same rules and scope. Restart if the index revision changes. A complete paginated scan passes **only** when all pages have been consumed (no `next_offset`, total `files_checked` across pages equals `total_files`) and the combined `violations` list is empty. A single complete scan continues to return `passed` directly.

### Conversation search

Search past Claude Code conversation history — the decisions, rationale, and debugging sessions that shaped your code.

```bash
# Index conversations for current project (auto-detected from cwd)
# Also runs automatically at startup via auto-discovery
index_conversations()

# Index a specific project's conversations
index_conversations(project_path="/Users/me/.claude/projects/-Users-me-DEV-my-project")

# Search past conversations
search_conversations(query="auth middleware bug", limit=5)

# Find conversations that discussed a specific code symbol
find_conversations_for_symbol(symbol_name="processPayment", repo="local/my-project")

# In codebase_retrieval batch queries
codebase_retrieval(repo, queries=[
  {"type": "semantic", "query": "how does auth work"},
  {"type": "conversation", "query": "why we chose Redis over Postgres cache"}
])
```

**Features:**
- Auto-discovery at startup (zero config)
- Session-end hook for immediate re-indexing
- Noise filtering: tool_result dumps stripped, tool_use truncated, images → `[image]`
- Compaction-aware: skips summary injections, indexes last summary as meta-doc
- Cross-reference: link code symbols to the conversations that discussed them

### Secret scanning

Detect hardcoded secrets (API keys, JWT tokens, passwords, connection strings) in your indexed codebase. Uses ~1,100 detection rules from TruffleHog via `@sanity-labs/secret-scan`, with CodeSift's tree-sitter AST for false-positive reduction.

```bash
# Scan entire repo for secrets
scan_secrets(repo="local/my-project")

# Filter by severity
scan_secrets(repo="local/my-project", severity="critical")

# Only high-confidence findings, including test files
scan_secrets(repo="local/my-project", min_confidence="high", exclude_tests=false)

# Scope to specific directory
scan_secrets(repo="local/my-project", file_pattern="src/config/**")
```

**Features:**
- Eager scanning on file change — results are cached and instant on query
- AST-aware confidence: test files, docs, placeholder variables auto-demoted to `low`
- Masked output — secrets shown as `sk-p***hijk`, raw values never in cache or logs
- Inline allowlist — add `// codesift:allow-secret` to suppress a finding
- Config files indexed — `.env`, `.yaml`, `.toml`, `.json`, `.ini`, `.properties` scanned
- Severity mapping: cloud keys (AWS, GCP) = critical, API keys (OpenAI, GitHub) = high
- Inline warnings in `index_file` responses when secrets detected

### Wiki & Lens — auto-generated architecture documentation

Generate browsable wiki pages and an interactive HTML dashboard from your codebase's topology — zero manual writing.

```bash
# Generate wiki for current repo
codesift wiki-generate

# Scope to a directory
codesift wiki-generate --focus src/tools

# Check wiki integrity
codesift wiki-lint .codesift/wiki
```

**What it generates (in `.codesift/wiki/`):**
- **Community pages** — one per Louvain community (module), with members, cohesion score, cross-boundary edges
- **Hubs page** — top symbols by fan-in (load-bearing code)
- **Surprises page** — unexpected cross-community connections (structural + temporal coupling)
- **Hotspots page** — files ranked by git churn × complexity
- **Framework pages** — conditional pages for Next.js routes, Hono middleware, Astro islands (when detected)
- **Index page** — links to all pages with `[[wikilinks]]` and auto-generated backlinks
- **Summaries** — compact `*.summary.md` files (~400 tokens) for AI agent context injection

**Lens HTML dashboard** (`codesift-lens.html`):
- Self-contained single HTML file — open in any browser, no server needed
- D3 chord diagram showing cross-community connections
- D3 force-directed graph with community nodes
- 5 tabs: Overview, Communities, Hubs, Surprises, Wiki browser
- Dark/light theme, responsive

**AI agent integration:**
- Hook inject via `handlePrecheckRead` — when an agent reads a file, it automatically receives the file's community wiki summary as context
- Configurable token budget (2000 chars default)
- Staleness detection — warns when wiki is outdated vs current index

**MCP tool:**
```bash
generate_wiki(repo, focus?, output_dir?, include_lens?)
```

### PHP / Yii2 support

Full PHP code intelligence with first-on-market Yii2 framework awareness. No other general-purpose MCP tool provides static Yii2 intelligence.

**Symbol extraction** (tree-sitter-based):
- Namespaces, classes, interfaces, traits, enums (PHP 8.1), functions, methods, properties, constants
- PHPDoc extraction, signature extraction with type hints and return types
- PHPUnit test detection: `TestCase` subclass = `test_suite`, `test*` methods = `test_case`, `setUp`/`tearDown` = `test_hook`

**Yii2 framework awareness:**
- Convention routing: `trace_route("site/index")` resolves to `SiteController::actionIndex()` (incl. module nesting)
- `analyze_project` detects Yii2 via `composer.json` and extracts: controllers, models, modules, widgets, behaviors, components, assets, config files
- 6 PHP-specific tools: namespace resolution (PSR-4), event/listener tracing, view mapping, service locator resolution, security scanning, project audit (meta-tool with ActiveRecord analysis, N+1 detection, god-model detection via `checks=` parameter)
- **Auto-load**: PHP tools are automatically enabled when `composer.json` is detected at CWD — no need to call `discover_tools`/`describe_tools` first

**Laravel support:**
- Route tracing via `Route::get('/path', [Controller::class, 'method'])` pattern matching
- Convention extraction: controllers, middleware, models, routes, migrations

```bash
# Trace a Yii2 route
trace_route(repo, path="site/about")

# Analyze ActiveRecord models (via php_project_audit)
php_project_audit(repo, checks=["activerecord"], model_name="User")

# PHP security scan (8 parallel checks)
php_security_scan(repo)

# Resolve PSR-4 namespace to file
resolve_php_namespace(repo, class_name="App\\Models\\User")
```

**LSP bridge:** Intelephense configured for go-to-definition, find-references, type-info, and rename across PHP files.

### Next.js intelligence

Deep Next.js static analysis — 3 core tools covering routing, rendering, security, SEO, and architecture:

- `framework_audit` — one-call meta-audit: runs route map + metadata + server actions + boundary + data flow + middleware + component classification checks. Returns composite score with prioritized findings. Use `checks=` parameter to run individual checks (e.g., `checks=["server-actions"]`, `checks=["boundary"]`, `checks=["link-integrity"]`, `checks=["data-flow"]`, `checks=["middleware"]`, `checks=["components"]`, `checks=["api-contract"]`)
- `nextjs_route_map` — maps all App Router and Pages Router routes with rendering strategy (SSG/SSR/ISR/PPR), dynamic params, route groups, parallel routes, and intercepting routes
- `nextjs_metadata_audit` — detects missing/incomplete metadata exports, OpenGraph gaps, missing robots/sitemap, and SEO anti-patterns across all routes

**Auto-load**: Next.js tools are automatically enabled when `next` is detected in package.json — no manual discovery needed.

## When to use CodeSift vs grep

| Task | Best tool | Why |
|------|-----------|-----|
| Find text in files | `codesift search` | 33% fewer tokens, BM25 ranking |
| Find function by name | `codesift symbols` | Returns signature + body in 1 call |
| File structure | `codesift tree` | 20% fewer tokens, symbol counts |
| "How does X work?" | `codesift retrieve` (semantic) | 20% better quality on concept queries |
| Call chain tracing | `codesift trace` | AST-based caller/callee graph, Mermaid output |
| Dead code / unused exports | `codesift dead-code` | Automated scan, no manual grep needed |
| Complexity hotspots | `codesift complexity` | Cyclomatic complexity + nesting depth |
| Copy-paste detection | `codesift clones` | Hash bucketing + line similarity scoring |
| Anti-pattern search | `codesift patterns` | 9 built-in CQ patterns + custom regex |
| Explore new codebase | `codesift suggest-queries` | Instant overview: top files, kind distribution, example queries |
| Re-index after edit | `index_file` | 9ms skip / 153ms reparse vs 3-8s full folder |
| Trace HTTP route | `trace_route` | URL → handler → service → DB calls in one call |
| Discover code modules | `detect_communities` | Louvain clustering finds architectural boundaries |
| Dense context (5-10x) | `assemble_context --level L1` | Signatures only — fits 56 symbols where L0 fits 19 |
| Go to definition | `go_to_definition` | LSP-precise when available, index fallback |
| Get type info | `get_type_info` | Return types + docs via LSP hover — no file reading |
| Rename across files | `rename_symbol` | LSP type-safe rename in all files at once |
| Detect hardcoded secrets | `scan_secrets` | ~1,100 rules, AST-aware, masked output, auto-cached |
| Ranked text search | `search_text(ranked=true)` | Classifies hits by function, saves follow-up get_symbol calls |
| Find hidden tools | `discover_tools` + `describe_tools` | 95 tools hidden by default — search by keyword, get full schema |
| Route task → tools | `plan_turn(query="...")` | Natural-language router: ranked tool/symbol/file recommendations with auto-reveal |
| Architecture wiki | `codesift wiki-generate` | Auto-generated markdown wiki from Louvain communities, hubs, surprises |
| Visual architecture | Open `codesift-lens.html` | D3 chord diagram + force graph in one self-contained HTML file |
| Find ALL occurrences | `grep -rn` | Exhaustive, no top_k cap |
| Count matches | `grep -c` | Simple exact count |

## Built-in anti-patterns (33 total)

The `patterns` command searches for common code quality issues across your codebase:

| Pattern | What it finds |
|---------|---------------|
| `empty-catch` | `catch (e) {}` — swallowed errors |
| `any-type` | `: any` or `as any` — lost type safety |
| `console-log` | `console.log/debug/info` in production code |
| `await-in-loop` | Sequential `await` inside `for` loops |
| `no-error-type` | Catch without `instanceof Error` narrowing |
| `toctou` | Read-then-write without atomic operation |
| `unbounded-findmany` | Prisma `findMany` without `take` limit |
| `scaffolding` | TODO/FIXME/HACK markers, Phase/Step stubs, "not implemented" throws |
| `runblocking-in-coroutine` | Kotlin: `runBlocking` inside suspend function — deadlock risk |
| `globalscope-launch` | Kotlin: `GlobalScope.launch/async` — lifecycle leak |
| `data-class-mutable` | Kotlin: `data class` with `var` property — breaks hashCode contract |
| `lateinit-no-check` | Kotlin: `lateinit var` without `isInitialized` check |
| `empty-when-branch` | Kotlin: empty `when` branch — swallowed case |
| `mutable-shared-state` | Kotlin: mutable `var` inside `object`/`companion` — thread-unsafe |
| **React (14 + 6 below)** | |
| `useEffect-no-cleanup` | useEffect without cleanup return — memory leak |
| `hook-in-condition` | Hook inside if/for/while/switch — Rule of Hooks violation |
| `useEffect-async` | async function directly in useEffect |
| `useEffect-object-dep` | Object/array literal in dep array — infinite re-render |
| `missing-display-name` | React.memo/forwardRef without displayName |
| `index-as-key` | Array index used as React key — incorrect reconciliation |
| `inline-handler` | Arrow function in JSX event handler — memoization killer |
| `conditional-render-hook` | Hook called after early return — Rule of Hooks violation |
| `dangerously-set-html` | dangerouslySetInnerHTML — XSS risk |
| `direct-dom-access` | document.getElementById/querySelector — use useRef |
| `unstable-default-value` | `= []`/`= {}` default in params — new ref every render |
| `jsx-falsy-and` | `{count && <Comp/>}` renders "0" when count is 0 |
| `nested-component-def` | Component inside component — remounts every render |
| `usecallback-no-deps` | useCallback/useMemo without dep array — useless memoization |
| **React 19 (4)** | |
| `react19-use-without-suspense` | use(promise) call — verify Suspense boundary |
| `react19-server-action-not-async` | Non-async function in `"use server"` file |
| `react19-form-action-non-function` | `<form action="url">` instead of action={fn} |
| `react19-useoptimistic-no-transition` | useOptimistic without useTransition pair |
| **RSC (2)** | |
| `rsc-non-serializable-prop` | Function passed as prop across RSC boundary |
| `rsc-date-prop` | Date object in JSX prop — loses prototype across boundary |
| **PHP (7)** | |
| `sql-injection-php` | User input flowing into SQL query |
| `xss-php` | Unescaped user input echoed to output |
| `eval-php` / `exec-php` | eval/shell execution — injection risk |
| `unserialize-php` | `unserialize()` on user input |
| `unescaped-yii-view` | Yii2 view without `Html::encode()` |
| `raw-query-yii` | Yii2 createCommand with string interpolation |

Custom regex is also supported: `codesift patterns local/project "Promise<.*any>"`.

### Performance anti-patterns (`find_perf_hotspots`)

A separate tool scans for performance-specific issues with balanced-brace loop body extraction (not just regex):

| Pattern | What it finds | Severity |
|---------|---------------|----------|
| `unbounded-query` | `findMany`/`find` without `take`/`limit` | high |
| `sync-in-handler` | `readFileSync`/`execSync` in route/handler/controller files | high |
| `n-plus-one` | DB/fetch call inside `for`/`while` loop body | high |
| `unbounded-parallel` | `Promise.all(arr.map(...))` without concurrency control | medium |
| `missing-pagination` | API response from unbounded list query | medium |
| `expensive-recompute` | Same method called 2+ times in loop body (excludes common methods) | low |

```bash
# Scan all patterns
find_perf_hotspots(repo)

# Only N+1 and unbounded queries
find_perf_hotspots(repo, patterns="n-plus-one,unbounded-query")

# Scope to API directory
find_perf_hotspots(repo, file_pattern="src/api")
```

## MCP server setup

CodeSift runs as an [MCP](https://modelcontextprotocol.io) server, exposing 146 tools to AI agents (55 core + 95 discoverable). The fastest setup method is `codesift setup <platform>` which handles everything automatically. Manual configuration is also supported:

### OpenAI Codex

Add this to `~/.codex/config.toml`:

```toml
[mcp_servers.codesift]
command = "/Users/you/.npm-global/bin/codesift-mcp"
args = []
tool_timeout_sec = 120
default_tools_approval_mode = "approve"
```

You can also add it manually or via the Codex CLI:

```bash
codex mcp add codesift -- /Users/you/.npm-global/bin/codesift-mcp
```

### Claude Code

Add this to `~/.claude/settings.json`:

```json
{
  "mcpServers": {
    "codesift": {
      "command": "/Users/you/.npm-global/bin/codesift-mcp",
      "args": []
    }
  }
}
```

With semantic search (OpenAI embeddings), add the env var manually:

```json
{
  "mcpServers": {
    "codesift": {
      "command": "/Users/you/.npm-global/bin/codesift-mcp",
      "args": [],
      "env": {
        "CODESIFT_OPENAI_API_KEY": "sk-..."
      }
    }
  }
}
```

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "codesift": {
      "command": "/Users/you/.npm-global/bin/codesift-mcp",
      "args": []
    }
  }
}
```

### Cursor

Add this to `~/.cursor/mcp.json`, or to `.cursor/mcp.json` in your project:

```json
{
  "mcpServers": {
    "codesift": {
      "command": "/Users/you/.npm-global/bin/codesift-mcp",
      "args": []
    }
  }
}
```

### Gemini CLI

Add this to `~/.gemini/settings.json`, or to `.gemini/settings.json` in your project:

```json
{
  "mcpServers": {
    "codesift": {
      "command": "/Users/you/.npm-global/bin/codesift-mcp",
      "args": []
    }
  }
}
```

You can also use the Gemini CLI:

```bash
gemini mcp add codesift -s user /Users/you/.npm-global/bin/codesift-mcp
```

### Google Antigravity

Run `codesift setup antigravity` to configure MCP and install the Antigravity CLI's search-first
`write_file` hook in `~/.gemini/config/hooks.json`. Use `--no-hooks` to configure MCP alone.

Add this to `~/.gemini/antigravity/mcp_config.json`:

```json
{
  "mcpServers": {
    "codesift": {
      "command": "/Users/you/.npm-global/bin/codesift-mcp",
      "args": []
    }
  }
}
```

### All platforms at once

```bash
codesift setup all
```

This configures Codex, Claude Code, Cursor, Gemini CLI, and Antigravity in one command. Safe to run multiple times — skips platforms that are already configured.

## Semantic search

Semantic search uses embeddings to answer concept queries like "how does authentication work?" that keyword search misses.

### Setup

CodeSift defaults to local embeddings with `nomic-ai/nomic-embed-text-v1.5` via `@huggingface/transformers` v4. The first run downloads and caches about 140 MB of INT8 ONNX weights. Inference runs on your machine and uses the model's `search_document:` and `search_query:` prefixes.

Local models require optional dependencies. On Linux x64, `ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm install -g codesift-mcp` skips the optional GPU download. On Intel Macs, the current upstream ONNX package lacks the Intel binary. CodeSift's postinstall can install a compatible CPU runtime from the lockfile under `dist/`. It also retries a missing runtime on Linux x64. The repair disables dependency scripts and respects `--omit=optional`.

If you installed globally with lifecycle scripts disabled and need the CPU repair, run `node "$(npm root -g)/codesift-mcp/dist/install-check.js"`. Local project installs use `node node_modules/codesift-mcp/dist/install-check.js`.

To opt into a remote provider for higher quality, set **one** of these:

| Variable | Provider | Model | Cost |
|----------|----------|-------|------|
| _(default)_ | Local (ONNX) | `nomic-ai/nomic-embed-text-v1.5` | Free, runs on CPU |
| `CODESIFT_VOYAGE_API_KEY` | [Voyage AI](https://voyageai.com/) | `voyage-code-3` | Best for code |
| `CODESIFT_OPENAI_API_KEY` | [OpenAI](https://openai.com/) | `text-embedding-3-small` | ~$0.02/1M tok (~$0.21 for 44 repos) |
| `CODESIFT_OLLAMA_URL` | [Ollama](https://ollama.com/) (local) | `nomic-embed-text` | Free (local) |

To disable local embeddings entirely (BM25-only), set `CODESIFT_DISABLE_LOCAL_EMBEDDINGS=true`. To pin a different local model, set `CODESIFT_LOCAL_MODEL=<owner>/<model>` (e.g. `Xenova/bge-small-en-v1.5`).

For static (Model2Vec) embeddings, set `CODESIFT_LOCAL_MODEL` to `minishlab/potion-code-16M` or `minishlab/potion-base-8M`. Both use BERT WordPiece. The multilingual Unigram model is unsupported. If you used a potion model before the tokenizer update, [re-index once to rebuild its vectors](docs/engineering/search-and-memory.md#static-model2vec-embeddings).

Static model files come from `huggingface.co` or the HTTPS mirror in `HF_ENDPOINT`. Checksums are required and come from the selected host. No Hub token is sent.

### Usage

```bash
# Pure semantic search
codesift retrieve local/my-project \
  --queries '[{"type":"semantic","query":"error handling and retry logic","top_k":10}]'

# Hybrid search (semantic + BM25 text, RRF-merged)
codesift retrieve local/my-project \
  --queries '[{"type":"hybrid","query":"caching strategy","top_k":10}]'
```

Semantic and hybrid queries exclude test files by default to maximize token efficiency. To include test files, set `"exclude_tests": false` in the sub-query or pass `--exclude-tests=false` on the CLI.

## Configuration

All configuration is via environment variables.

| Variable | Description | Default |
|----------|-------------|---------|
| `CODESIFT_DATA_DIR` | Storage directory for indexes | `~/.codesift` |
| `CODESIFT_INDEX_BACKEND` | Index storage format: `sqlite` \| `json` (see [Index storage](#index-storage)) | auto-detect (`sqlite` on Node >= 22.5) |
| `CODESIFT_WATCH_DEBOUNCE_MS` | File watcher debounce interval | `500` |
| `CODESIFT_DEFAULT_TOKEN_BUDGET` | Default token budget for retrieval | `8000` |
| `CODESIFT_DEFAULT_TOP_K` | Default max results for search | `50` |
| `CODESIFT_EMBEDDING_BATCH_SIZE` | Symbols per embedding API call | `128` |
| `CODESIFT_SECRET_SCAN` | Enable/disable secret scanning | `true` (set `false` to disable) |
| `CODESIFT_TELEMETRY` | Telemetry level: `off` \| `anon` \| `full` | `anon` (opt-out) |
| `CODESIFT_TELEMETRY_URL` | Collector endpoint (push happens only when set) | unset (no push) |

## Index storage

Each repo's index is a **SQLite database** (`~/.codesift/<hash>.index.db`) with normalized
`files` and `symbols` tables, using Node's built-in `node:sqlite` in WAL mode. There is no
native dependency to compile — `npx codesift-mcp` cannot fail on a build step.

Why it matters: the index used to be one JSON document per repo, so re-indexing a single
edited file re-parsed and re-serialised the whole thing (262 MB on our largest repo). The
`codesift postindex-file` hook runs as a fresh process per edit, so it could never amortise
that cost.

Measured on a 4,000-file / 32,000-symbol index:

| operation | how often | JSON | SQLite |
|---|---|---:|---:|
| re-index one edited file | every Write/Edit | 534 ms | **49.6 ms** (10.8× faster) |
| read one file's mtime | first touch of every file | 205.8 ms | **0.08 ms** (~2500× faster) |
| load index, warm | every tool call after the first | 149.7 ms | **0.008 ms** (~17800× faster) |
| load index, cold | once per process | 167.8 ms | 517.8 ms (3.1× slower) |
| full re-save | once per repo, on reindex | 639 ms | 1329 ms (2.1× slower) |

The two regressions are deliberate: rebuilding symbol objects from rows costs more than one
large `JSON.parse`, and both affected operations are rare. Everything frequent gets cheaper.

**Migration is automatic.** An existing `<hash>.index.json` is imported on first access. The
JSON file is **never deleted**, so it stays available as a rollback target.

**Backends.** `CODESIFT_INDEX_BACKEND=json` pins the legacy format; `=sqlite` demands the new
one and fails loudly if unavailable; unset auto-detects. `node:sqlite` requires **Node >=
22.5** — on older runtimes CodeSift transparently keeps using JSON, so the supported Node
floor stays at 20.

**Storage faults are not "no index".** A locked, corrupt, or permission-denied store raises a
distinct error instead of reading as an unindexed repo — otherwise tools answer "no results"
with full confidence over a database that is merely busy, and the obvious next step (rebuild)
is the wrong one. `index_status` reports it as `unreadable: {code, message}`; `SQLITE_BUSY` is
worth a retry, `SQLITE_CORRUPT` needs `index_folder`. A missing, empty, or malformed index is
still ordinary absence.

Design rationale and rejected alternatives: [`docs/adr/ADR-003-index-storage-format.md`](docs/adr/ADR-003-index-storage-format.md).

## Anonymous usage telemetry

CodeSift sends **anonymous, aggregate** usage stats so the tool can be improved based on how it's actually used. It is **opt-out** and sends **only** the fields below — never your queries, file paths, repo/file/symbol names, code, hostname, username, or IP.

**Exactly what is sent (allowlist):** a random per-install id (not derived from your machine); bucketed environment (OS, arch, RAM bucket, cores, Node & CodeSift version, repo-size bucket, top-3 file extensions); and per-tool-per-day aggregates (call count, latency p50/p95/max, error rate, empty-result rate, cache-hit rate) plus response-hint emission counts.

**If [zuvo](https://github.com/greglas75/zuvo-plugin) is also installed**, anonymous per-skill rollups are included as well: which skill ran, its friction category, whether the audit/adversarial gates produced a verdict or were skipped, and median effort — as daily medians and counts, never sums, so total workload does not leak. A retro line's four identifying fields (project, branch, commit sha, free-text note) are **never read at all** — they are omitted from the field map rather than read and scrubbed, so anonymity survives a format change instead of depending on one. The key is absent entirely when no zuvo is installed, so "absent" and "ran but produced nothing" stay distinguishable. With no zuvo on the machine, nothing in this paragraph applies.

The allowlist is enforced in code — see [`src/storage/telemetry/sanitizer.ts`](src/storage/telemetry/sanitizer.ts) — and the first-run notice is held to it by a test that fails if the payload can emit a dimension the notice does not name.

**See the exact payload** that would be sent from your machine:

```bash
codesift telemetry show
```

**Opt out** (any one of):

```bash
export CODESIFT_TELEMETRY=off      # or the DO_NOT_TRACK=1 standard
codesift telemetry off             # persists in ~/.codesift/config.json
```

`full` is opt-in only (sends full local usage entries incl. queries/paths — intended for your own fleet). Push only happens when `CODESIFT_TELEMETRY_URL` is configured.

## How it works

1. **Indexing** -- Tree-sitter WASM grammars parse source files into ASTs. Symbol extraction produces functions, classes, methods, types, constants, etc. with signatures, docstrings, and source code. Filesystem mtime is stored per file for incremental skip on reindex.

2. **BM25F search** -- Symbols are tokenized (camelCase/snake_case splitting) and indexed with field-weighted BM25 scoring. Name matches rank 5x higher than body matches. Symbols in frequently-imported files get a log-scaled centrality bonus as tiebreaker.

3. **Semantic search** (optional) -- Source code is chunked and embedded via the configured provider. Queries are embedded at search time and ranked by cosine similarity. Multi-sub-query decomposition with Reciprocal Rank Fusion (RRF, k=60).

4. **Hybrid search** -- Combines semantic embedding similarity with BM25 text matches via RRF, getting the best of both keyword and concept search.

5. **File watcher** — `@parcel/watcher` reports changes so CodeSift can update the index incrementally. With `--omit=optional`, npm skips its platform binary. In that case `index_folder` warns and builds a one-time index. Call `index_file` or `index_folder` again after edits. Set `watch: false` or `CODESIFT_MAX_WATCHERS=0` to skip watching explicitly. The CLI command `codesift index --watch` requires a working watcher.

6. **Response guards** -- Multiple layers prevent token waste: progressive cascade (>15K tok → compact, >25K → counts, >30K → truncate), response dedup cache (30s), in-flight request coalescing, H1-H9 sequential hints, and source truncation.

7. **Agent onboarding** -- MCP `instructions` field sends ~800 tokens of guidance (tool discovery, hints, ALWAYS/NEVER rules) to every client automatically. `codesift setup` installs full rules files per platform + Claude Code hooks for enforcement.

8. **LSP bridge** (optional) -- When a language server is installed (typescript-language-server, pylsp, gopls, rust-analyzer, kotlin-language-server, solargraph, intelephense), CodeSift uses it for type-safe `find_references`, precise `go_to_definition`, `get_type_info` via hover, and cross-file `rename_symbol`. Falls back to tree-sitter/grep when LSP is unavailable. Lazy start + 5 min idle kill — zero overhead when not used.

## Glob pattern support

File pattern parameters (`file_pattern`) support full glob syntax via [picomatch](https://github.com/micromatch/picomatch):

- `*.ts` — match by extension at any depth
- `*.{ts,tsx}` — brace expansion
- `src/**/*.service.ts` — directory globbing
- `[!.]*.ts` — character classes
- `service` — plain substring match (no glob chars)

## React workflow with CodeSift

CodeSift auto-loads 6 React tools when a React project is detected (package.json with `react` + .tsx/.jsx files). Zero config.

### Day 1 — new React codebase (1 command, ~5s)

```
react_quickstart
```

One call returns: component/hook counts, stack (state mgmt, routing, UI lib, form lib, build tool), critical pattern violations, top hooks used, and suggested next queries. Replaces 5+ manual exploration calls.

### Daily development

```
analyze_renders("MyComponent")          # re-render risk for a specific component
trace_component_tree("App")             # JSX composition hierarchy
analyze_hooks(component_name="Foo")     # hook inventory + Rule of Hooks check
trace_call_chain("useAuth", filter_react_hooks=true)  # hook dependency graph, stdlib filtered
find_references("UserContext")          # where this context is consumed
analyze_context_graph                   # all createContext → Provider → useContext flows
```

### PR review

```
review_diff                             # 10-check composite (React patterns auto-skipped on non-.tsx diffs)
changed_symbols(since="HEAD~3")         # what changed structurally
search_patterns("hook-in-condition")    # Rule of Hooks violations in changed files
impact_analysis(since="HEAD~3")         # blast radius of your changes
```

### CI gates (via `audit_scan` REACT gate + `audit_compiler_readiness`)

```
audit_scan                              # includes REACT gate: hook-in-condition, useEffect-async,
                                        # dangerously-set-html, index-as-key, nested-component-def
audit_compiler_readiness                # React Compiler (v1.0) adoption score — flags bailout
                                        # patterns before migration, counts redundant memo to remove
```

Set CI to fail on: any `dangerously-set-html`, any Rule of Hooks violation, any `useEffect-missing-cleanup` in new code.

### Common queries — "how do I..."

| Question | Command |
|----------|---------|
| Find all components | `search_symbols(kind="component")` |
| Find all custom hooks | `search_symbols(kind="hook")` |
| Why is my app re-rendering? | `analyze_renders` — ranks components by risk |
| Is my code React Compiler ready? | `audit_compiler_readiness` — scans 7 bailout patterns |
| Who uses AuthContext? | `analyze_context_graph` — lists all consumers |
| Rule of Hooks violations? | `search_patterns("hook-in-condition")` |
| Memory leaks in useEffect? | `search_patterns("useEffect-missing-cleanup")` |
| Missing TanStack invalidation? | `search_patterns("tanstack-missing-invalidation")` |
| Should this class be a function component? | `search_patterns("prefer-function-component")` |
| XSS risks from dangerouslySetInnerHTML? | `search_patterns("dangerously-set-html")` |

## Supported languages

TypeScript, JavaScript (JSX/TSX), Python, Go, Rust, **Kotlin**, Java, Ruby, PHP, Markdown, CSS, Prisma, **Astro**.

**React/JSX/TSX** has first-class support across 8 waves: `component` and `hook` SymbolKind values, JSX-aware call graph (all graph tools see `<Component>` usage as call edges), **43 React anti-patterns** with engine-level comment/string preprocessing. **Tier 8 (May 2026)** added `preprocess: "strip-comments-strings"` declarative field on `BUILTIN_PATTERNS` entries — single-pass 7-state-machine source stripper at `src/utils/source-stripper.ts` strips comments, string/template/regex literals before regex match (closes the false-positive class where comment-embedded mentions spoofed detection). **Tier 7 (May 2026)** fixed 3 pre-existing CRITICAL bugs (useOptimistic lookahead trivial bypass, useEffect-setstate-loop array-arg false positive, react19-server-action-not-async missing arrow/default-export forms) and added cross-file `findSuspenseAncestor` + `findLazyComponentsWithoutSuspense` walkers reusing reverse JSX adjacency from Tier 5. **Tier 6 (May 2026)** — `derived-state-reducer` (useReducer sync action), `derived-state-custom-setter` (custom setter naming), `stale-closure-toggle` (setX(!X)), `stale-closure-broken-functional` (setX(prev => X+1) wrong reference), `context-provider-value-via-variable` (intermediate-var inline), `context-provider-value-inline-destructured` (`{Provider}` form), `react-lazy-no-suspense-same-file` (single-file heuristic), `rsc-non-serializable-prop-deep` (Map/Set/Class across RSC boundary), `error-boundary-incomplete` (partial lifecycle) + full severity migration on all 29 prior patterns; multiline `hook-in-condition`, bug-free `nested-component-def`, and **Tier 5 (May 2026) patterns** — `derived-state` (useState(props.X) + useEffect sync), `stale-closure-setstate` (setX(X+1) non-functional update), `context-provider-value-inline` (inline object/array forces consumer re-render), `jsx-no-target-blank` (tabnabbing security with `postFilter` validator), `button-no-type` (implicit submit foot-gun, lookahead-bounded for HTML <button> only). `trace_component_tree` (BFS JSX composition tree), `analyze_hooks` (hook inventory + Rule of Hooks violation detection), `analyze_renders` (re-render risk + **`prop_chain_depth` render-tree depth metric** with explicit "NOT prop-drilling depth" disclaimer in suggestion text — semantic prop-flow tracking is Tier 6 scope), `buildContextGraph` (createContext → Provider → useContext consumer mapping), React complexity metrics, enriched `get_context_bundle`, `filter_react_hooks` option on `trace_call_chain`, audit_scan REACT gate, React-aware review_diff, generate_report React section, route entry point detection, shadcn/ui + Tailwind + form library detection, `@/` alias resolution, RSC boundary detection, build tool detection (Vite, CRA, webpack, Parcel, esbuild, Rspack, Rsbuild, Turbopack), **severity-aware `react_quickstart` bucketing** into `critical_issues` / `warnings` / `style_issues`, and **declarative `postFilter` field** on `BUILTIN_PATTERNS` entries. Auto-loaded on React projects (package.json + .tsx files).

**Astro** has deep framework intelligence — the first and only static code intelligence for Astro in the MCP ecosystem. 4 dedicated tools: `astro_analyze_islands` (detect all `client:*`/`server:defer` directives, group by framework, track server islands), `astro_hydration_audit` (12 anti-pattern detectors AH01-AH12 with A/B/C/D scoring — catches `client:load` on Astro components, islands in loops, missing framework hints, below-fold eager hydration, and more), `astro_route_map` (file-based routing analysis with dynamic params, route conflicts, rendering mode per page, endpoint method detection), `astro_config_analyze` (tree-sitter AST walker for `astro.config.mjs` — extracts output mode, adapter, integrations, i18n, redirects with `config_resolution` honesty field). Also: 6 Astro anti-patterns in `search_patterns`, Astro-aware `trace_route`, `analyze_project` returns full `astro_conventions`, `.astro` extension normalization in import graph, framework detection for dead-code analysis, `.mdx` file indexing. Template parser (`parseAstroTemplate`) extracts islands, slots, component usages, and directives from HTML template section with balanced-brace tracking, conditional/loop detection, and landmark section awareness.

Kotlin support includes full tree-sitter parsing with a dedicated extractor for functions, classes (data/sealed/enum/abstract/annotation), interfaces, objects (singleton + companion), properties (val/var/const), type aliases, extension functions, suspend functions, generics, KDoc comments, and JUnit test detection (@Test, @BeforeEach, @AfterEach, @BeforeAll, @AfterAll). Route tracing supports Ktor DSL and Spring Boot Kotlin. Six Kotlin anti-patterns are built-in.
| PHP/Yii2 support | src/parser/extractors/php.ts (+ PHPDoc @property/@method synthesis), src/tools/php-tools.ts (6 tools: resolve_php_namespace, trace_php_event, find_php_views, resolve_php_service, php_security_scan, php_project_audit), src/tools/project-tools.ts (Yii2Conventions), src/tools/route-tools.ts (findYii2Handlers, findLaravelHandlers), src/tools/pattern-tools.ts (8 PHP anti-patterns), src/tools/graph-tools.ts (PHP method call detection), src/utils/import-graph.ts (PHP require/include + PSR-4 cross-file edges via resolvePhpNamespace), src/utils/walk.ts (BACKUP_FILE_PATTERNS auto-exclusion), src/parser/parser-manager.ts (error recovery try/catch), src/lsp/lsp-servers.ts (Intelephense), scripts/download-wasm.ts (tree-sitter-php@0.23.12) |

## Development

```bash
git clone https://github.com/greglas75/codesift.git
cd codesift
npm ci
npm run download-wasm   # Verify or download the pinned tree-sitter grammars
npm run build           # Compile and prepare the CLI distribution
npm test                # Run the Vitest suite
npm run test:coverage   # Coverage report
npm run lint            # Biome and TypeScript checks
```

## Publishing a new version

Run the release checks from a clean checkout before preparing a version tag.

```bash
git status
npm ci
npm run download-wasm
npm run build
npm test
npm run check:package
```

`check:package` uses the npm registry to install the local tarball in a temporary project and audit its dependencies. It starts the packed server with and without optional packages, parses fixtures, and runs an offline model. It does not publish anything.

Use `npm version patch`, `npm version minor` or `npm version major` for the intended version bump. The [release workflow](.github/workflows/release.yml) runs on a `v*` tag. It publishes the platform packages first and repeats the checks through `prepublishOnly` for the main CLI. See [the release guide](docs/release-native.md) for trusted publishing and verification.

### What gets published

The `files` field in `package.json` controls the distribution.

- `dist/` — compiled JavaScript, the bundled Prisma parser and its dependency notices, and the CPU repair manifest and lock
- `dist/parser/languages/` — the only published copy of the tree-sitter grammars. Source checkouts keep their build inputs in `src/parser/languages/`.
- `rules/` — platform-specific agent rules (codesift.md, codesift.mdc, codex.md, gemini.md)
- `hooks/` and `postinstall.mjs` — host integrations and installation entry point
- `README.md`, `LICENSE`

### After publishing

Users update with:
```bash
npm update -g codesift-mcp        # Update package
codesift setup all                 # Update rules files to latest version
```

`codesift setup all` rewrites old `npx` / `dist/server.js` MCP entries to the
current absolute `codesift-mcp` bin path.

### Checklist before publishing

- [ ] `npm run build` — 0 TypeScript errors
- [ ] `npm test` and `npm run check:package` pass
- [ ] `rules/codesift.md` updated if hints or tools changed
- [ ] `src/instructions.ts` updated if rules changed (compact version)
- [ ] `README.md` updated if features added
- [ ] `CLAUDE.md` updated if architecture changed
- [ ] Version bumped via `npm version`
- [ ] Changes committed and pushed to GitHub

## License

BSL-1.1

<!-- Evidence Map
| Section | Source file(s) |
|---------|---------------|
| Tool count (146) | src/register-tools.ts (TOOL_DEFINITIONS array, 51 in CORE_TOOL_NAMES, 95 discoverable) |
| Quick install | package.json:bin (line 8-11) |
| Quick start | src/cli/commands.ts |
| Benchmark | benchmarks/ directory, previously measured |
| Performance features | src/tools/index-tools.ts (mtime), src/tools/search-tools.ts (detail_level, token_budget), src/search/bm25.ts (centrality), src/server-helpers.ts (cache, dedup, guards) |
| CLI commands | src/cli/commands.ts:1-515 |
| MCP tools | src/register-tools.ts (all tool definitions) |
| Anti-patterns | src/tools/pattern-tools.ts |
| MCP setup | manual configs verified |
| Semantic search | src/search/semantic.ts, src/config.ts:40-47 |
| Configuration | src/config.ts:36-72 |
| How it works | src/search/bm25.ts, src/parser/, src/storage/watcher.ts, src/server-helpers.ts |
| Glob support | src/utils/glob.ts (picomatch) |
| LSP bridge | src/lsp/lsp-client.ts, src/lsp/lsp-manager.ts, src/lsp/lsp-servers.ts, src/lsp/lsp-tools.ts |
| Secret scanning | src/tools/secret-tools.ts, @sanity-labs/secret-scan (package.json) |
| Languages | src/parser/parser-manager.ts, src/parser/extractors/ (incl. kotlin.ts) |
| Kotlin support | kotlin.ts, graph-tools KEYWORD_SET, complexity when/?.let, test-file Test.kt, lsp-tools .kt, import-graph FQN, route-tools Ktor/Spring, pattern-tools 6 anti-patterns |
| PHP/Yii2 support | src/parser/extractors/php.ts (+ PHPDoc @property/@method synthesis), src/tools/php-tools.ts (6 tools: resolve_php_namespace, trace_php_event, find_php_views, resolve_php_service, php_security_scan, php_project_audit), src/tools/project-tools.ts (Yii2Conventions), src/tools/route-tools.ts (findYii2Handlers, findLaravelHandlers), src/tools/pattern-tools.ts (8 PHP anti-patterns), src/tools/graph-tools.ts (PHP method call detection), src/utils/import-graph.ts (PHP require/include + PSR-4 cross-file edges via resolvePhpNamespace), src/utils/walk.ts (BACKUP_FILE_PATTERNS auto-exclusion), src/parser/parser-manager.ts (error recovery try/catch), src/lsp/lsp-servers.ts (Intelephense), scripts/download-wasm.ts (tree-sitter-php@0.23.12) |
| Development | package.json:scripts (line 19-28) |
| Git URL | package.json:repository (line 62-64) |
-->

## Low-memory / multi-session (teams, 16–24GB machines)

Each editor session (Claude Code/Cursor/Codex window) can spawn its **own**
stdio `codesift` server process, and each loads per-repo embeddings into its own
RAM. On big repos (GB-scale embedding files) several windows can exhaust memory on
smaller machines. Controls:

```bash
# Prefer one shared daemon for many editor windows.
codesift serve
codesift setup all --http

# Clean up stale helper MCP processes left by closed sessions.
codesift cleanup-processes
codesift cleanup-processes --dry-run
```

| Env var | Effect | Default |
|---------|--------|---------|
| `CODESIFT_DISABLE_LOCAL_EMBEDDINGS=1` | **Lite mode** — never load embeddings into RAM (semantic search off; `search_text` + `search_symbols` + tree-sitter still work). Footprint drops to hundreds of MB. Best for 16GB machines. | off |
| `CODESIFT_MAX_EMBEDDING_MEM_MB` | Cap resident embedding RAM; least-recently-used repos are evicted (and lazily reloaded) above the budget. | `1024` |

Set these in the `env` block of your MCP client config (e.g.
`mcpServers.codesift.env`). The shared HTTP daemon (`codesift serve`) loads
embeddings **once** for all windows and avoids per-session duplication.
