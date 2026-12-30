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

# Handover 2026-12-30: indeksowanie nowych worktree (0.26.13, 0.26.15, 0.26.16) i demon na ryzen-dev

Pochodzenie każdego wpisu: niedokończone / niesprawdzone / pominięte świadomie / przeoczone / poza tematem / pomysł.

## B-20261230-DAEMON-MEM-GUARD-LOOP [P1] demon na ryzen-dev jest restartowany co ok. 20 minut
- **Status:** otwarte. Pochodzenie: poza tematem (zauważone przy wdrożeniu 0.26.16). Czeka na: decyzję właściciela o limicie strażnika.
- **Co:** `codesift-restart.timer` (co 10 min) restartuje demona, gdy w dwóch kolejnych kontrolach zajmuje ponad 8 GB. Restartów: 59 (28.12), 63 (29.12), 42 (30.12 do 14:24), potem jeszcze 14 do 19:20 na 0.26.16. Szczyty 21–70 GB. Przed restartem wersji `/health` nie odpowiedział przez 30 s, a 30 wywołań było w toku.
- **Dlaczego ważne:** każdy restart przerywa trwające wywołania. Agenci widzą to jako limit czasu lub zerwane połączenie.
- **Co już wiadomo:** domyślne budżety cache są na tym hoście większe niż limit strażnika: graf wywołań i wektory mają po RAM/32, czyli ok. 6 GB (`src/config.ts`, `callGraphCacheBudgetBytes`, `vectorCacheBudgetBytes`). Próbka 30.12 19:43: RSS 19,6 GB, `native_call_graph` 4 wpisy = 6,1 GB, sterta 5–6 GB. Reszta (ok. 8 GB) niewyjaśniona. Demon z samym indeksem tekstowym rdesignera zajmuje 2,1 GB.
- **Następny krok:** (1) uzgodnić limit strażnika z sumą budżetów: na próbę `CODESIFT_MAX_CALL_GRAPH_CACHE_MB` w środowisku demona albo wyższy limit; (2) znaleźć niewyjaśnioną część, próbkując `/health` → `caches` i RSS podczas `search_patterns`, `analyze_complexity` i `impact_analysis` na kopii indeksu.

## B-20261230-SEARCH-PATTERNS-WHOLE-REPO [P2] `search_patterns` na dużym repo trwa do 9,5 minuty
- **Status:** otwarte, przyczyna niezbadana. Pochodzenie: poza tematem.
- **Co:** ryzen-dev, 30.12 19:15–19:45: 19 wywołań, łącznie 4000 s, najdłuższe 570 s, 5 błędów. Wcześniej tego dnia do 573 s. `audit_scan` do 570 s, `analyze_complexity` do 662 s.
- **Dlaczego ważne:** wywołania kończą się tuż przed limitem 600 s i często giną przy restarcie z B-20261230-DAEMON-MEM-GUARD-LOOP.
- **Następny krok:** odczytać z `usage.jsonl` zakres tych wywołań (`file_pattern` czy całe repo) i zmierzyć jedno na kopii indeksu, bez obciążenia.

## B-20261230-DAEMON-KEY-ROTATION [P1] wymiana klucza dostawcy embeddingów w konfiguracji demonów
- **Status:** odłożone przez właściciela 30.12 („potem"). Pochodzenie: niedokończone. Czeka na: właściciela (nowy klucz).
- **Następny krok:** gdy właściciel potwierdzi, że nowy klucz jest zapisany na obu maszynach: wpisać go do konfiguracji demona na Macu bez wypisywania, zrestartować oba demony, sprawdzić embeddingi, dopiero wtedy usunąć stary. Szczegóły są w lokalnej pamięci projektu (`openrouter-key-rotation-pending`), nie tutaj, bo repo jest publiczne.

## B-20261230-KEY-FROM-FILE [P2] demon powinien czytać klucz API z pliku, nie z definicji usługi
- **Status:** otwarte. Pochodzenie: pomysł.
- **Co:** `src/config.ts` przyjmuje klucze tylko ze zmiennych środowiskowych, więc na macOS klucz leży jawnie w plist usługi i w każdej jej kopii zapasowej. Wypisanie konfiguracji demona wypisuje też klucz.
- **Następny krok:** obsłużyć `CODESIFT_OPENAI_API_KEY_FILE` i `CODESIFT_VOYAGE_API_KEY_FILE` (ścieżka do pliku 0600) i używać ich w `codesift setup`.

## B-20261230-STALE-WORKTREE-INDEXES [P2] istniejące worktree mają indeksy sprzed 0.26.13
- **Status:** częściowo. Główne checkouty odświeżone 29.12 (91 na Macu, 37 na ryzen-dev), worktree nie. Pochodzenie: niedokończone.
- **Co:** stan z 30.12: 169 worktree na Macu i 56 na ryzen-dev ma ekstraktor TypeScriptu 3.0.0 zamiast 3.1.0. Narzędzia odpowiadają tam „not found. Run index_folder first". 11 indeksów rdesignera na Macu ma nadal ponad 100 tys. plików (pliki ignorowane przez gita, przyczyna zgłoszenia z 24.12) i trzyma bazę 4,1 GB (`base-b4526ffdc5d08d2c.db`).
- **Dlaczego ważne:** agent wznowiony w takim worktree wraca do `rg`, a stare bazy zajmują dysk (`~/.codesift` na Macu: 193 GB).
- **Następny krok:** `index_folder(path=<worktree>)` dla używanych; pozostałe usunąć razem z worktree, wtedy `prune` zwolni bazę. Nie puszczać wszystkich naraz, Mac bywa przeciążony.

## B-20261230-SEED-DECLINE-AFTER-COPY [P2] kopia indeksu jest odrzucana dopiero po jej wykonaniu
- **Status:** otwarte. Pochodzenie: pominięte świadomie (recenzja 0.26.15), skala zmierzona teraz.
- **Co:** `catchUpSeededWorktree` w `src/tools/index-tools/worktree-seed.ts` porównuje liczbę różnic z limitem (`catchUpCeiling`, max(100, 10%)) po skopiowaniu indeksu i po wczytaniu listy plików. W bieżącym logu Maca odrzucono 47 z 92 kopii: 295 s kopiowania na marne (najdłużej 62 s), a po każdej i tak pełny indeks.
- **Dlaczego ważne:** poprawki z 0.26.15 i 0.26.16 pomagają tylko kopiom, które zostają.
- **Następny krok:** policzyć `git diff --name-only` między commitem dawcy a HEAD przed kopiowaniem i od razu wybrać pełny indeks lub innego dawcę; w samym catch-upie sprawdzić `changed.size` przed `loadIndexSummary`. Osobno wyjaśnić ryzen-dev: `tgm-pulse` i `translation-qa` różnią się o 5,3–5,7 tys. plików od indeksu głównego checkoutu.

## B-20261230-SEED-DURING-WORKTREE-ADD [P2] indeksowanie w trakcie `git worktree add` może zgubić śledzone pliki
- **Status:** otwarte, z analizy kodu, nieodtworzone. Pochodzenie: pominięte świadomie (błąd starszy niż ta praca). Ledger: F-5e5ea93d7f2f.
- **Co:** `catchUpSeededWorktree`: zanim git zapisze indeks, `git status` zgłasza każdy plik jako usunięty. W repo do ok. 100 plików mieści się to w limicie, więc wiersze znikają z indeksu.
- **Następny krok:** nie robić catch-upu, gdy `git ls-files` jest puste, a HEAD nie; test na małym repo.

## B-20261230-SEED-SUBMODULE [P3] kopia indeksu przed `git submodule update` gubi pliki submodułu
- **Status:** otwarte, z analizy kodu, nieodtworzone. Pochodzenie: pominięte świadomie. Ledger: F-87591e86e671.
- **Co:** `pruneFilesNotInWorktree` (`worktree-overlay.ts`): git zna tylko wpis submodułu, nie jego pliki, więc brakujące uznaje za nieśledzone. Późniejszy `submodule update` nie pojawia się w diffie.
- **Następny krok:** zachować brakującą ścieżkę, gdy któryś jej katalog nadrzędny jest wpisem submodułu.

## B-20261230-SEED-DONOR-EDGE-CASES [P3] dwa rzadkie przypadki wyboru dawcy
- **Status:** otwarte. Pochodzenie: pominięte świadomie (recenzja 0.26.13).
- **Co:** `pickSeedDonor` w `worktree-seed.ts`: (1) gdy `git ls-files` zawiedzie, próg „indeks częściowy" liczy się od największego zarejestrowanego indeksu; (2) proces starszej wersji CodeSift może zapisać indeks dawcy między sprawdzeniem stempla a kopią.
- **Dlaczego ważne:** pierwszy kosztuje najwyżej pełny indeks, drugi może dać indeks odrzucany przez narzędzia. Oba mało prawdopodobne.
- **Następny krok:** sprawdzić stempel jeszcze raz w gotowej kopii.

## B-20261230-BM25-REUSE-ACROSS-VERSIONS [P3] po każdym wydaniu wszystkie indeksy tekstowe są budowane od nowa
- **Status:** otwarte. Pochodzenie: pomysł.
- **Co:** nagłówek `<hash>.bm25n.bin` zawiera wersję paczki (`PKG_VERSION` w `src/search/bm25-native-store.ts`), więc wydanie bez zmian w tokenizacji też go unieważnia. Pierwsze wyszukiwanie w rdesignerze po 0.26.16: 29 s na ryzen-dev, 11,8 s na Macu; na obciążonym Macu nie skończyło się w 6 minut.
- **Następny krok:** osobna wersja tokenizacji i punktacji, podbijana tylko przy ich zmianie, z testem pilnującym podbicia.

## B-20261230-SEED-CENTRALITY [P3] nowy worktree dziedziczy ważność plików z indeksu dawcy
- **Status:** otwarte. Pochodzenie: pominięte świadomie (recenzja 0.26.16).
- **Co:** `worktree-seed-bm25.ts` nie przelicza centralności z importów, tak jak każda aktualizacja pojedynczego pliku. Gałąź zmieniająca importy może dostać inną kolejność wyników niż przy indeksie zbudowanym od zera.
- **Następny krok:** zmierzyć różnicę w kolejności na gałęzi z dużą zmianą importów; przeliczać tylko, jeśli jest istotna.

## B-20261230-SEED-BUILD-E2E [P3] brak testu budowania indeksu tekstowego w procesie potomnym
- **Status:** otwarte. Pochodzenie: niesprawdzone (uwaga z recenzji 0.26.16).
- **Co:** testy wywołują `seedTextIndex` wprost. Nic nie sprawdza całej drogi: `indexFolder` z `report`, dawca bez aktualnego pliku, plik zapisany dla worktree. Na demonie ta droga też nie została zaobserwowana: oba pomiary 30.12 poszły ścieżką „reused".
- **Następny krok:** test w `tests/tools/worktree-seed.test.ts` bez wcześniejszego zapisu indeksu dawcy.

## B-20261230-UNREVIEWED-FOLLOWUPS [P3] ostatnie poprawki po recenzjach sprawdziły tylko testy
- **Status:** otwarte. Pochodzenie: niesprawdzone.
- **Co:** drugi model nie widział końcowego kodu trzech wydań: ostatniej zmiany w PR #172 (próg częściowego dawcy), 1f167a2e (PR #188) i 206a2ad3 (PR #189: `update_files` w Ruście i budowanie po nieudanym przejęciu). Recenzja `4b6c684c..b25e37d1` ma werdykt warunkowy, bo narzędzia CodeSift były wtedy niedostępne.
- **Sprawdzone 30.12:** `scripts/native-bm25-parity.ts` na indeksie tego repo: 28 714 wyników, 0 różnic. Skrypt nie używa zbiorczego `update_files`, ten sprawdzają tylko testy.
- **Następny krok:** jedna recenzja zakresu `v0.26.12..v0.26.16` ograniczona do `worktree-*.ts`, `bm25-native-store.ts` i `bm25.rs`.

## B-20261230-RDESIGNER-UNTRACKED [P3] 7149 nieśledzonych plików w głównym checkoucie rdesignera
- **Status:** otwarte. Pochodzenie: poza tematem. Czeka na: właściciela repo rdesigner.
- **Co:** pliki robocze w `memory/` na Macu nie są ani w gicie, ani w `.gitignore`, więc CodeSift je indeksuje i odrzuca przy każdej kopii.
- **Następny krok:** dodać katalog do `.gitignore` lub `.codesiftignore` albo przenieść go poza repo.

## B-20261230-STARVED-HOST-HINT [P3] `index_folder` nie mówi, że to maszyna jest przeciążona
- **Status:** otwarte. Pochodzenie: pomysł.
- **Co:** 30.12 indeksowanie na Macu dostało 27 s procesora w 7,5 minuty (swap prawie pełny). Agent widzi tylko trwające zadanie, więc je ponawia i dokłada obciążenia.
- **Następny krok:** w odpowiedzi `running` podać czas procesora procesu potomnego i podpowiedź „host przeciążony, nie ponawiaj".

## B-20261230-SHARED-CHECKOUT-BEHIND [P3] wspólny checkout codesift-mcp na Macu jest 187 commitów za `main`
- **Status:** otwarte. Pochodzenie: poza tematem. Czeka na: sesje, do których należą niezapisane pliki (`memory/last-ship.json`, `knowledge/*.jsonl`, dwie recenzje v0.19.0, `scripts/zuvo-mutation-nest-ext.mjs`, `untrunc/`).
- **Dlaczego ważne:** agenci czytają tam stare `CLAUDE.md`, stary backlog i indeks starego kodu.
- **Następny krok:** ustalić, co z tymi plikami, potem `git merge --ff-only origin/main`.

## B-20261230-NPMRC-CUDA [P3] ustawienie pomijające pobieranie CUDA przestanie działać w następnym npm
- **Status:** otwarte, opisane dotąd tylko w komentarzu `.npmrc`. Pochodzenie: przeoczone (ostrzeżenie przy każdym wydaniu).
- **Dlaczego ważne:** bez niego instalacja na Linuksie po cichu gubi `@huggingface/transformers`.
- **Następny krok:** ustawić `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` w `test.yml`, `release.yml` i `.tf.json`.

## B-20261230-SEED-DECLINE-TEST-CI [P3] test odmowy kopiowania na starym SQLite nie uruchamia się w CI -- IN-PR #202 @c3888cf
- **Status:** otwarte. Pochodzenie: przeoczone (wyszło przy sprawdzaniu 30.12).
- **Co:** test „declines on a SQLite that cannot write through an overlay" (`tests/tools/worktree-seed.test.ts`) rusza tylko z SQLite starszym niż 3.53 i bez dodatku w Ruście. CI idzie tylko na Node 24 (`test.yml`), a najnowszy Node 22 (22.24) ma 3.54 i też go pomija. Ręcznie na farmie, Node 22.16.0 + `CODESIFT_NATIVE=0`: przechodzi.
- **Dlaczego ważne:** użytkownicy starszego Node 22 idą tą ścieżką, a regresji nikt nie zobaczy.
- [PR #202](https://github.com/greglas75/codesift/pull/202) uruchamia ten plik na Node 22.16.0 z `CODESIFT_NATIVE=0` i wymaga zaliczenia wskazanego przypadku w raporcie Vitest. [Pierwsza próba](https://github.com/greglas75/codesift/actions/runs/52759524777) przeszła. Po scaleniu potwierdzić wynik na `main`.

## B-20261230-SEED-GHOST-TEST-TIMEOUT [P3] test nieśledzonych plików dawcy raz przekroczył 15 s
- **Status:** otwarte, przyczyna nieznana. Pochodzenie: niesprawdzone.
- **Co:** „drops the donor's untracked files, and keeps the copy however many there were" (`tests/tools/worktree-seed.test.ts`): 15,8 s w jednym przebiegu na farmie (Node 22.24, run red z 19:49), potem 0,4–1,6 s w siedmiu kolejnych. Zwykłe przebiegi na Node 24 przechodzą.
- **Następny krok:** jeśli wróci, sprawdzić obciążenie hosta w tym czasie; nie podnosić limitu bez przyczyny.

## B-20261230-DAEMON-LOG-NOISE [P3] log demona zaśmiecają błędy gita
- **Status:** otwarte, przyczyna niezbadana. Pochodzenie: poza tematem.
- **Co:** w bieżącym `daemon.err.log` na Macu 782 linie `fatal: path … exists on disk, but not in …` i 33 linie `[hotspot] git log failed …` bez podanej przyczyny (`src/tools/hotspot-tools.ts:84`).
- **Dlaczego ważne:** utrudniają znalezienie prawdziwych błędów; przy nieudanym `git log` ranking hotspotów jest pusty.
- **Następny krok:** wyciszyć stderr gita tam, gdzie brak pliku w commicie jest oczekiwany, a w hotspocie logować kod wyjścia lub limit czasu.
