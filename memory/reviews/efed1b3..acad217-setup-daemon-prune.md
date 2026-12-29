<!-- zuvo-review -->
range: efed1b3..acad217
adversarial: zuvo/proofs/adv-efed1b3-setup-daemon-prune.txt, zuvo/proofs/adv-efed1b3-setup-daemon-prune-r2.txt
files: docs/adr/ADR-006-rust-core-napi.md,docs/engineering/daemon-operations.md,docs/engineering/indexing-and-storage.md,src/cli/auto-prune.ts,src/cli/client-entries.ts,src/cli/commands-admin.ts,src/cli/commands-daemon.ts,src/cli/commands-doctor.ts,src/cli/commands-maintenance.ts,src/cli/commands.ts,src/cli/help.ts,src/cli/hooks/session.ts,src/cli/hooks/shared.ts,src/cli/prune/databases.ts,src/cli/prune/reclaim.ts,src/cli/prune/registry-liveness.ts,src/cli/prune/shared.ts,src/cli/setup/claude.ts,src/cli/setup/codex.ts,src/cli/setup/mcp.ts,src/register-tools.ts,src/register-tools/runtime.ts,src/server-helpers/client-directory.ts,src/server-helpers/graceful-stop.ts,src/server-helpers/repo-resolution.ts,src/server-helpers/request-context.ts,src/server-helpers/response-hints.ts,src/server.ts,tests/cli/auto-prune.test.ts,tests/cli/doctor.test.ts,tests/cli/hooks.test.ts,tests/cli/prune.test.ts,tests/cli/serve-shutdown.test.ts,tests/cli/session-start-dead-server.test.ts,tests/cli/setup.test.ts,tests/integration/stdio-eras.test.ts,tests/server-helpers/resolve-repo.test.ts,tests/server/http-session-cwd.test.ts,tests/server/http-transport.test.ts,tests/server/unusable-cwd-roots.test.ts

# Backlog wave 2: setup, daemon, prune

Cross-model review: `adversarial-review.sh --multi --mode code`, two passes. Both have status `partial`: one
reviewer returned nothing in a chunk of pass 1 (glm) and in both chunks of pass 2 (kimi). Every chunk had at
least two answers.
- Pass 1: `efed1b3..5c9c42c`, the whole branch.
- Pass 2: the fixes made after pass 1, plus the `runtime.ts` conflict resolution.
- Independent review by GPT 6.3 Astra, run by the coordinating agent and checked by it against the code. Its output is
  not in this checkout, so it is not cited as a proof.
- Not reviewed by another model: `36754af` and `acad217`, the fixes made after that review.

## Fixed after pass 1 (2298a24)
- `CODESIFT_TRANSPORT=http` cut running calls on SIGTERM; a stalled client held `close()` open.
- The note about the client's directory was shown once per process, so other clients never saw it.
- `doctor` reported ok when a config could not be read, and missed `.mcp.json` in the home directory, an encoded
  placeholder and a `cwd` followed by a fragment.
- WAL bytes were counted as freed although the checkpoint had been refused; line breaks in `?cwd=` reached the log.

## Fixed after pass 2 (4f2a4fd)
- A client stalled in its request headers is not counted as running, so `close()` waited for it. Test fails before.

## Fixed after the merge of main (36754af)
- #171 keys hints by `currentCwd()`, which throws here for a deleted directory: calls with `repo=` were refused.

## Fixed after the independent review (acad217), each with a test that fails before
- `resolveRepoFromCwd` answered from another repository registered under the same name.
- SessionStart read `.mcp.json` without the approval check of the search hooks; both now share it.
- `setup --http` dropped the token and other fields of the entry it repaired. Headers are still dropped when the
  entry moves to another server, or the token would be sent there.
- A prune child that could not be started raised an uncaught exception.
- A deleted directory disabled every language-gated tool, also for calls with `repo=`.
- The cache isolation test could not fail (the cache belongs to one request's server). Removed.

## Rejected, with evidence
- "Giving up on an oversized body resets the socket before the 413": the test passed on the old code. Change dropped.
- "`pipeline` destroys the response when the body fails": the test passed with `pipeline`. Code kept, test kept.
- "Writing after an abort crashes the daemon": Node 24 does not raise. A guard was added anyway.
- "Registry read outside the lock": `handlePruneLocked` runs inside `withRegistryLock`.
- A signal during startup kills the process at once: no call is running yet.
- `res.content` may be undefined: `wrapTool` always returns an array.

## Not changed
- Two `setup` runs at the same time can overwrite each other's config (older behaviour).
- A roots answer that arrives during the SIGTERM drain is refused.
- `commands-doctor.ts:25`: the placeholder check reads the whole query, not only `cwd`.
- `client-entries.ts:65`: `existsSync` is also false when the parent directory is not readable.
- `setup/codex.ts:178`: a TOML key with `\UXXXXXXXX` or a literal tab makes the config count as unreadable.
- `graceful-stop.ts:21`: the 7 s watchdog exits 0 and logs nothing.
- `client-directory.ts`: control characters other than CR and LF still reach the log line.
- `serve-shutdown.test.ts:31`: the port is released before the daemon binds it.
- Older defects moved unchanged by the prune split:
  - `prune/reclaim.ts:110`, `prune/databases.ts:36`: a dry run reports 0 for superseded BM25 files and WALs.
  - `prune/databases.ts:99`: VACUUM has no free-space check.
  - `prune/registry-liveness.ts:115`: of two unregistered databases for one root the first wins, not the newest;
    `:178`: the `file:` URI is not encoded.
  - `prune/shared.ts:33`: a root on an unmounted volume counts as gone.
  - `setup/mcp.ts:246`: `mcpServers: []` is accepted and the new entry is lost.

## Verification (farm)
tsc and biome clean; full vitest suite in 3 shards on `acad217`: 7362 passed, 11 skipped, 0 failed.
