import { getCachedParse, setCachedParse } from "../../parser/parse-cache.js";
import { getParser } from "../../parser/parser-manager.js";
import { resolvePhpNamespace } from "../../tools/php-tools.js";

import { extractPythonImports, extractPythonImportsByRegex } from "../python-imports.js";
import { resolvePythonImport } from "../python-import-resolver.js";
import { extractPhpUseStatements } from "./language-imports.js";
import type { AddImportEdge, PythonImportContext, ImportGraphIndex } from "./types.js";

export async function collectPhpEdges(
  index: ImportGraphIndex,
  filePath: string,
  source: string,
  normalizedPaths: Map<string, string>,
  addEdge: AddImportEdge,
): Promise<void> {
  if (!filePath.endsWith(".php")) return;
  let imports: string[];
  try {
    const parser = await getParser("php");
    // The bundled PHP grammar misparses rooted group imports. The leading separator
    // is semantically redundant in a use declaration; normalize it before parsing.
    const tree = parser?.parse(source.replace(/(\buse\s+)\\(?=\w+(?:\\\w+)*\\\{)/gi, "$1 "));
    if (!tree) throw new Error("PHP parse tree unavailable");
    try {
      // Only namespace imports are declarations; comments, strings and trait uses are not.
      imports = tree.rootNode.descendantsOfType("namespace_use_declaration")
        .flatMap((node) => extractPhpUseStatements(node.text));
    } finally {
      tree.delete();
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    // Do not fall back to the raw-source regex: it mistakes commented/quoted uses for edges.
    console.warn(`[import-graph] PHP extraction failed for ${filePath}: ${message}`);
    return;
  }
  for (const fqcn of new Set(imports)) {
    try {
      const resolved = await resolvePhpNamespace(index.repo, fqcn);
      if (!resolved.exists || !resolved.file_path) continue;
      const candidate = resolved.file_path.replace(/^\.\//, "");
      const targetFile = index.files.some((file) => file.path === candidate)
        ? candidate
        : normalizedPaths.get(candidate.replace(/\.php$/, "")) ?? null;
      if (targetFile && targetFile !== filePath) addEdge(filePath, targetFile);
    } catch {
      // Missing composer.json or malformed PSR-4 metadata contributes no edge.
    }
  }
}

/**
 * Returns whether the AST path handled the file. On `false` the caller runs the regex fallback —
 * previously there was none, so a parser failure deleted every import edge in the file silently.
 */
export async function collectPythonEdges(
  filePath: string,
  source: string,
  context: PythonImportContext,
  addEdge: AddImportEdge,
): Promise<{ astHandled: boolean }> {
  if (context.disabled || !filePath.endsWith(".py")) return { astHandled: true };
  try {
    const parser = await getParser("python");
    if (!parser) return { astHandled: false };
    let tree = getCachedParse("python", source);
    if (!tree) {
      tree = parser.parse(source);
      if (!tree) return { astHandled: false };
      setCachedParse("python", source, tree);
    }
    for (const imported of extractPythonImports(tree)) {
      const targetFile = resolvePythonImport(
        { module: imported.module, level: imported.level },
        filePath,
        context.indexedFiles,
        context.srcLayout,
      );
      if (targetFile) {
        addEdge(filePath, targetFile, {
          type_only: imported.is_type_only,
          star_import: imported.is_star,
        });
      }
    }
    return { astHandled: true };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[import-graph] python extraction failed for ${filePath}: ${message} — falling back to regex`,
    );
    return { astHandled: false };
  }
}

/** Regex-derived Python edges, resolved through the SAME resolver the AST path uses. */
export function collectPythonRegexEdges(
  filePath: string,
  source: string,
  context: PythonImportContext,
  addEdge: AddImportEdge,
): void {
  if (context.disabled || !filePath.endsWith(".py")) return;
  for (const imported of extractPythonImportsByRegex(source)) {
    const targetFile = resolvePythonImport(
      { module: imported.module, level: imported.level },
      filePath,
      context.indexedFiles,
      context.srcLayout,
    );
    if (targetFile) {
      addEdge(filePath, targetFile, { type_only: imported.is_type_only, star_import: imported.is_star });
    }
  }
}
