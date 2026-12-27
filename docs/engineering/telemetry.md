# Telemetry and usage logs

Background, measurements and incident history. The binding rules are summarised in `CLAUDE.md`.

### Multi-host usage telemetry (NEW)
Every usage.jsonl entry now carries `host` (os.hostname(), override via `CODESIFT_HOST_TAG`). Logs pulled from other machines into `~/.codesift/usage-remote/<host>.jsonl` (see `scripts/sync-usage-remote.sh` + cron) are merged by `usage_stats` (new `host` filter param, `hosts` breakdown in stats/report) and by the dashboard (Usage by Host section on /analytics). Entries predating the field inherit the local hostname or the remote file's name stem.

**Pulling is not enough once work moves to a second machine (2026-10-01).** Measured here: the
sessions host had 2,358 entries of its own (host-id `ryzen-dev`, 1,684 of them that day) and the Mac
had **no `usage-remote/` directory at all** — nothing was scheduled anywhere, so every analysis of
"what this fleet does" was silently one machine's. `--both` (or `CODESIFT_SYNC_BOTH=1`) adds the push
direction: this machine's log lands on the peer as `usage-remote/<our host-id>.jsonl`.

One scheduler does both directions on purpose. The pair cannot be symmetric — the Mac runs no sshd
(the sessions host gets `connection refused` on :22), so only the machine that can reach the other
can initiate. The push writes **only** into the peer's `usage-remote/`, never its `usage.jsonl`, and
refuses a peer whose `host-id` equals ours, because a host appearing in its own remote dir makes
every reader count those calls twice. Verified after the first run: 0 duplicate
`(ts, tool, session_id)` between the local log and the pulled file.

Cost is in the delta, not the file: a repeat push of a 44.8 MB log sent **66 bytes in 6.4 s**, so no
append-mode optimisation is warranted (`--append` measured 5.2 s — the difference is the SSH
handshake, and it would trade atomicity for nothing).

**The hub also relays.** Pushing only our own log makes a star that only the hub can read: measured
2026-10-01, the Mac saw 4 hosts and the sessions host saw 2, because the farm hosts' logs reach the
hub and stop there. `--both` therefore fans out every file already pulled into `usage-remote/`,
skipping the one belonging to that peer (the double-count guard, applied to the filename). After it,
all four machines report the same fleet; the two farm hosts have no `codesift` on PATH for `tf`, so
verify those by their `usage-remote/` contents rather than by `codesift stats`.

**The peer list is the ssh ALIAS, and on a farm host the alias decides whether you find the data at
all.** codesift runs as `tf` on waw-tf and ryzen-tf — `/home/tf/.codesift`, 160 and 63 entries — and
root's home there has no `.codesift` whatsoever, so syncing through the `waw` / `ryzen` (root)
aliases finds nothing and reports success. Measured 2026-10-01:

| alias | login | tailnet | log | host tag |
|---|---|---|---|---|
| `ryzen-dev` | `greglas@ryzen-old-1` | 100.126.186.15 | `~/.codesift` | `ryzen-dev` |
| `ryzen-tf` | `tf@ryzen-tf` | 100.108.105.19 | `/home/tf/.codesift` | `ryzen-tf` |
| `waw-tf` | `tf@waw-tf` | 100.88.49.119 | `/home/tf/.codesift` | `waw-tf` |

**Identify these boxes by tailnet address, never by `hostname`:** ryzen-old-1 still answers
`ryzen-tf` after the hardware swap, so two different machines report one name — and the one whose
name is wrong is the one most sessions run on. Its codesift rows are correct only because
`<dataDir>/host-id` there says `ryzen-dev`; anything deriving a tag from `hostname` (zuvo's retro
sender does) labels it `ryzen-tf`.

## Host identity

`os.hostname()` is **not stable on macOS** — it follows DHCP/network state. One
Mac produced four identities in `usage.jsonl` (`greg-m5`, the `.local` name,
`Mac`, and a bare IP), splitting its own stats four ways. `resolveHostTag`
(`storage/usage-tracker.ts`) now freezes the identity in `<dataDir>/host-id` on
first use. `CODESIFT_HOST_TAG` still wins when set, but it is not sufficient on
its own: a GUI app launched before `launchctl setenv` never sees it, which is
why 1,109 of 1,370 calls on 2026-07-30 were still tagged `Mac` despite the
LaunchAgent being in place since 16 July.

## The collector address was env-only, so half the pipeline talked to a host nobody reads (2026-10-01)

The collector moved to waw-tf on 2026-09-07. The uploader's address is `DEFAULT_TELEMETRY_URL`
(`100.103.91.24`, the old box) overridable **only by `CODESIFT_TELEMETRY_URL`** — and an env var
cannot be made to reach every launch path, which this project already learned with host tags
(1,109 of 1,370 calls mis-tagged with the LaunchAgent in place). Result, measured a month later:

- `/ingest/codesift` on waw-tf: **zero ingests in the whole container log**, newest stored file
  `2026-08-31.jsonl`, while `/ingest/zuvo` there was current.
- Senders were healthy and their watermarks advanced daily — to the OLD host, which is still live
  and had `2026-10-01.jsonl`. Nothing failed anywhere.
- `fleet-retro-pull` reads the codesift namespace **on waw**, so it re-reported the same "181 retros
  from 14 installs" every 2 h for a month. Frozen fleet intelligence that looks like a quiet period.

`endpoint()` now resolves **env → `config.json` → baked default** (`readStoredTelemetryUrl`, accepts
`telemetry_url` or `telemetry: { url }`, http(s) only, trailing slash stripped; a malformed value
falls through rather than throwing inside a fire-and-forget uploader). config.json is read by the
process itself, whatever launched it — which is the property an env var does not have. The baked
default is deliberately unchanged: moving it would redirect every anonymous install, which is a
product decision, not a config fix.

**Measuring the reader taught the lesson twice.** `fleet-retro-pull` transfers the whole namespace
every run. First measurement said 3.3 s — taken as `… | wc -c` with the pipe ON THE REMOTE, so
nothing crossed the network. The transfer the script actually performs: **136 s for 79.5 MB** at
load ~110, past its own 100 s wall, so it failed every run. Gzipping on the collector: **13.6 s,
7.1 MB, byte-identical after decompression** (`gzip -1 -c` remote, `gzip.decompress` local). After
that it returned **256 retros from 19 installs in 36 s** — the first movement in a month.

Carrying the history across is a copy, never a move: the old host keeps its files, and merging is
`sort -u` per day-file so re-running cannot duplicate rows.

### Anonymous retro rollups ride the codesift telemetry channel (0.14.0)

`/ingest/zuvo` is token-gated and its sender ships over SSH to a tailnet address, so it has exactly
ONE reporting install; `/ingest/codesift` is open and anonymous and has eleven. Retros therefore ride
the codesift L1 payload (`retros[]`, built in `telemetry/retro-aggregator.ts`, allowlisted in
`sanitizer.ts`). Five of the 17 retro columns — project, branch, commit sha, and the free-text note —
are **never read**, not read-then-scrubbed; anonymity by omission survives a format change, scrubbing
does not. Non-enum-shaped values collapse to `"other"` (retros.log is a plain text file anything can
append to). Medians, not sums, so total workload does not leak. The key is OMITTED when empty —
absent means "no zuvo installed", `[]` would mean "zuvo ran and produced nothing". The first-run
notice is the consent and `tests/storage/telemetry-retros.test.ts` fails if the payload can emit a
dimension the notice does not name.

## Reading the error telemetry — slice by version AND day, or you chase closed bugs

Per-tool rows are keyed by `day`, and installs report historical days going back months. Summing
them without slicing makes a **fixed** defect read as a live error rate forever. Measured
2026-08-12 while investigating `find_and_show`:

| slice | find_and_show error rate |
|---|---|
| all days, all versions | 14.1% (292/2067) — and one narrower cut read 69.7% |
| by version | v0.9.10 20.8% · v0.10.1 11.1% · **v0.10.2+ 0/49** |
| by day-of-data | Apr 0/8 · May 0/8 · Jun 0/15 · **Jul 292/2033** · Aug 0/3 |

Every error in the corpus predates `974f92c` (2026-07-16), which made `getBM25Index` resolve repo
names case-insensitively. Local `usage.jsonl` agrees: 73/606 before, **0/100 after**;
`get_context_bundle` 14/149 → 0/36. The tell that it was a name-resolution fault and not a broken
tool: under the very same repo string (`local/Rewards-API`), `get_file_outline` was 431/431 green
while the three BM25-backed tools were 0/84 — code-index tools resolved the name, the BM25 getter
did not. **A defect is live only if it appears on the current version within the last ~14 days.**

**The LOCAL log is sliceable by version only from 0.17.1 on.** Every entry now carries
`codesift_ver` (`trackToolCall`, and the hook writer in `src/cli/hooks/wiki.ts`). Before that it
carried none at all — measured 2026-09-16: 3,196 entries over 7 days, zero with a version — so the
rule above could be applied to the collector's rows and not to the corpus an owner actually reads
while debugging their own machine. Entries written earlier keep the gap; treat a missing
`codesift_ver` as "≤ 0.17.0", not as "current".

**Hook-written rows agreed with nothing until the same fix.** `logWikiEvent` built `host` from
`CODESIFT_HOST_TAG ?? hostname()` — its own copy of the rule, and the one writer that never read
`<dataDir>/host-id`. A hook is spawned by the client and inherits no launchd environment, so the env
var is always absent there and it fell through to `os.hostname()`, which on macOS follows DHCP: 10
`wiki_overview_injected` rows tagged `Mac` against 3,186 server rows tagged `greg-m5`, on one
machine whose `host-id` already said `greg-m5`. It now calls `resolveHostTag()` / `machineId()` and
stamps `machine` too. The persisted id exists exactly for the env-less process; a second copy of the
host logic is how one stops reading it.

Three things the log cannot tell you, all of which cost a full investigation:

- **`error: true` is a boolean.** `usage-tracker.ts:419` says "resultText is the error message", and
  it is — but only its *length* is used (`result_tokens`). The text never reaches the entry
  (line 450), so the error CLASS is unrecoverable after the fact.
- **`repo` on an errored call is not the repo that failed.** `resolveToolRepoArgs` injects a
  CWD-derived `repo` into every tool not in `TOOLS_WITHOUT_REPO` — including `index_file`, whose
  handler takes only `path` and ignores it. So "210 `index_file` errors in tgm-survey-platform"
  means *sessions whose cwd was that repo*, not *files of that repo*.
- **`args_summary` omits the argument that failed.** For `index_file` it carries `repo` and not
  `path`.

What is left to diagnose with: `elapsed_ms` (a ~2–3 ms failure is a fast pre-flight throw; a slow
one is a crash after the index loaded), the day/version slice, and reproducing the call.

**`empty_result_rate` was also wrong for `index_file`, `index_folder` and `describe_tools` before
2026-09-23** — 792 / 570 / 144 calls in a 14-day window, every one of them logged as empty. Same
cause as the `find_references` miss below: `extractResultChunks` knew none of those shapes, and an
unknown shape returns 0, which reads as *found nothing* rather than *nobody counted*. Indexing calls
cannot be empty at all. `tools`, `file_count` and the single-file `{file, symbol_count}` shape are
now counted; historical rows keep the artifact.

**`empty_result_rate` before 2026-08-12 is wrong for `find_references`** — do not read historical
rows for it. It derives from `result_chunks === 0`, and `extractResultChunks` matched
`references` only as an ARRAY while the batch path returns `Record<name, Reference[]>`, so every
batch call logged 0. The tell that this was a shape miss and not a real miss: the "empty" calls
carried a median of 2,076 result tokens against 232 for the "non-empty" ones — the bucket labelled
*found nothing* was ten times the size of the other. Fixed in `extractResultChunks`; entries
already written keep the artifact.

### `index_file` fast-throw surface (the current top live error, 8.8% / 289 calls / 5 installs)

Three ways it fails in ~3 ms, indistinguishable in the log:
1. `No indexed repo contains "<abs>"` — the path is outside every registered root. The PostToolUse
   hook fires on **every** Write/Edit, including scratchpads and `~/.claude`, so this is expected
   traffic, not a fault.
2. **Unguarded `stat` (`file-indexer.ts:79`)** — a missing path escapes as a raw
   `ENOENT: no such file or directory, stat '<abs>'`. Verified by direct call 2026-08-12.
3. `Failed to parse "<rel>"` — `parseOneFile` wraps its whole body in `try` and returns `null` on
   any throw, so unrelated faults surface under one message. Unsupported file types are NOT this:
   `biome.json` indexes fine (`symbol_count: 0, skipped`).

Deletion is the gap worth noting: `handleFileDelete` lives in the **watcher** only. `index_file` —
the path agents are told to use, and the one the CLI hook (`codesift postindex-file`, a fresh
process with no watcher) takes — has no deletion branch, so a removed file throws ENOENT instead of
being pruned from the index.

### The git-diff family fails on an unregistered worktree path (live, ~11%)

`resolveExplicitRepoInput` (`storage/registry.ts`) resolves an absolute `repo` to **any registered
repo that is an ancestor of it**, longest root winning. An unregistered worktree therefore binds to
its parent checkout, and `diffOutline`/`changedSymbols`/`impactAnalysis`/`reviewDiff` all run
`runGitDiff(index.root, …)` — i.e. `git` executes in the parent, where a worktree-branch ref does
not resolve. Post-`974f92c` rates, local, split by whether `repo` was a path or a registry name:

| tool | path-as-repo | name-as-repo |
|---|---|---|
| `changed_symbols` | 10.1% (15/149) | 3.9% |
| `diff_outline` | 11.3% (17/150) | 2.4% |
| `impact_analysis` | 11.3% (25/221) | 5.8% |
| `review_diff` | 11.3% (22/195) | 3.1% |

All four landing within 1.2 points of each other is the signature of one shared resolver, not four
bugs. **Absolute paths are not the problem in general** — across all tools they error at 1.5%
(132/8805), *below* registry names at 2.0%; the fault is specific to ancestor-binding plus git.
For index-reading tools this is the familiar H19 (a confidently wrong answer about someone else's
tree); for the git tools it is a hard `Git diff failed: …` that never names the real cause.
`trace_call_chain` is the opposite shape — 15.8% on names vs 9.3% on paths, consistent with
"symbol not in index" rather than a resolution fault — so do not fold it into this cluster.

## `plan_turn` follow-through (measured 2026-12-25)

**`session_id` is a server process, not a conversation.** The shared daemon writes one id for every
client, so "the next three calls of the session" mostly belong to other conversations. 650 of the 677
`plan_turn` calls with recommendations in the last 70 days came from processes serving 5+ repos.
Follow-through below therefore counts the next non-`plan_turn` calls **on the same repo** in the same
process within 30 minutes. That is still an approximation: two conversations in one repo look like one.

Mac + ryzen-dev, 0.26.0 to 0.26.12; 573 of the 677 calls had any same-repo follow-up:

| Slice | n | a recommended tool in the next 3 | within 30 min |
|---|---|---|---|
| all | 573 | 10.6% | 25.0% |
| 0.26.12 | 192 | 15.1% | 38.5% |
| 0.26.4 | 78 | 10.3% | 12.8% |
| 0.26.2 | 71 | 7.0% | 9.9% |
| 0.26.0 | 139 | 10.1% | 25.2% |

By week the next-3 rate moves between 2% and 17% (n = 23 to 90) with no step at a release.

By reachability, per recommended tool (3,579 slots): core tools 5.4% used in the next 3 (n = 595);
hidden tools already called or revealed in that process 3.4% (n = 803); hidden tools not seen before
0.1% (n = 2,181, 3 uses). `plan_turn` enables what it recommends, but a client sees that only after it
re-reads `tools/list`. The log does not record whether it did, so "ignored" and "not callable" cannot
be separated.

By tool: `review_diff` 17% next-3 and 41% in 30 min (n = 93), `changed_symbols` 10% / 27% (n = 59),
`index_folder` 9% / 9% (n = 208). The database and boundary tools fill most lists and are almost never
used: `sql_audit` 0 / 4% (n = 257), `analyze_prisma_schema` 0 / 2% (n = 206), `check_boundaries` 0 / 2%
(n = 185). Rank 1 is used 4.7% of the time in the next 3 (n = 573), ranks 2 to 10 between 0.3% and 2.8%.

This shows long lists with a rarely used tail, not a proven ranking defect: whether those tools fitted
the task is not in the log. A conversation id in the log would have to come first.
