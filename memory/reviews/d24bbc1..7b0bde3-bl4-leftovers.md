<!-- zuvo-review -->
# Review: leftovers of the backlog verification

range: d24bbc1..7b0bde3
files: crates/codesift-core/src/store.rs, docs/engineering/indexing-and-storage.md, src/register-tools/repo-version.ts, src/register-tools/runtime.ts, src/tools/index-tools/registry.ts, src/utils/worktree.ts, tests/cli/search-first.test.ts, tests/tools/register/wrapper-wiring.test.ts
adversarial: zuvo/proofs/bl4-leftovers.txt

Written by GPT 6.2 Sol, reviewed by Claude and five other models.

Fixed after review: a detached HEAD moved within one timestamp tick; the hook test had no time limit.

Not changed:
- Id lists over 900 at the native reader: queries.ts routes them away, and SQLite reports an error rather than wrong rows.
- Reftable repositories and refs/worktree/*: unsupported by the token, as before.
- A folder inside an outer repository now uses that repository's git state; that is the fix for packages registered below the root.
- The deadline of the write hook is covered by the FIFO test in the same file.
