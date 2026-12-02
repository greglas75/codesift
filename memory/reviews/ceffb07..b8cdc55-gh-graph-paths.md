<!-- zuvo-review -->
range: ceffb075f396181c688c75c46baabc700a280191..b8cdc5590f02ef40845027331fa810ef3055ed56
files: src/formatters-graph.ts,src/register-tool-groups/core/index.ts,src/tools/context-tools.ts,src/tools/index-tools/folder-indexer.ts,src/tools/index-tools/folder-merge.ts,src/utils/import-graph/edge-cache.ts,src/utils/import-graph/language-imports.ts,src/utils/import-graph/python-php-edge-collectors.ts,src/utils/walk/filters.ts
adversarial: zuvo/proofs/gh-graph-paths-3ffc21ee-adversarial.txt,zuvo/proofs/gh-graph-paths-review-delta-adversarial.txt
verdict: APPROVE

Verified-against: b8cdc5590f02ef40845027331fa810ef3055ed56

# Graph and include-path correctness — review

Tier 2, mixed production/test diff, self-review disclosed. Scope: #92, #102, #103.
Independent behavior, CQ and confidence-rescoring checkpoints found no blocking defects.
Cross-provider review: initial pass (Gemini, GLM, OpenAI API, Qwen; Kimi timed out);
fix-delta pass (Gemini, DeepSeek, GLM, OpenAI API, Claude). Both exited 0.
The proofs above are the actual provider outputs, not summaries.

## Resolved review findings

- Scope normalization no longer interprets absolute `/` as a match-all pattern, normalizes
  native separators symmetrically, and preserves literal POSIX backslashes. Regression
  assertion checks that an invalid scope cannot replace an out-of-scope edited symbol.
- PHP parser failure is contained to that file and diagnosed on stderr; deliberately
  avoids the old unfiltered regex fallback, which produced false dependency edges.
- Use the named heritage edge type.

## Disposition

No open MUST-FIX. The proposed cached heritage performance regression is false:
the previous cached branch already invoked the heritage thunk and reads the same
two narrow symbol sets. JSON and focused maps carry identical repository-wide counts,
and the text formatter emits them. The file cap is applied only to included files.
The automated removed-export/secret findings from review_diff concern unchanged
identifiers and source text inside fixtures, not actual deleted exports or credentials.

Follow-up, not part of the requested fixes: PHP parser availability could be
surfaced as structured partial-graph metadata (rather than per-file diagnostics)
and prevented from being cached on failure. Additional PHP language forms such as
function/const, comma-separated or Unicode use declarations, inline comments and
keyword case have pre-existing coverage limitations. Clarify exotic glob escapes,
literal bracket directories, repeated dot segments and mixed invalid/valid scopes;
the supported schema is repository-relative glob or literal path. The graph and
edge cache versions are independently invalidated; they could share a version later.
No unrelated production changes applied.

## Verification

- Red: farm 1796199673-91914-29321: 4 failed cases, showing the empty glob result,
  wrong PHP target, and absent heritage stats (mixed and fully resolved).
- Green: farm 1796199888-38283-25941: 9 test files, 226 passed; lint and type-check passed.
- Final farm 1796200291-42419-18059: targeted 3 files, 140 passed;
  `biome lint . && tsc --noEmit` exit 0 (1279 files checked);
  full battery 549 files passed, 1 skipped, 7076 tests passed, 11 skipped; exit 0.
  Farm build included TypeScript and optional native addon.
- CodeSift review_diff, diff_outline, changed_symbols, impact_analysis,
  scan_secrets, search_patterns, find_references executed. Diff inspection and
  independent review established findings above. No changed-code secret, broken
  export, or newly introduced empty catch. Duplicate gate: zero duplicates.
