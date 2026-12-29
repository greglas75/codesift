import { searchBM25, applyCutoff } from "../search/bm25.js";
import { loadConfig } from "../config.js";
import { loadConversationEmbeddingsCached } from "./conversation-cache.js";
import { loadConversationIndex } from "./conversation-index-loader.js";
import { resolveConversationProjectPath } from "./conversation-paths.js";
import {
  fuseConversationResults, toConversationResult, type ConversationSearchResult, type SearchConversationsResult,
} from "./conversation-search-results.js";
import type { CodeSymbol } from "../types.js";

/**
 * Search indexed conversation turns using hybrid BM25 + semantic search.
 *
 * When embeddings are available, fuses BM25 keyword results with semantic
 * similarity via RRF (Reciprocal Rank Fusion). Falls back to BM25-only
 * when no embedding provider is configured.
 */
export async function searchConversations(
  query: string,
  projectPath?: string,
  limit?: number,
  internalOpts?: {
    /** Precomputed query embedding — lets searchAllConversations embed the
     * query once instead of once per conversation repo. */
    queryVec?: Float32Array;
  },
): Promise<SearchConversationsResult> {
  const rootPath = resolveConversationProjectPath(projectPath);
  const loaded = await loadConversationIndex(rootPath);
  if (!loaded) return { results: [], total_matches: 0 };

  const { bm25, repoName, indexPath, symbols } = loaded;
  const config = loadConfig();
  const topK = limit ?? 10;

  // BM25 results
  const bm25Results = searchBM25(bm25, query, topK * 2, config.bm25FieldWeights);
  const bm25Filtered = applyCutoff(bm25Results);

  // Try semantic search if embeddings available
  let semanticResults: Array<{ symbol: CodeSymbol; score: number }> = [];
  if (config.embeddingProvider) {
    try {
      const { createEmbeddingProvider, searchSemantic, configuredStaticModel } = await import("../search/semantic.js");
      const { getEmbeddingPath, getEmbeddingMetaPath, loadEmbeddingMeta } = await import("../storage/embedding-store.js");

      const embeddingPath = getEmbeddingPath(indexPath);
      // Conversations bypass the repo embedding cache and its model check.
      const staticModel = configuredStaticModel(config);
      const compatible = staticModel === null ||
        (await loadEmbeddingMeta(getEmbeddingMetaPath(indexPath)))?.model === staticModel;
      const embeddings = compatible ? await loadConversationEmbeddingsCached(embeddingPath) : null;

      if (embeddings && embeddings.size > 0) {
        let qEmb = internalOpts?.queryVec;
        if (!qEmb) {
          const provider = createEmbeddingProvider(config.embeddingProvider, config);
          const [queryVec] = await provider.embed([query], "query");
          if (queryVec) qEmb = new Float32Array(queryVec);
        }
        if (qEmb) {
          semanticResults = searchSemantic(qEmb, embeddings, symbols, topK * 2);
        }
      }
    } catch {
      // Semantic search failed — fall back to BM25 only
    }
  }

  const finalResults = fuseConversationResults(bm25Filtered, semanticResults, topK);
  const results = finalResults.map((r) => toConversationResult(r, repoName));
  return { results, total_matches: results.length };
}

/**
 * Conversation repos searched at once.
 *
 * Four rather than the code path's two: a conversation index is far smaller than a repository index,
 * and the work is dominated by per-repo setup rather than by one large allocation. The point is that
 * the number is BOUNDED and does not grow with how many projects the machine has accumulated.
 * `CODESIFT_CONVERSATION_SEARCH_CONCURRENCY` overrides.
 */
const CONVERSATION_SEARCH_CONCURRENCY = (() => {
  const raw = Number(process.env["CODESIFT_CONVERSATION_SEARCH_CONCURRENCY"]);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 4;
})();

/**
 * Search ALL indexed conversation projects at once.
 * Iterates over all `conversations/*` repos in the registry,
 * searches each, merges and re-ranks results.
 */
export async function searchAllConversations(
  query: string,
  limit?: number,
): Promise<SearchConversationsResult & { projects_searched: number }> {
  const { listRepos } = await import("../storage/registry.js");
  const config = loadConfig();
  const repos = await listRepos(config.registryPath);

  const conversationRepos = repos.filter(
    (r) => r.name.startsWith("conversations/") && !r.name.includes("conv-test") && !r.name.includes("conv-ret"),
  );

  // Embed the query ONCE for all repos. Previously each repo embedded the
  // same query independently and the loop was sequential — with ~20+
  // conversation repos that compounded to a p50 of 8.1s per call.
  let queryVec: Float32Array | undefined;
  if (config.embeddingProvider && conversationRepos.length > 0) {
    try {
      const { createEmbeddingProvider } = await import("../search/semantic.js");
      const provider = createEmbeddingProvider(config.embeddingProvider, config);
      const [vec] = await provider.embed([query], "query");
      if (vec) queryVec = new Float32Array(vec);
    } catch {
      // No embed → per-repo searches fall back to BM25-only
    }
  }

  // Bounded fan-out. This was one `Promise.all` over every conversation repo, written when the
  // comment above said "~20+"; this install has 1,258, so a single call put 1,258 index loads and
  // BM25 builds in flight at once, past the two-at-a-time gate that exists for exactly that on the
  // code path. Measured: 53.7 s and 2,784 MB retained. A worker pool keeps the same total work and
  // the same results while bounding what is resident at any instant.
  const searchOne = async (repo: { name: string; root: string }): Promise<ConversationSearchResult[]> => {
    try {
      const { results } = await searchConversations(
        query,
        repo.root,
        limit ?? 10,
        queryVec ? { queryVec } : {},
      );
      return results.map((r) => ({ ...r, project: repo.name }) as ConversationSearchResult);
    } catch {
      return []; // Skip repos that fail to load
    }
  };
  const perRepo: ConversationSearchResult[][] = new Array(conversationRepos.length);
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(CONVERSATION_SEARCH_CONCURRENCY, conversationRepos.length) },
    async () => {
      for (;;) {
        const i = cursor++;
        const repo = conversationRepos[i];
        if (repo === undefined) return;
        perRepo[i] = await searchOne(repo);
      }
    },
  );
  await Promise.all(workers);
  const allResults: ConversationSearchResult[] = perRepo.flat();

  // Sort by score descending, take top limit
  allResults.sort((a, b) => b.score - a.score);
  const topK = limit ?? 10;
  const trimmed = allResults.slice(0, topK);

  return {
    results: trimmed,
    total_matches: trimmed.length,
    projects_searched: conversationRepos.length,
  };
}
