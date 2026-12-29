# BM25 caches, conversation index and memory

Background, measurements and incident history. The binding rules are summarised in `CLAUDE.md`.

## Memory controls (low-RAM / multi-session)
- **Auto-lite by total RAM (default, `config.ts`)**: on machines with **< 24 GB** total RAM, the local embedding model (nomic via onnxruntime, ~1–1.5 GB resident) is **not loaded by default** — this was previously the manual `CODESIFT_DISABLE_LOCAL_EMBEDDINGS=1` recommendation, now automatic so codesift stops OOM-ing small machines out of the box. BM25 + tree-sitter symbols still work; only semantic embeddings go dark. Logged once on startup. Override: `CODESIFT_DISABLE_LOCAL_EMBEDDINGS=0` forces the model on regardless of RAM (`=1`/`true` still forces lite on any machine); a remote provider (Voyage/OpenAI/Ollama) sidesteps the local model entirely.
- **Stdio server exits on client disconnect (`server.ts`)**: the MCP stdio server exits on transport-close / stdin-EOF / SIGTERM. Before this, a dead Claude/Codex left the server orphaned under launchd forever, holding 1–4 GB each — the root cause of "codesift is killing my machine" (one box had 51 procs / 30 GB / 202% CPU). The HTTP daemon (`codesift serve`) is unaffected (stdin handlers are stdio-only).
- `CODESIFT_MAX_EMBEDDING_MEM_MB` — resident embedding-**cache** budget; explicit value wins, otherwise **RAM-scaled default** (≤16 GB → 256 MB, ≤32 GB → 512 MB, else 1024 MB). LRU-evicts per-repo embeddings over budget; `getEmbeddingCache` pins the in-use repo. `loadEmbeddings` streams the ndjson (no whole-file slurp). Shared HTTP daemon (`codesift serve`, load-once) live — see docs/specs/2026-06-22-shared-server-memory-plan.md.
- `CODESIFT_MAX_INDEX_CACHE_MB` (**ADR-004**) — resident index-**cache** budget, same RAM-scaled tiers as the embedding budget. Replaces a bound on entry COUNT (`CODESIFT_MAX_CACHED_INDEXES`, kept as a secondary cap), which priced a 349 MB index and a 2 MB one identically — "at most three indexes" permitted ~1 GB of long-lived heap. Footprint is tallied by the SQLite loader as it walks the rows (one addition per row, no extra query); other backends fall back to constants calibrated from a `heapUsed` delta on the real 240k-symbol index. Both constants are rounded **up** — over-reporting costs a re-read, under-reporting silently breaks the budget (measured overshoot 9.4%). The most recently loaded index is never evicted, even if it alone exceeds the budget, or every call would re-read and re-evict it.
- **Load *time* is a separate problem, mostly fixed in 0.21.0** (ADR-004 stage 2). Measured on the 240k-symbol index: 349 MB resident, of which `source` is 185 MB (45%) — but omitting `source` makes the load only 2% faster, because the cost is constructing 240k objects, not attaching strings. Fixing it means tools querying the DB for the rows they need instead of materialising the index: **348 call sites in 150 files** at the start; 0.21.0 moved ~125 of the remaining ~160, and what is left (call graph, ranked `search_text`, `review_diff`, `plan_turn`, a few helpers typed `CodeIndex`) is listed in ADR-004. Do NOT "fix" it by omitting `source` by default (hands `undefined` to ~60 files that read it, indistinguishable from a symbol with no source) or by a lazy getter (`JSON.stringify` skips prototype getters — source would vanish from serialised responses; own accessors on 240k objects force dictionary mode).

## A stdio server ran out of heap because its caches were sized by RAM (2026-12-29)

On the 128 GiB Mac, V8 reported a 4,288 MiB limit for stdio. The RAM tier alone allowed
4,096 MiB per index cache. Each of the storage and tool index caches now gets at most
one eighth of the V8 limit, as does TypeScript BM25. Conversation BM25 gets a quarter
of that share. Counting both index caches separately gives 536 + 536 + 536 + 134 MiB,
or 40.625% of the heap. The 32 GiB daemon keeps its 4,096 MiB tiers. Explicit overrides
and the rule that retains the newest entry can exceed these defaults.

Rust postings, call graphs, native vector sets and typed-array embedding payloads keep
their RAM budgets. Store-backed native BM25 resolves hits on demand. Native conversation
search retains JavaScript symbols, so the heap check estimates those rows separately.
Conversation persistence explicitly builds TypeScript maps even with the addon loaded.

## `process.exit()` aborts once an ONNX session has run (2026-12-29)

Exit code 134 and a crash report, on Node 24 and 26, with a one-node model. A process that must stop at
once calls `exitNow()` (`utils/exit-now.ts`), which uses SIGKILL when ONNX Runtime is loaded. The one-shot
CLI drains and exits by itself instead (`cli.ts`).

## The heap had a second BM25 cache with no bound at all (2026-09-27)

The daemon reached **15,194 MB of a 16,384 MB heap** while every documented cache budget summed to
about 3.3 GB. Attributing that took an afternoon, because `/health` reported heap TOTAL and nothing
about who held it. Two things the investigation ruled out first, so nobody re-runs them:

- **`bm25FootprintBytes` is accurate.** It was the obvious suspect (`tokens * 40`, a fitted constant).
  Re-measured on a 344,179-symbol / 14,126,954-token index: estimate 565 MB against **498 MB actual**,
  i.e. it over-reports by 12%, which is the safe direction its comment claims. `indexFootprintBytes`
  likewise: 557 MB estimated, 534 MB measured. One large repo costs ~1.03 GB resident, both caches
  together.
- **`responseCache` is bounded at 200 entries**, ~42 MB at the hard response cap — not a factor. The
  `load-gate` already caps concurrent index loads at 2, so concurrent cold loads were not it either.

**The cause was `tools/conversation-cache.ts`** — the SECOND cache of BM25 indexes in the process,
with no LRU, no budget, no entry cap, and none of the accidental eviction that used to keep its
sibling small. Nothing had ever removed an entry. Its size is not bounded by what is on disk either,
because the loader BUILDS from symbols: **3 of 1,258** conversation repos here have a `.bm25.ndjson`
at all. What bounds it is how many repos get searched, and `searchAllConversations` searched every one
in a single `Promise.all` — written when its own comment said "~20+".

Measured, one `search_all_conversations` on this install:

| | before | after |
|---|---:|---:|
| projects searched | 1,258 | 1,258 |
| retained after an explicit GC | **2,784 MB** | **338 MB** |
| peak heapUsed | 3,262 MB | 1,191 MB |
| elapsed | 53.7 s | 45.2 s |
| a second identical call | 0.6 s | 36.6 s |

The 0.6 s repeat was the proof that all 2.78 GB was still referenced rather than merely allocated.
Losing it is the correct trade: a bounded cache pays a rebuild, and the OOM crash-loop it fed cost
every session on the daemon its tools. **Still a design problem, not fixed here:** the tool builds
1,258 in-memory indexes per call either way, and persisting them (`saveBM25Index`) is what would make
repeats cheap.

Three decisions worth keeping:

- **Pricing lives in `search/bm25.ts`** (`bm25FootprintBytes`, `bm25CacheBudgetBytes`), not in each
  cache. Two caches of one structure with private copies of its price is how their budgets drift.
- **The conversation cache gets a QUARTER of the BM25 tier.** Four full-tier budgets in one process
  (indexes, code BM25, embeddings, conversations) is 4 GB of deliberate residency — correct individual
  bounds that still reach the ceiling. A conversation index averages ~2.2 MB, so a quarter still holds
  about a hundred.
- **The memory bound was masking a correctness defect.** The lookup was `if (!bm25) build`, with no
  revalidation — so the first search in a process fixed the answer for that process's life. On a daemon
  up 27 hours, conversation search could not see a single conversation recorded since its first call.
  Eviction happens to refresh, so bounding a cache hides a cache that never revalidates.

**`/health` now reports `caches`** (entries + each cache's own priced bytes, `?caches=0` opts out), so
the next such question is a curl rather than an investigation. **Do not read `heap_used_mb` minus that
sum as unattributed retention** — `heapUsed` includes uncollected garbage: 103 s after a restart it was
3,352 MB against 1,187 MB of priced caches while holding exactly one index. The report answers "which
cache is growing and is its bound working", which needs a series of samples, not one.

Unrelated, found while running the suite: `tests/tools/explore-tools.test.ts > does not record a
clipped body as shown` failed 1 in 12 runs with `explore` returning "No symbols match" — the same
stale-watcher cause as the dedup flake below, fixed the same way (2026-10-11).

## Persisting the BM25 cache did not pay because 91% of the file was one repeated string (2026-09-27)

The note above left `search_all_conversations` building 1,258 in-memory indexes per call and said
persisting them (`saveBM25Index`) was the real fix. Measured, it was not — and the reason turned out
to be the format, not the idea.

**v1 wrote the full symbol id into every postings entry.** An id is `repo:file:name:line`, averaging
**121 characters**, and a document appears once per token it contains. Measured on a real 53 MB index:
398,712 postings pairs over 17,410 distinct ids — **22.9 repeats each, 91% of the file**. So on the
largest conversation directory here (160,626 turns) v1 produced a **1,975 MB** file whose load was only
**1.4x** faster than rebuilding from scratch. Parsing two billion characters of repeated strings costs
about what tokenising the corpus costs. The 13x in the old comment was measured on something else.

**v2 interns the ids** into a chunked table written before the postings, referenced by index. A number
where v1 had a string is the whole wire change; the reader accepts both, and `isStale` rejecting a v1
header is what migrates existing caches.

| | v1 | v2 |
|---|---:|---:|
| largest conversation index (160,626 turns) | 1,975 MB | **165 MB** (8.4%) |
| — load vs rebuild | 1.4x | **4.26x** |
| next two conversation indexes | — | **20.3x**, **12.1x** |
| a code repo (17,459 symbols) | 53 MB | **6 MB** (11.1%) |
| all 538 non-empty conversation repos | ~3.5 GB projected | **0.29 GB actual** |

**Persistence then needed change detection, or it made things worse.** `persistConversationIndex`
stamped `updated_at: Date.now()` and nothing detected change, so every call re-read every `.jsonl`,
re-extracted every turn, rebuilt the index — and invalidated its own cache. `FileEntry.last_modified`
was set to `Date.now()`, i.e. when the scanner ran, so a stored index could never be shown current
against anything on disk; `mtime_ms`, which the type documents as "for incremental skip", was never
set. Both now hold the file's real mtime.

Three levels, each measured on this machine:

- **Unchanged directory → skipped entirely.** Covers every project except the one being worked in.
- **Changed directory → only the changed sessions re-extracted**, with `updateBM25ForFile` amending the
  loaded index instead of rebuilding the vocabulary. A 797-session directory: **71 s full pass → 21 s**
  with 2 sessions changed. Falls back to a full pass when more than half the directory changed, when
  there is no persisted index to amend, or when embeddings are requested.
- **Search loads instead of building.** `search_all_conversations`, in a fresh process:

| | original | bounded cache only | + v2 persistence |
|---|---:|---:|---:|
| first call | 53.7 s | 45.2 s | **16.6 s** |
| second call | 0.6 s | 36.6 s | **13.6 s** |
| retained after a GC | 2,784 MB | 338 MB | ~305 MB |

Measured split of what remains, sequentially over all 1,259 repos: `loadIndex` 16.3 s,
`loadBM25Index` 7.7 s, `searchBM25` **0.0 s**, and **0 persisted indexes rejected**. The search itself
is free; materialising symbols is the floor, because the results are the turn text.

**A format bump strands every existing file, so `prune` now reads each `.bm25.ndjson` header and
collects the ones no build can read** (`bm25_superseded_format`). Without it a repo nobody indexes
again keeps a dead file forever — 47.78 GB of v1 caches existed here the moment the version changed.
Judged by the header alone; an unreadable or headerless first line is left alone, because that file is
either mid-write or something this code does not understand. Live result: **47.96 GB freed, data dir
121 GB → 76 GB.**

**Still measured and not fixed:** an incremental pass rewrites the WHOLE index and the whole BM25 file
for a two-session change — 3.09 s + 4.10 s of a 12.3 s pass. `saveIncremental` exists for the code path
and is the next step. And the amended index does not refresh `compacted_sessions` or centrality, which
is why the >50% fallback exists.

## The incremental pass rewrote the whole index, and its threshold rested on a vacuous reason (2026-09-27)

Follow-up to the note above, which left the incremental conversation pass rewriting the whole index and
the whole BM25 file for a two-session change, "3.09 s + 4.10 s of a 12.3 s pass". **Both of those
numbers were taken while the machine was loaded.** Re-measured quiet, best of three, on the same
15,838-symbol / 797-session index:

| step | clean | loaded (what was reported) |
|---|---:|---:|
| `saveIndex` (whole index) | 1,494 ms | 3,090 ms |
| **`saveIncremental` (one file)** | **0–1 ms** | — |
| `saveBM25Index` (whole, 17 MB) | 752 ms | 4,100 ms |
| `loadIndex` | 431 ms | 2,110 ms |
| `loadBM25Index` | 373 ms | 1,880 ms |

So the index half is not a design problem at all — `saveIncremental` already existed for the code path,
writes one file's rows in a transaction, and is **~1,500x** cheaper than the rewrite it replaced.
Deletions go through `removeFileFromIndex`, which also drops the `files[]` row that `saveIncremental`
would leave behind. Live result on a 802-session directory: full pass 10.1 s, then **0.06 s / 0.04 s**.

**Both writers stamp `updated_at` themselves**, so the BM25 header has to be written from the value the
database ends up with, read back after the writes. Assuming a value there means every later search
rejects the file and rebuilds — silently undoing the whole path, with nothing failing.

### The 50% amend threshold was right, for a reason neither of the two originally given

The comment justified it with "amending stops being cheaper" plus "the full path also refreshes
`compacted_sessions` and centrality". Measured:

- **centrality is vacuous here.** A conversation index has **zero** centrality entries — there is no
  import graph in a chat log. Checked on two of them.
- **`compacted_sessions` is now computed** from the merged symbols, one pass over data the function
  already holds. It used to return 0, which is indistinguishable from "scanned, found none".
- **the cost reason is real, and superlinear.** Amending K of 788 files against one clean 4,211 ms
  build: 5% → 183 ms (22.96x), 25% → 200 ms (21.00x), **50% → 1,639 ms (2.57x)**, 75% → 14,037 ms
  (**0.30x**), 100% → 22,888 ms (0.18x). Each amended file is a remove-then-add over the postings maps
  every other file shares, so the churn compounds. The crossover is between 50% and 75%; the bound
  stays at 50% because past it the penalty is not a few percent, it is 5x.

**`turns_indexed` was over-counting on the fast paths.** A compacted session carries one
`conversation_summary` symbol on top of its turns, so reporting the symbol count gave **15,894 against
a scanned pass's 15,887**, with 7 compacted sessions — the discrepancy was exactly the compacted count.
The incremental path now counts `conversation_turn` symbols and reports both numbers exactly. The
`unchanged` skip still reports stored SYMBOLS, because the split is not stored per file and loading
every symbol to recover it would cost more than the skip saves — so `unchanged: true` documents that,
rather than silently differing from a scanned pass.

**What is genuinely left:** the BM25 file is still rewritten whole (752 ms at 17 MB, ~9 s for the
165 MB conversation index). Making that incremental needs a delta format whose reader removes a file's
old contribution, and the removal cannot re-derive the old tokens — the old symbols are gone. So the
delta would have to carry both what to subtract and what to add, in the one component where a subtle
bug yields confident wrong search results rather than an error. It is also background work:
`autoDiscoverConversations` is fire-and-forget, so nothing waits on it.

Unrelated, measured while running the suite: `tests/tools/explore-tools.test.ts` (two cases) and
`tests/tools/symbol-source-dedup.test.ts` failed **only under the full suite**. Cause, found 2026-10-11:
each test indexed a fresh temp tree under the SAME repo name with the watcher on, and the previous
test's watcher, seeing its tree deleted in `afterEach`, removed `src/small.ts` from the current index
whenever its events landed late (i.e. under load). Fixed with `indexFolder(root, { watch: false })`.

## Two regressions shipped in one session, and the single mistake behind both (2026-08-30 → 09-01)

Both were performance fixes, both measured, both wrong in the same way: **a number was taken from
where it was easy to get rather than from the condition it would run in.** Neither was caught by
tests or review; both surfaced when agents started failing, hours later.

**Ceiling raised on a median that describes the wrong calls** (`3094f02`, reverted by `39948eb`).
The worktree catch-up ceiling went to 60% of the tree on this comparison:

    full index, one tgm-survey-platform worktree   6,412 s / 15,422 files = 416 ms per file
    catch-up, per changed file (index_file p90)                             283 ms per file

`index_file`'s distribution is dominated by calls that SHORT-CIRCUIT on an unchanged file — 14 ms
median — so its p90 describes almost anything except a file being read, parsed and written. Real
cost, measured from the catch-ups the raised ceiling then allowed: **1.6–7.0 s per file**
(3,778 files → 9,489 s; 778 → 5,483 s; 356 → 575 s). The "optimisation" took 158 minutes where the
full index takes 107, and agents hit their own 120 s cap and fell back to grep.
*Before using a percentile from `usage.jsonl`, ask what the fast half of that distribution IS.*

**An accidental eviction removed without noticing it was the only one** (`69a49cd`, fixed by
`5981eb0`). Making an edit update the BM25 index in place instead of dropping it is a 595x win on
the edit path — and `bm25Indexes` had no LRU, no budget and no entry cap, while every neighbouring
cache has one. It stayed small only because every `index_file` deleted its repo's entry and the
PostToolUse hook fires on every agent edit. Removing that turned a latent leak into an OOM
crash-loop: 15.1 GB → 16.0 GB → restart → repeat, and a client whose `initialize` lands in a restart
window gets no tools for its entire session.
*When deleting an invalidation, check what else was depending on it as a side effect.*

The crash-loop is invisible between crashes — the daemon answers, RSS looks ordinary, uptime resets
quietly. It was found by a watchdog logging RSS and handshake every 15 minutes, not by any test.

## Static (Model2Vec) embeddings

Set `CODESIFT_LOCAL_MODEL` to `minishlab/potion-code-16M` or `minishlab/potion-base-8M` to opt in.
The default remains Nomic. The first embed fetches `tokenizer.json`, `config.json` and `model.safetensors`.
The provider checks the tokenizer first so it can reject unsupported pipelines such as the Unigram
and Metaspace tokenizer in `minishlab/potion-multilingual-128M` before fetching the matrix.

Both supported models use BertNormalizer, BertPreTokenizer and WordPiece. Lowercasing and accent
stripping precede greedy subword matching. A word over 100 characters or with an unmatched suffix
becomes one `[UNK]`. Literal added tokens such as `[UNK]` and `[CLS]` match before normalization.

A text is cut twice, as in Model2Vec: to 512 × the median token length in characters (7 for code-16M,
6 for base-8M), then to 512 tokens. Unknown words count toward the 512 and are dropped afterwards.

Checked on 2026-12-29 against Python `model2vec` 0.13.0 with 1,562 texts (this repo's files and
other scripts): every vector agrees within 3e-6. The one known difference is the lowercase text `[pad]`
with code-16M. Repeat this comparison after any change to `model2vec-tokenize.ts`; the mini fixture
cannot find such differences.

For token ID `i`, code-16M uses `embeddings[mapping[i]] * weights[i]`. The I64 mapping and F64 weights
each contain 61,826 values. Base-8M uses `embeddings[i]` directly. Both use 256-column F32 matrices,
viewed in place when aligned. The provider averages over retained tokens and applies L2 normalization
when `config.json` enables it. Empty input and all-unknown input give a zero vector. Batch embedding
yields between texts after 8 ms of work.

**Upgrading an existing index.** Static providers append `#model2vec-v2` to the stored model identity.
The Hub ID and download cache path stay unchanged. Old vectors have the same width but use different
tokenization, so semantic search can report no usable embeddings until the next `index_folder` with
embedding enabled. That pass rebuilds static vectors once. Keyword search remains available.
Conversation search checks each project's model stamp before scoring vectors. A mismatch leaves BM25
available until explicit `index_conversations` rebuilds the vectors. Only static models require a stamp
on legacy indexes. The conversation cache checks the active vector file (`.vec` or `.ndjson`) so a
rebuild also replaces vectors already in memory.

## Two ways the conversation fast paths kept old text (2026-12-25)

- **Same-mtime rewrites.** The skip compared mtimes only. Sizes are now compared too, stored in the repo's
  `<hash>.snapshot.json` as `<mtime>:<size>` per session (`tools/conversation-file-stamps.ts`), not in a
  `files` column: the column would touch the Rust store, overlay bases and every existing database for one
  consumer. A size counts only for the mtime it was observed at, and is written after the index, so a crash
  between the two writes degrades to mtime-only. An index without sizes is not rebuilt; the next unchanged
  pass records them. A rewrite that keeps BOTH mtime and size is still invisible.
- **A foreign write inside an incremental pass.** `updated_at` ties the BM25 file to the index, and the pass
  reads it back after its own writes. If another process had indexed a session since the pass loaded the
  index, the header got that process's timestamp while the BM25 content lacked its session; with equal symbol
  and file counts every search on the TypeScript engine accepted the file and could not find the session. The
  pass now checks that the stored file rows are the ones it expects before stamping, and otherwise does a
  full pass. A write landing after the check moves `updated_at` past the header and costs a rebuild only
  (unless it falls in the same millisecond with equal counts, which the header cannot tell apart). Still
  invisible to the check: a foreign write during the pass that ALSO kept the mtime and the symbol count.
