import { loadConfig } from "../config.js";
import { getClaudeConversationProjectPath } from "./conversation-paths.js";
import { searchConversations } from "./conversation-search-tools.js";
import type { ConversationSearchResult } from "./conversation-search-results.js";

export interface FindConversationsForSymbolResult {
  symbol: { name: string; file: string; kind: string };
  conversations: ConversationSearchResult[];
  session_count: number;
}

/**
 * Find conversation turns that mention a given symbol name.
 *
 * Resolves the symbol in the code repo first, then searches the matching
 * Claude Code conversation directory for discussions of that symbol.
 */
export async function findConversationsForSymbol(
  symbolName: string,
  repo: string,
  limit?: number,
): Promise<FindConversationsForSymbolResult> {
  let resolvedSymbol = { name: symbolName, file: "", kind: "" };
  let projectPath: string | undefined;

  try {
    const { searchSymbols } = await import("./search-tools.js");
    const symbolResults = await searchSymbols(repo, symbolName, {
      include_source: false,
      detail_level: "compact",
      top_k: 10,
    });
    const bestMatch =
      symbolResults.find((r) => r.symbol.name === symbolName) ??
      symbolResults.find((r) => r.symbol.name.toLowerCase() === symbolName.toLowerCase()) ??
      symbolResults[0];

    if (bestMatch) {
      resolvedSymbol = {
        name: bestMatch.symbol.name,
        file: bestMatch.symbol.file,
        kind: bestMatch.symbol.kind,
      };
    }
  } catch {
    // Fall back to plain-text search using the provided symbol name.
  }

  try {
    const { getRepo } = await import("../storage/registry.js");
    const config = loadConfig();
    const repoMeta = await getRepo(config.registryPath, repo);
    if (repoMeta) {
      projectPath = getClaudeConversationProjectPath(repoMeta.root);
    }
  } catch {
    // Fall back to the current project's conversations if repo lookup fails.
  }

  const { results } = await searchConversations(resolvedSymbol.name, projectPath, limit ?? 5);

  const uniqueSessions = new Set(results.map((r) => r.session_id));

  return {
    symbol: resolvedSymbol,
    conversations: results,
    session_count: uniqueSessions.size,
  };
}
