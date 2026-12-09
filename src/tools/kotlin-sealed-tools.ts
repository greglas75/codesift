import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { findRepoSymbols, getIndexSummary, streamRepoSymbols } from "./index-tools.js";
import { KotlinResultLimit, type KotlinResultOptions } from "./kotlin-result-limit.js";
import type { IndexSummary } from "../storage/sqlite-index-store.js";
import type { CodeSymbol } from "../types.js";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface SealedHierarchyResult {
  sealed_class: { name: string; file: string; start_line: number; kind: string };
  subtypes: Array<{ name: string; file: string; start_line: number; kind: string }>;
  when_blocks: Array<{
    file: string;
    line: number;
    branches_found: string[];
    branches_missing: string[];
    is_exhaustive: boolean;
  }>;
  total_subtypes: number;
  total_when_blocks: number;
  all_exhaustive: boolean;
  truncated: boolean;
}

type WhenBlock = SealedHierarchyResult["when_blocks"][number];
const KOTLIN_READ_BATCH_SIZE = 16;

/** The first class/interface of that name whose body says `sealed` — a `WHERE name = ?` read. */
async function findSealedSymbol(repo: string, sealedClassName: string): Promise<CodeSymbol | undefined> {
  const named = await findRepoSymbols(
    repo,
    { name: sealedClassName, withSource: true },
    { skipFreshness: true },
  );
  return named.find(
    (symbol) => (symbol.kind === "class" || symbol.kind === "interface")
      && symbol.source?.includes("sealed"),
  );
}

/**
 * Folded over pages, one pass over every kind: classes and interfaces interleave in index order,
 * and that order is the order subtypes are reported in.
 */
async function collectSubtypes(
  repo: string,
  sealedClassName: string,
  limit: KotlinResultLimit,
) {
  const escapedClassName = escapeRegExp(sealedClassName);
  const subtypePattern = new RegExp(
    `:\\s*(?:[\\w<>,\\s]+,\\s*)?${escapedClassName}\\s*[({,)]|:\\s*${escapedClassName}\\s*$`,
  );
  const subtypes: SealedHierarchyResult["subtypes"] = [];
  const subtypeNames = new Set<string>();
  let totalSubtypes = 0;
  await streamRepoSymbols(repo, { withSource: true, kinds: ["class", "interface"] }, (batch) => {
    for (const symbol of batch) {
      const isCandidate = (symbol.kind === "class" || symbol.kind === "interface")
        && symbol.name !== sealedClassName
        && symbol.source !== undefined
        && subtypePattern.test(symbol.source);
      if (isCandidate) {
        totalSubtypes++;
        subtypeNames.add(symbol.name);
        if (limit.hasRoom(subtypes)) {
          subtypes.push({ name: symbol.name, file: symbol.file, start_line: symbol.start_line, kind: symbol.kind });
        }
      }
    }
  }, { skipFreshness: true });
  return { subtypes, subtypeNames, totalSubtypes };
}

function findClosingBrace(source: string, blockStart: number): number {
  let depth = 1;
  let blockEnd = blockStart;
  let quote: "\"" | "'" | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let index = blockStart; index < source.length && depth > 0; index++) {
    const char = source[index]!;
    const next = source[index + 1];
    if (lineComment) {
      if (char === "\n") lineComment = false;
    } else if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        index++;
      }
    } else if (quote) {
      if (char === "\\") index++;
      else if (char === quote) quote = null;
    } else if (char === "/" && next === "/") {
      lineComment = true;
      index++;
    } else if (char === "/" && next === "*") {
      blockComment = true;
      index++;
    } else if (char === "\"" || char === "'") {
      quote = char;
    } else if (char === "{") depth++;
    else if (char === "}") depth--;
    blockEnd = index;
  }
  return blockEnd;
}

function* analyzeWhenSource(
  source: string,
  file: string,
  subtypePatterns: ReadonlyMap<string, RegExp>,
  maxBranches: number,
): Generator<{ block: WhenBlock; truncated: boolean }> {
  const whenPattern = /\bwhen\s*\([^)]*\)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = whenPattern.exec(source)) !== null) {
    const blockEnd = findClosingBrace(source, match.index + match[0].length);
    const blockContent = source.slice(match.index, blockEnd + 1);
    const branchesFound: string[] = [];
    const branchesMissing: string[] = [];
    let foundCount = 0;
    for (const [name, pattern] of subtypePatterns) {
      const found = pattern.test(blockContent);
      if (found) foundCount++;
      const branches = found ? branchesFound : branchesMissing;
      if (branches.length < maxBranches) branches.push(name);
    }
    if (foundCount === 0) continue;
    const missingCount = subtypePatterns.size - foundCount;
    yield {
      block: {
        file,
        line: source.slice(0, match.index).split("\n").length,
        branches_found: branchesFound,
        branches_missing: branchesMissing,
        is_exhaustive: missingCount === 0,
      },
      truncated: foundCount > maxBranches || missingCount > maxBranches,
    };
  }
}

async function* readKotlinSources(index: IndexSummary) {
  const files = index.files.filter(({ path }) => /\.kts?$/.test(path));
  for (let start = 0; start < files.length; start += KOTLIN_READ_BATCH_SIZE) {
    const batch = files.slice(start, start + KOTLIN_READ_BATCH_SIZE);
    yield* await Promise.all(batch.map(async ({ path }) => {
      try {
        return { file: path, source: await readFile(join(index.root, path), "utf-8") };
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to read indexed Kotlin file "${path}": ${message}`);
      }
    }));
  }
}

async function collectWhenBlocks(
  index: IndexSummary,
  subtypeNames: Set<string>,
  limit: KotlinResultLimit,
) {
  const subtypePatterns = new Map([...subtypeNames].sort().map((name) => [
    name, new RegExp(`\\b(?:is\\s+)?${escapeRegExp(name)}\\b`),
  ] as const));
  const whenBlocks: WhenBlock[] = [];
  let totalWhenBlocks = 0;
  let hasMissingBranch = false;
  for await (const { file, source } of readKotlinSources(index)) {
    for (const { block, truncated } of analyzeWhenSource(source, file, subtypePatterns, limit.max)) {
      totalWhenBlocks++;
      hasMissingBranch ||= !block.is_exhaustive;
      if (limit.hasRoom(whenBlocks)) {
        limit.truncated ||= truncated;
        whenBlocks.push(block);
      }
    }
  }
  return { whenBlocks, totalWhenBlocks, allExhaustive: totalWhenBlocks > 0 && !hasMissingBranch };
}

/** Analyze a sealed class/interface hierarchy and its when blocks. */
export async function analyzeSealedHierarchy(
  repo: string,
  sealedClassName: string,
  options?: KotlinResultOptions,
): Promise<SealedHierarchyResult> {
  const limit = new KotlinResultLimit(options?.max_results);
  const index = await getIndexSummary(repo);
  if (!index) throw new Error(`Repository "${repo}" not found. Index it first with index_folder.`);
  const sealedSymbol = await findSealedSymbol(repo, sealedClassName);
  if (!sealedSymbol) {
    throw new Error(
      `Sealed class/interface "${sealedClassName}" not found. Ensure the file is indexed.`,
    );
  }
  const { subtypes, subtypeNames, totalSubtypes } = await collectSubtypes(repo, sealedClassName, limit);
  const { whenBlocks, totalWhenBlocks, allExhaustive } = await collectWhenBlocks(index, subtypeNames, limit);
  return {
    sealed_class: {
      name: sealedSymbol.name,
      file: sealedSymbol.file,
      start_line: sealedSymbol.start_line,
      kind: sealedSymbol.kind,
    },
    subtypes,
    when_blocks: whenBlocks,
    total_subtypes: totalSubtypes,
    total_when_blocks: totalWhenBlocks,
    all_exhaustive: allExhaustive,
    truncated: limit.truncated,
  };
}
