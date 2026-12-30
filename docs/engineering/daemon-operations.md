# The shared daemon: operation and incidents

Background, measurements and incident history. The binding rules are summarised in `CLAUDE.md`.

## Operating the shared daemon

To let the OS select a port at bind time, use `codesift serve --port 0` or set
`CODESIFT_HTTP_PORT=0` for the standalone HTTP server. The CLI writes the bound port to
`daemon.port` in the data directory. The standalone server prints its URL on stderr.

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

**A stopping daemon finishes the calls it is running (2026-12-25).** On SIGTERM, SIGINT or SIGHUP it refuses
new connections, waits up to 5 s for calls in flight, cuts what is left, then exits (7 s at most); a second signal exits at once. Until
0.26.12 `server.ts` installed an exit handler on import, ahead of the daemon's own, so every restart
reset all calls in flight. The log shows it as `parent gone (SIGTERM)`: 13 of the 16 boots in the
retained logs that day followed one, and none followed an out-of-memory abort or an uncaught error.
Boot and shutdown lines now carry a timestamp, so a client's ECONNRESET can be matched to a restart.

**SessionStart says when the daemon is down.** If the entry Claude Code uses for the project is HTTP and
its port refuses the connection, the hook says so instead of announcing the tools. A slow answer does
not count as down.

## Deploying a release to the Mac and ryzen-dev

Wait until npm shows the version for `codesift-mcp` AND `@codesift/core-<platform>`; a restart cuts every call in
flight, so do it once per release.

- **Mac:** `npm i -g codesift-mcp@<version> --ignore-scripts --prefer-online`, then `launchctl unload` + `load` of the
  plist.
- **ryzen-dev:** `systemctl --user start cc-update.service` installs the latest version and restarts the daemon (log:
  `~/.local/state/cc-remote/update.log`).
- **Check:** `/health` shows the version on both. Then search once in the largest repo: its saved text index belongs to
  the old version and is rebuilt by the first search (12-29 s for rdesigner).
- Never print the daemon's plist or environment (`plutil -p`, `launchctl print`, `systemctl show`): they hold API keys.
  To compare a key, compare it inside a script and print only yes or no.

## ryzen-dev: a lost call may be the memory guard, not the tool (2026-12-30)

`codesift-restart.timer` checks every 10 minutes and restarts the daemon when it stays over 8 GB (anonymous memory +
swap) at two checks in a row. That was 40-60 restarts a day from 2026-12-28, each cutting the calls in flight. Look
there first: `journalctl --user -u codesift-restart.service`. The default cache budgets alone exceed that limit on this
host: call graphs and vectors get RAM/32 each, about 6 GB. Open: B-20261230-DAEMON-MEM-GUARD-LOOP in
`memory/backlog.md`.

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

## Which clients can actually use the shared daemon (2026-08-27)

The daemon learns the caller's directory from `?cwd=` in the URL. It asks the client for its roots in
one case only: that directory no longer exists (next section). **One URL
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

### A pinned directory that no longer exists (2026-12-25)

`setup --http` run inside a git worktree used to pin that worktree, and the entry outlived it. The
daemon treated a dead `?cwd=` as "none given" and resolved the repo from its own directory.

- **Setup** pins the main checkout in every config kept in the home directory. Claude Code 2.1.358 files
  a project under its main checkout even when started in a linked worktree or a subdirectory
  (measured), so `setup claude --http --project` writes that entry. Codex's project file lives in the
  worktree and is deleted with it, so it keeps the worktree path. For JSON configs, setup requires
  existing `mcpServers` and any project sections it edits to be objects. It reports the file and
  offending key before writing if a section has another type.
- **The daemon** never guesses. A call that needs a directory (no `repo=`, or `index_file` with a
  relative path) asks the client for its roots and uses the answer only when it is exactly one existing
  directory; the reply says which directory was used. Several roots, none, or no answer within 3 s is
  an error that names the dead path. The answer is not cached. Calls with `repo=` are unaffected.
- **`codesift doctor`** lists entries that name a missing directory and changes nothing.
  It accepts a workspace placeholder only when the first `cwd` value contains the literal text.
  A percent-encoded placeholder reaches the daemon unexpanded.
  `unused_entries` belong to projects that are gone too, so no session reaches them.

Claude Code 2.1.358 answers in both protocol eras: `roots/list` on the SSE stream (2025-11-25) and
`input_required` (2026-07-28), with one root, its working directory. Codex and Antigravity answer `[]`,
so there a dead path stays an error until the entry is fixed.

Known limit: with the main checkout pinned, the daemon cannot tell that a Claude Code session runs in a
linked worktree, so it answers from the main checkout without H19. Pass `repo=` in a worktree.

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
- **Declaring `roots` is not evidence of answering it.** The daemon therefore uses roots only as a
  fallback for a dead `?cwd=`, never as the normal source of the directory.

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
