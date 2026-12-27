import type { CodeSymbol } from "../types.js";

export interface ConversationSearchResult {
  session_id: string;
  timestamp: string;
  git_branch: string;
  user_question: string;
  assistant_answer: string;
  score: number;
  file: string;
  turn_index: number;
  project?: string;
}

export interface SearchConversationsResult {
  results: ConversationSearchResult[];
  total_matches: number;
}

/**
 * Map a SearchResult to a ConversationSearchResult with metadata extraction.
 */
export function toConversationResult(r: { symbol: CodeSymbol; score: number }, repoName?: string): ConversationSearchResult {
  const sym = r.symbol;
  const source = sym.source ?? "";
  const sepIdx = source.indexOf("\n---\n");
  const assistantAnswer = sepIdx >= 0 ? source.slice(sepIdx + 5, sepIdx + 505) : "";
  const turnMatch = sym.id.match(/:turn_(\d+):/);
  const turnIndex = turnMatch ? parseInt(turnMatch[1]!, 10) : 0;

  // Parse signature for metadata: "timestamp\nuser_text" or "timestamp | branch\nuser_text"
  const sig = sym.signature ?? "";
  const firstNewline = sig.indexOf("\n");
  const metaLine = firstNewline >= 0 ? sig.slice(0, firstNewline) : "";
  const metaParts = metaLine.split(" | ");
  // Check if first part looks like a timestamp (starts with 20)
  const timestamp = metaParts[0]?.startsWith("20") ? metaParts[0] : "";
  const gitBranch = timestamp ? (metaParts[1] ?? "") : "";

  return {
    session_id: sym.parent ?? "",
    timestamp,
    git_branch: gitBranch,
    user_question: sym.name,
    assistant_answer: assistantAnswer,
    score: r.score,
    file: sym.file,
    turn_index: turnIndex,
    ...(repoName ? { project: repoName } : {}),
  };
}

export function fuseConversationResults(
  bm25Results: Array<{ symbol: CodeSymbol; score: number }>,
  semanticResults: Array<{ symbol: CodeSymbol; score: number }>,
  topK: number,
): Array<{ symbol: CodeSymbol; score: number }> {
  if (semanticResults.length > 0) {
    const semanticMap = new Map<string, number>();
    for (const r of semanticResults) {
      semanticMap.set(r.symbol.id, r.score);
    }

    // Add semantic similarity as a bonus to BM25 score (scaled to ~20% of BM25 range)
    const maxBm25 = bm25Results.length > 0 ? bm25Results[0]!.score : 1;
    const boosted = bm25Results.map((r) => {
      const semScore = semanticMap.get(r.symbol.id) ?? 0;
      return { symbol: r.symbol, score: r.score + semScore * maxBm25 * 0.2 };
    });

    // Also add semantic-only results not in BM25 (with lower base score)
    for (const r of semanticResults) {
      if (!bm25Results.some((b) => b.symbol.id === r.symbol.id)) {
        boosted.push({ symbol: r.symbol, score: r.score * maxBm25 * 0.15 });
      }
    }

    boosted.sort((a, b) => b.score - a.score);
    return boosted.slice(0, topK);
  }
  return bm25Results.slice(0, topK);
}
