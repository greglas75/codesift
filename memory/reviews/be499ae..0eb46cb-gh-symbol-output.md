<!-- zuvo-review -->
range: be499aefaf35dd8d5a82fb4d6295678d01b011a8..0eb46cb343077c88f4ce6baebee4e5add10626df
files: src/register-tool-groups/core/symbols.ts, src/tools/symbol-lookup-tools.ts, src/tools/symbol-reference-tools.ts, tests/tools/find-references-comments.test.ts, tests/tools/symbol-source-dedup.test.ts, CLAUDE.md
adversarial: zuvo/proofs/gh-symbol-output-445fe4f85e-adversarial.txt
verdict: APPROVE
-->

# GitHub #106 and #109 — symbol output review

Verified-against: 0eb46cb343077c88f4ce6baebee4e5add10626df

Mixed production/test diff, standard tier. Independent behavior and CQ auditors reviewed the changes. Three cross-provider passes completed (4, 4, and 5 providers); the proof file contains 13 provider receipts. At the three-pass cap, the final localized parser-rejection and clipped-source corrections were independently rechecked by both auditors, with no must-fix findings. Their exact final delta is commit 0eb46cb3.

## Findings and dispositions

- **MUST-FIX:** none outstanding. Source extraction is shared; parser-derived export wrappers avoid swallowing adjacent code or mistaking preceding comment text for a modifier. Bulk lookup precomputes line offsets once per file. The scanner counts excluded comments without spending the reference collection budget on them; both output shapes distinguish lexical matching, collection reach, and display trimming.
- Mechanical scan findings on ordinary identifiers/strings in src/register-tool-groups/core/symbols.ts:55 and :81 were false positives. The purported removed exports from the regression fixture (smallOne/hugeOne) are fixture strings, not public APIs. Tests import the scanner directly and exercise it through both handlers, so the naming-based test-gap hint was rejected. Duplicate check: 0 duplicates. Dead-code scan timed out on the second static run; no unused new export was introduced.
- **RECOMMENDED, not blocking:** Parser grammar support for a line-comment directly after the keyword export is separate from lookup output: the existing grammar parses it as an expression plus an unexported declaration. See src/parser/parser-manager.ts:170. When a tree cannot be obtained or indexed boundaries are stale, line fallback may include adjacent same-line statements (src/tools/symbol-lookup-tools.ts:152). Edge-line freshness validation remains best-effort; parse-cache retention and per-file parse cost on large files were not benchmarked.
- **RECOMMENDED, out of scope:** Existing lexical comment-prefix heuristic is imperfect (e.g. a leading inline block comment followed by code); see src/tools/symbol-reference-tools.ts:278. Kept the established classifier rather than redesigning language-specific comment recognition. Per-line classification performance is unbenchmarked.

## Verification

- Red: farm 1796200641-67151-2491 — both issue regression tests failed on original code, 11 passed.
- Green: farm 1796202053-83147-23209 — 5 test files, 29 tests passed, type-check exit 0.
- Full final battery: farm 1796202066-88607-15120 — 549 test files passed, 1 skipped; 7,078 tests passed, 11 skipped, type-check exit 0. Farm build succeeded.
- git diff --check clean. No local test runs.
