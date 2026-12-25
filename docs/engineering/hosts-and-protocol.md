# Hosts, protocol, hooks and tool visibility

Background, measurements and incident history. The binding rules are summarised in `CLAUDE.md`.

### H19 fires on a BARE name only, and once per repo per session (2026-09-23)

The hint's premise is "you were handed a tree you did not ask for", and it used to fire whenever the
resolved root differed from the CWD's tree — including when the caller had named the tree by its own
suffixed registry name. Measured over 14 days: **2,721 firings, 2,678 of them (98.4%) on a
`local/x@worktree` name**, none on a path, and `search_text` calls carrying H19 came back empty LESS
often than calls without it (19.1% vs 23.8%) — the opposite of a wrong-tree answer. The advice was
wrong too: `index_folder(path=<cwd>)` names the caller's tree, not the one it asked about.

A `@` suffix now suppresses it (`callerNamedThisWorktree`), and the warning is emitted **once per
caller tree and repo per session** (`SessionState.h19EmittedFor`, an LRU of 200 pairs because the
daemon outlives every session). The caller's tree joined the key on 2026-12-25: the daemon has one
session state for all its clients, so a mute keyed by repo alone let the first worktree's warning
silence every other worktree of that repo. The cap itself never mattered: over 60 days the busiest
of the 152 processes that emitted H19 warned about 18 repos. Two conversations in the SAME worktree
still share one warning; the daemon has no conversation id to tell them apart. One 26-hour session had collected **932 copies**, all after its own first
`index_folder` — it was working across several trees of one repo on purpose. What still warns, and
is the whole point: a **bare** name resolving to the main checkout while the CWD is a linked
worktree, and an absolute path binding to a registered ancestor.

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

## Who acts on the MCP tool annotations (checked 2026-12-25)

`src/register-tools/annotations.ts` sends `readOnlyHint`, `destructiveHint`, `idempotentHint` and
`openWorldHint` for every tool. Both main clients act on them, so a wrong class changes behaviour.

**Claude Code, documented** (code.claude.com/docs: `mcp`, `agent-sdk/custom-tools`, `agent-sdk/typescript`):
- `readOnlyHint: true`: calls run in parallel with other read-only calls.
- `readOnlyHint` or `idempotentHint`: a call that was pending when an HTTP connection closed may be
  repeated once on a new connection. A non-repeatable tool marked idempotent could therefore run twice.
- `destructiveHint: true`: for a tool with the SDK's `always_ask` policy, auto mode's classifier does
  not approve the call in place of the callback. The docs name no effect on ordinary permission
  prompts: those follow allow/deny rules and the permission mode. `openWorldHint` has no documented effect.

**Codex, read from the source** at `rust-v0.180.0` (commit `cc8ab2ea`), the version installed here:
- Parallel calls: `readOnlyHint: true`, or `supports_parallel_tool_calls` on the server
  (`core/src/tools/handlers/mcp.rs`, `supports_parallel_tool_calls`).
- Approval in the `auto` tool mode (`core/src/mcp_tool_call.rs`, `requires_mcp_tool_approval`): read-only
  never asks; otherwise it asks when `destructiveHint` or `openWorldHint` is true, and a MISSING hint
  counts as true. Mode `writes` asks for everything not read-only, `prompt` always, `approve` never.
  The session's approval policy and permission profile can waive the prompt before this check.
- So in `auto` mode the external writers (`index_folder`, `index_repo`, `index_conversations`,
  `plan_turn`) and the destructive tools (`rename_symbol`, `invalidate_cache`) are eligible for a
  prompt, while search tools and `index_file` are not. `idempotentHint` is not used for approval.
- The published docs (developers.openai.com/codex/agent-approvals-security) confirm only that a
  destructive annotation requires approval and that a read-only one takes priority.

**Not measured:** nobody has watched a live prompt or timed parallel calls in either client; that
needs an interactive session with a changed permission configuration.
