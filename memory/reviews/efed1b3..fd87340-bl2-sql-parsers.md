<!-- zuvo-review -->
range: efed1b3..fd87340
adversarial: zuvo/proofs/adv-bl2-sql-parsers-r2.txt
files: crates/codesift-core/src/extract/ts.rs,src/cli/help.ts,src/parser/extractors/sql-end-scanner.ts,src/parser/extractors/sql-parens.ts,src/parser/extractors/sql-scan.ts,src/parser/extractors/typescript-class-nodes.ts,src/parser/extractors/typescript-shared.ts,src/parser/extractors/typescript-type-nodes.ts,src/tools/index-shared.ts,src/tools/patterns/adapters/react.ts,src/tools/pg-driver.ts,src/tools/pg-introspection.ts,tests/native/extract-parity.test.ts,tests/parser/extractors/sql-end-scanner.test.ts,tests/parser/typescript-extractor-gaps.test.ts,tests/storage/index-store.test.ts,tests/tools/__snapshots__/yii3-migration-audit.test.ts.snap,tests/tools/index-shared.test.ts,tests/tools/pattern-tools.test.ts,tests/tools/pg-introspect-tools.test.ts,tests/tools/yii3-migration-audit.test.ts

# Backlog wave 2: SQL, pg introspection, extractors, patterns

Cross-model review: `adversarial-review.sh --multi --mode code` (two rounds, `adv-bl2-sql-parsers{,-r2}.txt`).
No CRITICAL findings.

## Fixed after round 1
- Mixin arguments that are data (`options`, `config.proto`) were recorded as base classes.
- The newline form of `context-provider-value-via-variable` accepted an inner closing brace.
- The yii3 test had dropped `scanned_files` and effort hours.

## Not changed, with reason
- `settleCleanup` timer on rejection: `closeClient` never rejects (`catch` plus `try`).
- "Errors now silent" in pg-introspection: the removed calls discarded their result; behaviour is the same.
- `pg` import catch-all: moved code, unchanged.
- SQL scanners ignore block comments and dollar quotes, the paren pair ignores `--`, and the `;` after a
  closing paren is found by raw `indexOf`: all pre-existing, kept by the behaviour-preserving extraction.
- Lower-case mixin bases are skipped on purpose (class names are upper-case).
- Lazy-regex "quadratic": `^` without `m` runs the lookahead once.

## Verification (farm)
tsc, biome and `cargo fmt/clippy/test` clean; full vitest suite in 3 shards with one failure that is also on
origin/main (`php-tools.test.ts` expects `php_project_audit` in CLAUDE.md).
