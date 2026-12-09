import { getIndexSummary, streamRepoSymbols } from "./index-tools.js";
import { KotlinResultLimit, type KotlinResultOptions } from "./kotlin-result-limit.js";
import type { IndexSummary } from "../storage/sqlite-index-store.js";
import type { CodeSymbol } from "../types.js";

export interface KmpMatchedDeclaration {
  name: string;
  kind: string;
  expect_source_set: string;
  actual_source_sets: string[];
}
export interface KmpMissingDeclaration {
  name: string;
  kind: string;
  source_set: string;
  missing_from: string[];
}
export interface KmpOrphanDeclaration {
  name: string;
  kind: string;
  source_set: string;
  file: string;
}
export interface KmpAnalysisResult {
  total_expects: number;
  fully_matched: number;
  source_sets_detected: string[];
  matched: KmpMatchedDeclaration[];
  missing_actuals: KmpMissingDeclaration[];
  orphan_actuals: KmpOrphanDeclaration[];
  truncated: boolean;
}

interface GroupedDeclarations {
  expects: Array<{ sym: CodeSymbol; sourceSet: string }>;
  actuals: Array<{ sym: CodeSymbol; sourceSet: string }>;
}

function parseSourceSet(filePath: string): string | null {
  return /src\/(\w+Main)\/kotlin\//.exec(filePath)?.[1] ?? null;
}

function collectSourceSets(index: IndexSummary): Set<string> {
  const sourceSets = new Set<string>();
  for (const file of index.files) {
    const sourceSet = parseSourceSet(file.path);
    if (sourceSet) sourceSets.add(sourceSet);
  }
  return sourceSets;
}

/**
 * The expect/actual marker lives in `meta`, not in `source`, so this folds over pages without
 * reading a single body — and never holds the index resident. Groups fill in index order.
 */
async function groupDeclarations(repo: string): Promise<Map<string, GroupedDeclarations>> {
  const groups = new Map<string, GroupedDeclarations>();
  await streamRepoSymbols(repo, { withSource: false }, (batch) => {
  for (const symbol of batch) {
    const modifier = symbol.meta?.["kmp_modifier"];
    if (modifier !== "expect" && modifier !== "actual") continue;
    const sourceSet = parseSourceSet(symbol.file);
    if (!sourceSet) continue;
    const key = `${symbol.kind}::${symbol.name}`;
    const group = groups.get(key) ?? { expects: [], actuals: [] };
    groups.set(key, group);
    if (modifier === "expect") group.expects.push({ sym: symbol, sourceSet });
    else group.actuals.push({ sym: symbol, sourceSet });
  }
  }, { skipFreshness: true });
  return groups;
}

function appendOrphans(
  group: GroupedDeclarations,
  orphanActuals: KmpOrphanDeclaration[],
  limit: KotlinResultLimit,
): void {
  for (const { sym, sourceSet } of group.actuals) {
    if (!limit.hasRoom(orphanActuals)) break;
    orphanActuals.push({ name: sym.name, kind: sym.kind, source_set: sourceSet, file: sym.file });
  }
}

function appendExpectedResults(
  group: GroupedDeclarations,
  platformSourceSets: string[],
  result: KmpAnalysisResult,
  limit: KotlinResultLimit,
): void {
  const actualSets = group.actuals.map((actual) => actual.sourceSet);
  const actualSetNames = new Set(actualSets);
  const missingFrom = platformSourceSets.filter((sourceSet) => !actualSetNames.has(sourceSet));
  if (missingFrom.length === 0 && actualSets.length > 0) result.fully_matched += group.expects.length;
  for (const expected of group.expects) {
    if (actualSets.length > 0 && limit.hasRoom(result.matched)) {
      result.matched.push({
        name: expected.sym.name,
        kind: expected.sym.kind,
        expect_source_set: expected.sourceSet,
        actual_source_sets: limit.take(actualSets),
      });
    }
    if (missingFrom.length > 0 && limit.hasRoom(result.missing_actuals)) {
      result.missing_actuals.push({
        name: expected.sym.name,
        kind: expected.sym.kind,
        source_set: expected.sourceSet,
        missing_from: limit.take(missingFrom),
      });
    }
  }
}

function buildAnalysis(
  groups: Map<string, GroupedDeclarations>,
  sourceSets: Set<string>,
  limit: KotlinResultLimit,
): KmpAnalysisResult {
  const result: KmpAnalysisResult = {
    total_expects: [...groups.values()].reduce((count, group) => count + group.expects.length, 0),
    fully_matched: 0,
    source_sets_detected: limit.take([...sourceSets].sort()),
    matched: [],
    missing_actuals: [],
    orphan_actuals: [],
    truncated: false,
  };
  const platformSourceSets = [...sourceSets].filter((sourceSet) => sourceSet !== "commonMain");
  for (const group of groups.values()) {
    if (group.expects.length === 0) appendOrphans(group, result.orphan_actuals, limit);
    else appendExpectedResults(group, platformSourceSets, result, limit);
  }
  result.truncated = limit.truncated;
  return result;
}

/** Match Kotlin Multiplatform expect/actual declarations across source sets. */
export async function analyzeKmpDeclarations(repo: string, options?: KotlinResultOptions): Promise<KmpAnalysisResult> {
  const limit = new KotlinResultLimit(options?.max_results);
  const index = await getIndexSummary(repo);
  if (!index) throw new Error(`Repository "${repo}" not found. Index it first with index_folder.`);
  return buildAnalysis(await groupDeclarations(repo), collectSourceSets(index), limit);
}
