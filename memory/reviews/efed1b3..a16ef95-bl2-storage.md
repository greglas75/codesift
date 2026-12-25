<!-- zuvo-review -->
range: efed1b36dc6734c5e5bfd3b65acba46b7f2c687c..a16ef951fa6fb70540d9e508ee274f301c14b759
files: docs/engineering/indexing-and-storage.md, scripts/overlay-parity.ts, src/config.ts, src/storage/chunk-store.ts, src/storage/embedding-store.ts, src/storage/graph-store.ts, src/storage/group-registry.ts, src/storage/hash-snapshot.ts, src/storage/index-paths.ts, src/storage/index-store.ts, src/storage/narrow-filters.ts, src/storage/shared-embedding-cache.ts, src/storage/sqlite/narrow-queries.ts, src/storage/sqlite/queries.ts, src/storage/telemetry/anon-id.ts, src/storage/usage-tracker.ts, src/tools/index-tools/registry.ts, src/tools/workspace-scope-helper.ts, src/tools/workspace-tools.ts, tests/storage/group-registry.test.ts, tests/storage/machine-id.test.ts, tests/storage/shared-cache-budget.test.ts, tests/storage/shared-cache-compaction.test.ts, tests/storage/shared-cache-v2.test.ts, tests/storage/shared-embedding-cache.test.ts, tests/storage/sqlite-overlay.test.ts, tests/storage/symbol-queries.test.ts, tests/storage/telemetry/config-anon.test.ts, tests/tools/framework-detect-repo.test.ts, tests/utils/import-edge-cache.test.ts
adversarial: zuvo/proofs/bl2-storage-final.txt
verdict: PASS

Two cross-model passes: the first on 5ea51143, the second on the final range.

Fixed after the first pass (a16ef951):
- queries.ts: `streamManyIds` read the repo name before BEGIN, outside its snapshot.
- queries.ts: a fault while opening its connection was not classified as a storage error.
- sqlite-overlay.test.ts: the ids now span chunks; overlay-parity.ts compares many ids with the in-memory filter.

Rejected:
- getGroup/listGroups throw on a fresh install: `loadGroupRegistry` returns an empty registry for ENOENT (tested).
- `withSource: false` might set `source: undefined`: `projectSource` removes the key.
- The workspace guard was dropped: it moved to `getWorkspaceIndexSummary` unchanged, storage faults still throw.
- An onBatch error becomes a storage error: `rethrowOperational` rethrows what it does not classify, as in the other stream.
- The second page can drain 4,000 rows: growth is capped at 50 x 50 rows.

Recorded, not changed (behaviour that predates the diff, or accepted):
- `indexArtifactPath` returns a path without `.index.json` unchanged, as the copies it replaces did. No caller passes one.
- `parseInt` accepts "1e3" as 1 MB in the budget overrides.
- With more than 900 ids, `onBatch` can stop the row pass but not the rowid pass (50,000 ids: 0.55-0.75 s in both passes on the farm).
