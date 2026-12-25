<!-- zuvo-review -->
range: efed1b36dc6734c5e5bfd3b65acba46b7f2c687c..952818a90908089c49e7b7f7910cae1f5f55059c
files: docs/engineering/search-and-memory.md, src/tools/conversation-cache.ts, src/tools/conversation-file-stamps.ts, src/tools/conversation-incremental.ts, src/tools/conversation-index-loader.ts, src/tools/conversation-index-tools.ts, src/tools/conversation-search-results.ts, src/tools/conversation-search-tools.ts, src/tools/conversation-symbol-lookup.ts, src/tools/conversation-tools.ts, src/tools/index-tools/state.ts, src/utils/cache-budget.ts, tests/tools/conversation-change-safety.test.ts, tests/tools/conversation-embeddings-cache.test.ts, tests/tools/conversation-search-concurrency.test.ts
adversarial: zuvo/proofs/bl2-conversation.txt
verdict: PASS with deferred pre-existing findings

Cross-model review, two passes: the whole branch at 1d8e343f (DeepSeek, GLM, OpenAI, Claude, Kimi;
zuvo/proofs/bl2-conversation.txt) and the follow-up commit 952818a9 (DeepSeek, GLM, GPT-Terra, Claude, Kimi;
zuvo/proofs/bl2-conversation-delta.txt).

Fixed in 952818a9
- Session sizes were saved before the stored rows were verified; now after.
- CODESIFT_CONVERSATION_SEARCH_CONCURRENCY between 0 and 1 floored to zero workers.
- Negative mtimes were rejected by the stamp parser; hasSizeFor returns a plain boolean.

Rejected
- "saveSessionStamps bumps updated_at" (CRITICAL, delta): it writes the JSON snapshot, not the database.
- "findConversationsForSymbol export removed" (CRITICAL): conversation-tools.ts re-exports it; tsc is clean.
- Stamps saved before the BM25 header: a missing or old header costs a rebuild; loadBM25Index rejects it.
- Eviction loses its pin: entriesOverBudget never drops the newest key, and callers re-insert the served key first.
- Missing size treated as unchanged: deliberate, otherwise every existing index would rebuild at once.
- No upper clamp on the concurrency variable: an explicit operator setting, already capped by the number of repos.

Accepted residual (documented in docs/engineering/search-and-memory.md)
- A foreign write during a pass that keeps mtime and symbol count is not seen by the row check.

Valid but pre-existing, in code this branch only moved; deferred, not fixed
- Conversation repo and cache names come from basename(rootPath), so two roots with one directory name collide
  (CRITICAL per DeepSeek). Changing it changes registry identity and needs a migration.
- findConversationsForSymbol searches the current project when the repo is not found, and uses the top fuzzy hit
  when no symbol has the requested name; neither is signalled to the caller.
- Its session_count counts only the returned page; readdir/stat errors can publish an incomplete index.
