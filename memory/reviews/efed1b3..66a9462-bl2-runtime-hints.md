<!-- zuvo-review -->
range: efed1b36dc6734c5e5bfd3b65acba46b7f2c687c..66a9462e4980dd851c01fbbce5e7619dd861ae90
files: benchmarks/all-tools-real-flow.ts, benchmarks/real-flow-benchmark.ts, benchmarks/symbols-refs-bundle-benchmark.ts, docs/engineering/hosts-and-protocol.md, docs/engineering/telemetry.md, src/config.ts, src/register-tool-groups/deps.ts, src/register-tool-groups/sql.ts, src/register-tool-loaders.ts, src/register-tools/repo-version.ts, src/register-tools/runtime.ts, src/server-helpers/repo-resolution.ts, src/server-helpers/response-hints.ts, src/tools/symbol-context-tools.ts, src/tools/symbol-tools.ts, tests/tools/h19-worktree-hint.test.ts, tests/tools/register/handler-wrappers.test.ts, tests/tools/register/wrapper-wiring.test.ts, tests/tools/response-hints.test.ts, tests/tools/symbol-tools-facade.test.ts
adversarial: zuvo/proofs/adv-bl2-runtime-hints.txt, zuvo/proofs/adv-bl2-runtime-hints-delta.txt
verdict: APPROVE

# Review: tool runtime and response hints

Self-review by the author plus three cross-model passes (deepseek, glm, kimi, openai-api, claude lanes).
The first pass was cut off before it wrote its proof file; its findings are listed below, and the
second pass covered the whole range again. The third pass covered the last commit only.

## Fixed in the range
- H19 eviction was by insertion order, so the busiest tree was forgotten first. Now least recently used (9099f4b4).
- One `null` entry in registry.json blanked every repo's version token. Regression test added (9099f4b4).
- H12 kept collecting patterns after its only hint had fired (9099f4b4).
- The H5 path memory had no bound in the daemon (66a9462e).
- The annotations note read as a complete list of writers, and the 90 s timeout comment was ambiguous (66a9462e).

## Rejected
- Timeout clamp or validation removed: it moved to `toolTimeoutBudgetMs` in config.ts, still clamped and still `> 0`.
- `process.cwd` spy not restored: the file's `afterEach` calls `vi.restoreAllMocks()`.
- `index_path` unread or unvalidated: repo-version.ts reads it behind a `typeof` check.
- `map(formatSymbolCompact)` passes an index: the function takes one parameter.

## Real, older than this range, not changed
- H1 to H12 session state is shared by all clients of the daemon, so H3, H5, H8 and H12 can react to another client.
- The git freshness token uses HEAD, index and logs/HEAD: a ref-only update with reflogs off is missed, and so is
  a repo registered below its git root.
- Freshness tokens use mtime and size, and synchronous stats block on a stalled network mount.
- `loadConfig()` caches the registry path while the synchronous readers follow the environment.

## Checks
tsc and biome pass. Full suite in 3 shards: 7161 passed, 11 skipped, 1 failed
(`tests/tools/php-tools.test.ts`, CLAUDE.md must mention `php_project_audit`). The same test fails on
origin/main at efed1b36 since CLAUDE.md was shortened in 1cfb4215.
