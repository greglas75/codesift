# Review: seed phantom files

CODE REVIEW | TIER 2 (STANDARD)
SCOPE: 4 production/script files + 1 test file | INTENT: BUGFIX | RISK: LOW
AUDIT: 1 independent sub-agent (CQ audit and confidence scoring) + 3 adversarial passes, all providers | SELF-REVIEW: yes
Verified-against: b2ebf38

## Findings (all fixed in the range)

**R-1 — [MUST-FIX] The tracked-file list was empty while git worktree add was still checking out, and overflowed the 1 MB default on large repositories**
  File: src/tools/index-tools/worktree-overlay.ts:360
  Confidence: 90/100
  Evidence: git publishes the index after the checkout; rdesigner's list is 3.8 MB
  Fix: HEAD is listed too, maxBuffer is explicit (50780ad2)
  Verified-against: b2ebf38

**R-2 — [RECOMMENDED] A directory at a donor's file path kept the donor's rows**
  File: src/tools/index-tools/worktree-overlay.ts:322
  Confidence: 90/100
  Evidence: stat succeeds on a directory, so the path never counted as missing
  Fix: only a regular file counts as present (b2ebf38)
  Verified-against: b2ebf38

**R-3 — [RECOMMENDED] No test that a failed git listing drops nothing**
  File: src/tools/index-tools/worktree-overlay.ts:366
  Confidence: 75/100
  Evidence: returning an empty set there kept the suite green
  Fix: test added (b2ebf38)
  Verified-against: b2ebf38

## Recorded, not fixed
- F-87591e86e671 (confidence 45): submodule files dropped when a worktree is seeded before git submodule update.
- F-5e5ea93d7f2f (drive-by, predates the diff): catch-up during git worktree add on trees of up to about 100 files.

## Rejected
- Orphan vectors: semantic search skips ids absent from the index. Only disk space is affected, as before.
- File created between stat and prune: git status reports it unless ignored, and the walker skips ignored files.
- Prune error aborts the seed: it falls back to a full index.
- Temp table reuse, 256 MB cap, HEAD union: one call per connection, a ceiling and not an allocation, staged removals are in git status.

## Checks
- Farm: 7148 tests passed, 11 skipped; lint and tsc clean. The main regression test fails without the fix.
- 7 hand-written mutants of the new code, 7 killed. Hand-written sample, not a Stryker score.
- Real rdesigner donor (before R-2): 143,059 files dropped, 48,253 kept, 74 s.
- comment-pass PASS, 0 secrets, dup-check 0 duplicates.

## Degraded
- CodeSift MCP failed to connect (30 s timeout). review_diff, changed_symbols, diff_outline, impact_analysis and search_patterns were not run; git diff, git grep, secret-scan and dup-check were used.
- CQ: folder-indexer 10/10, worktree-overlay 20/20, worktree-seed 8/8 of the applicable gates, scored by the sub-agent. Its high N/A share had no second reviewer, hence CONDITIONAL.
- One sub-agent did both the CQ audit and the confidence scoring.
- The last commit's content was reviewed in pass 3 before it was committed, unchanged since.
