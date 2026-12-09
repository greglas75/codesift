import { getIndexSummary, streamRepoSymbols } from "./index-tools.js";
import { KotlinResultLimit, type KotlinResultOptions } from "./kotlin-result-limit.js";

export interface ExtensionFunctionResult {
  receiver_type: string;
  extensions: Array<{
    name: string;
    file: string;
    start_line: number;
    signature?: string;
    docstring?: string;
  }>;
  total: number;
  truncated: boolean;
}

/** Return a capped list of extensions for the receiver type and their full match count. */
export async function findExtensionFunctions(
  repo: string,
  receiverType: string,
  options?: KotlinResultOptions & { file_pattern?: string },
): Promise<ExtensionFunctionResult> {
  const limit = new KotlinResultLimit(options?.max_results);
  const summary = await getIndexSummary(repo);
  if (!summary) {
    throw new Error(`Repository "${repo}" not found. Index it first with index_folder.`);
  }

  const pattern = `${receiverType}.`;
  let extensions: ExtensionFunctionResult["extensions"] = [];
  let total = 0;
  const retainSortedPrefix = () => {
    extensions.sort((a, b) => a.file.localeCompare(b.file) || a.start_line - b.start_line);
    extensions = limit.take(extensions);
  };
  await streamRepoSymbols(repo, { kinds: ["function"], withSource: false }, (batch) => {
    for (const sym of batch) {
      if (sym.kind !== "function" || !sym.signature) continue;
      if (options?.file_pattern && !sym.file.includes(options.file_pattern)) continue;

      const sig = sym.signature.replace(/^suspend\s+/, "");
      if (!sig.startsWith(pattern) && !sig.startsWith(`${receiverType}<`)) continue;
      total++;
      extensions.push({
        name: sym.name,
        file: sym.file,
        start_line: sym.start_line,
        signature: sym.signature,
        ...(sym.docstring ? { docstring: sym.docstring } : {}),
      });
      if (extensions.length === 2 * limit.max) retainSortedPrefix();
    }
  }, { skipFreshness: true });
  retainSortedPrefix();
  return { receiver_type: receiverType, extensions, total, truncated: limit.truncated };
}
