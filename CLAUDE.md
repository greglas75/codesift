## Tech Stack
TypeScript | Vitest | tree-sitter | BM25F + semantic search | LSP bridge | Rust core via napi-rs (ADR-006, optional)

**This file holds rules only (keep it under 30,000 characters).** Measurements, incident history and
rationale live in `docs/engineering/`. Read the matching file BEFORE changing that area, and add new
findings there; add a line here only when it changes what an agent must do.

| Working on | Read first |
|---|---|
| `crates/`, `src/native/`, native packages | `docs/engineering/rust-core.md`, `docs/adr/ADR-006-rust-core-napi.md`, `docs/release-native.md` |
| index store, overlays, worktrees, walker, import graph, symbol ids, `prune`, registry | `docs/engineering/indexing-and-storage.md` |
| BM25, conversation index, any cache or memory budget | `docs/engineering/search-and-memory.md` |
| `codesift serve`, timeouts, restarts, client transport (Codex, Cursor, Antigravity) | `docs/engineering/daemon-operations.md` |
| `usage.jsonl`, collector, host tags, reading error rates | `docs/engineering/telemetry.md` |
| tool visibility, instructions, hooks, wiki, response size, MCP protocol, `dup-check` | `docs/engineering/hosts-and-protocol.md` |
| where code lives, tool categories, language tiers | `docs/engineering/source-map.md` |

## Rust core (ADR-006)

- MCP layer and tools stay TypeScript. Every native component keeps its TS implementation; the binary is optional.
- Build with `npm run build:native` (not part of `npm run build`). It installs by RENAME: never `cp` a new
  `.node` over the old one, macOS SIGKILLs every process that has it mapped (exit 137, no message).
- `CODESIFT_NATIVE=auto|0|1`, plus `CODESIFT_NATIVE_<STORE|BM25|PARSER>`. `1` = required (load failure throws).
- `codesift_core::ABI_VERSION` must equal `NATIVE_ABI` in `src/native/index.ts`; bump both on any change to an
  exported function.
- ⛔ **Two SQLite copies must never open one file in one process** (lost writes). Never `import("node:sqlite")`
  for a database in `src/`: use `loadSqliteCtor()`. Only exception: `daemon-lock.db`.
- Change a ported component in both TS and Rust and run its parity script (`scripts/native-*-parity.ts`,
  `scripts/overlay-parity.ts`); positions are UTF-16 code units. Never return one JSON string per result.
- The Rust store embeds the overlay SQL: after changing it, rebuild the addon.
- Toolchain pinned to 1.99.0. Rust checks run on the farm: `rt rust`. The darwin addon builds only on a Mac
  (`TF_ALLOW_LOCAL=1 npm run build:native`).

## Index and storage

- The index is a per-repo SQLite database (`<hash>.index.db`, WAL). JSON is the fallback on Node < 22.5 and the
  rollback target (`CODESIFT_INDEX_BACKEND=json|sqlite`). Existing `.json` files are never deleted.
- Change single files with `saveIncremental` / `removeFileFromIndex`, never a load + `saveIndex` cycle.
- Tools query the store for the rows they need; do not materialise a whole index in new code (ADR-004). Do not
  "fix" load time by omitting `source` by default or with a lazy getter.
- `sqliteCtor` lives only in `storage/sqlite/runtime.ts` and `connections` only in `connection.ts`: re-export, never
  re-declare. `storage/sqlite-index-store.ts` is a re-export facade with an explicit list, never `export *`.
- `node:sqlite` is synchronous: page large reads through `readTablePaged` (pages sized by time).
- Changed what an extractor emits → bump its `EXTRACTOR_VERSIONS` entry. Changed a cache format → bump its version.
- A linked worktree has its own registry name (`local/<repo>@<worktree>`) and its index is an overlay on a shared
  read-only `base-<hash>.db`. Never write to a base. The overlay's triggers need SQLite 3.53+ (Node 24); test the
  decline path on Node 22.16 with `CODESIFT_NATIVE=0` when touching it (newer Node 22 skips that test).
- The walker honours `.gitignore` (`CODESIFT_RESPECT_GITIGNORE=0` turns it off).
- `index_folder` may return `status: "rejected_partial"`: the old index was kept. Read `reason` and `hint`.
- Symbol ids are not unique. `getSymbol(s)` throw `AmbiguousSymbolIdError` (test with `isAmbiguousSymbolIdError`,
  not `instanceof`); searches return the hit plus `id_ambiguity`.
- Import graph: `typeof import()` is type-only, computed specifiers are skipped, mocks are edges with `mock: true`.
- Every large-artifact writer calls `cleanupOrphanTempFiles`; a new temp-name shape must be known to
  `writerPidIsAlive`.
- `prune` is two-pass and the daemon runs it itself (outcome in `<dataDir>/auto-prune.log`). In a dry run read
  `stale_repos` for the next pass and `freed_gb` for this pass. `index_path` is an identifier, its `.json` file is
  normally absent. Dropping a repo means deleting its `<hash>.*` artifacts, not its registry row.

## Caches and performance work

- Every in-process cache needs a byte budget, eviction and revalidation, priced by the shared helpers in
  `search/bm25.ts`. `/health` → `caches` shows entries and priced bytes; watch a series, not one sample.
- When deleting an invalidation, check what else relied on it as its only eviction.
- Measure in the condition the code will run in. `index_file` percentiles are dominated by unchanged-file
  short-circuits and say nothing about the cost of a changed file.
- After writing an index, stamp the BM25 header with the `updated_at` read back from the database.
- Budgets: `CODESIFT_MAX_INDEX_CACHE_MB`, `CODESIFT_MAX_EMBEDDING_MEM_MB` (RAM-scaled defaults). Under 24 GB RAM
  the local embedding model is off unless `CODESIFT_DISABLE_LOCAL_EMBEDDINGS=0`.

## Shared daemon (`codesift serve`, launchd `com.codesift.daemon`, port 7077)

- **Restart ONLY a wedged daemon, never because a tool timed out.** Wedged = `/health` does not answer for a
  minute. `status: "busy"` is load. A restart kills the in-flight calls of ~50 sessions.
- Before restarting, read the boot trace in `daemon.err.log`: a slow start is not a wedge. Recovery is
  `launchctl unload` + `load` of the plist (not `kill`, not `kickstart -k`), then probe a real `tools/call`.
- Diagnose with `ps -o state=` (`U` = blocked on disk, `R` = CPU), the PID across checks (crash-loop) and
  `~/Library/Logs/DiagnosticReports/node-*.ips` (OOM). Check host load first.
- On this Mac Bitdefender and Spotlight already exclude `~/DEV`: do not recommend excluding them.
- After `npm i -g . --ignore-scripts` restart the daemon before clients reconnect. Without `--ignore-scripts`,
  `postinstall` rewrites client configs back to stdio.
- `indexFolder` and embedding run in child processes in the daemon; keep heavy synchronous work off its thread.
- Budgets: 300 s per tool, 600 s for whole-repo analyses, 60 s for `search_text`. An `INCOMPLETE` reply lists what
  is unfinished: narrow the scope and retry.
- The daemon learns the caller's directory only from `?cwd=` in the URL, so an HTTP entry is per project. Probe
  every MCP client before choosing its transport: Cursor expands `${workspaceFolder}`, Antigravity does not (stdio).
- Codex: `env` on an HTTP entry breaks its whole config file, and a project `url` cannot override a global `command`.
  `com.codesift.codex-approval-guard` rewrites `~/.codex/config.toml`; its arguments need `--http`.

## Telemetry

- **Slice error rates by `codesift_ver` AND day.** A defect is live only if it appears on the current version within
  the last ~14 days. On an errored call `repo` is derived from the CWD, not the repo that failed.
- A new result shape must be counted in `extractResultChunks`, or its calls are logged as empty.
- Get the host tag from `resolveHostTag()`, never `os.hostname()`. Identify fleet machines by tailnet address.
- The collector URL resolves env → `config.json` (`telemetry_url`) → built-in default.
- Never read free-text or identifying retro columns into the anonymous payload; the first-run notice must name every
  dimension that is sent.

## Tools, hosts and hooks

- Only 51 core tools of the 150 tools are listed; the rest are found with `discover_tools(query=)` and
  `describe_tools(names=, reveal=true)`. Framework tools auto-enable from signal files at CWD
  (`FRAMEWORK_TOOL_GROUPS`, `detectAutoLoadTools`).
- **Do not grow `CORE_TOOL_NAMES`**: a longer default list cut adoption on Claude Code by over 90%. Hosts with a
  frozen tool list (Codex) get every relevant tool at `initialized` through `FROZEN_TOOL_LIST_PLATFORMS`.
- Probe a client handshake with `env -u CLAUDE_CODE_ENTRYPOINT`, or the result describes Claude Code.
- `CODESIFT_INSTRUCTIONS_SERVER` must fit 2,048 characters; the full manual is the `initial_instructions` tool.
- stdio goes through `serveStdio`, not `server.connect`: both protocol eras must work.
- The package is ESM: never a bare `require()` in `src/` (vitest hides the failure); use `createRequire`.
- Repeat source is replaced by a pointer on stdio only. Checking and recording are separate steps: call
  `commitDelivered` after the whole reply is built, and never cache a pointer response.
- Claude Code hooks are installed in `~/.claude/settings.json`, need `--stdin`, and must fail open.
- `codesift dup-check` shares its clone definition with `find_clones` (`clone-tools.ts`); keep one definition.
- The wiki regenerates itself after structural edits (`CODESIFT_WIKI_AUTO_REGEN=0` turns it off).

## Language support

- Full symbols: TypeScript/TSX, JavaScript, Python, Go, Rust, **Kotlin** (not a stub), Gradle KTS, PHP. Generic
  extractor: Java, Ruby, CSS. Narrower: Astro, Prisma, Markdown, SQL. Everything else is text only.
  Source of truth: `EXTENSION_LANGUAGE_MAP` in `parser-manager.ts`; per repo, `index_status`.
- A stale index means run `index_folder(path=<root>)` once, not fall back to grep.
- `analyze_complexity` is regex over each symbol's source in every language: a ranking signal, not an AST score.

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

H19 fires once per repo per session, only when a BARE name or an absolute path resolves to another tree.

## Release & Install

### Building and publishing a new version

Release from a clean worktree off `origin/main`: `npm version` refuses while another session has uncommitted files
in the shared checkout, and a release commit must never include them.
```bash
npm version patch --no-git-tag-version              # or minor / major; no commit, no tag
git add package.json package-lock.json CHANGELOG.md # explicit paths only, never -A
# commit → PR → merge, then tag the merge commit:
git tag v<version> <merge-sha> && git push origin v<version>   # release.yml builds, tests and publishes to npm
```
Another session may take the number: check `git tag` and open PRs first. Deploying to our machines:
`docs/engineering/daemon-operations.md`.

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
   - `CLAUDE.md` (rules, tool count) and `docs/engineering/source-map.md` (architecture, tool breakdown)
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
