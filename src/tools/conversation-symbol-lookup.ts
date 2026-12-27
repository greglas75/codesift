import { loadConfig } from "../config.js";
import { getClaudeConversationProjectPath } from "./conversation-paths.js";
import { searchConversations } from "./conversation-search-tools.js";
import type { ConversationSearchResult } from "./conversation-search-results.js";

export interface FindConversationsForSymbolResult {
  symbol: { name: string; file: string; kind: string };
  conversations: ConversationSearchResult[];
  /** Sessions the returned `conversations` come from — not every session that mentions the symbol. */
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

  // Checked first: without a repo there is no project to search, and the current directory's
  // conversations would be an answer about something else.
  const { getRepo } = await import("../storage/registry.js");
  const repoMeta = await getRepo(loadConfig().registryPath, repo);
  if (!repoMeta) throw new Error(`Repository "${repo}" not found. Index it first with index_folder.`);
  const projectPath = getClaudeConversationProjectPath(repoMeta.root);

  try {
    const { searchSymbols } = await import("./search-tools.js");
    const symbolResults = await searchSymbols(repo, symbolName, {
      include_source: false,
      detail_level: "compact",
      top_k: 10,
    });
    // Only the name that was asked for: the closest other symbol would be searched under its own name.
    const bestMatch =
      symbolResults.find((r) => r.symbol.name === symbolName) ??
      symbolResults.find((r) => r.symbol.name.toLowerCase() === symbolName.toLowerCase());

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

  const { results } = await searchConversations(resolvedSymbol.name, projectPath, limit ?? 5);

  const uniqueSessions = new Set(results.map((r) => r.session_id));

  return {
    symbol: resolvedSymbol,
    conversations: results,
    session_count: uniqueSessions.size,
  };
}
