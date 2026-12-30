<!-- zuvo-review -->
range: 7fd7fbd81da8fadee6fed0510da66131a05ef99a..206a2ad34dd16ed8e337742dd7a45dafa704fd06
files: CHANGELOG.md, crates/codesift-core/src/bm25.rs, crates/codesift-core/src/lib.rs, crates/codesift-napi/src/lib.rs, docs/engineering/indexing-and-storage.md, src/native/index.ts, src/search/bm25-native-store.ts, src/tools/index-tools/folder-indexer.ts, src/tools/index-tools/registry.ts, src/tools/index-tools/worktree-overlay.ts, src/tools/index-tools/worktree-seed-bm25.ts, src/tools/index-tools/worktree-seed.ts, tests/tools/worktree-seed.test.ts
adversarial: zuvo/proofs/seed-bm25.txt
verdict: PASS

One cross-model pass (3 lanes) on the first commit. Its fixes are the second commit; they were tested, not reviewed again.

Fixed: replaced files were still re-applied one pass per file; an error while reusing the donor's text index skipped
the fallback build; the index child reported an index whose save had failed.

Rejected: "options.report is not a sign of an index child" (only the child passes it, and the full-index path uses the
same test); "the overlay's own files bypass the rebuild threshold" and "the deletion buffer can grow" (8 bytes per
posting, one pass); "overlayOwnFiles has no guard for a plain index" (a seed is always an overlay, and a throw now falls
back to the build); "the build path looks the repo up by name" (the seed registers it first); "small builds are not
saved" (deliberate: under a second they are cheaper to rebuild).

Deferred: import centrality stays the donor's, as after any file update; documented.

Evidence: full suite (7479), Biome, tsc, cargo test and clippy on the farm. On a copy of the rdesigner index: 26.8 s to
index a new worktree, 2.1 s for the first search (measured on the first commit).
