import { getIndexSummary } from "./index-tools.js";
import { collectImportEdges } from "../utils/import-graph.js";

export interface BoundaryRule {
  from: string;
  cannot_import?: string[];
  can_only_import?: string[];
}

export interface BoundaryViolation {
  file: string;
  imports: string;
  rule_from: string;
  reason: string;
}

export interface CheckBoundariesResult {
  violations: BoundaryViolation[];
  edges_checked: number;
  rules_applied: number;
  passed: boolean;
  incomplete: boolean;
  files_checked: number;
  total_files: number;
  next_offset?: number;
  index_updated_at?: number;
}

// A hard ceiling keeps a cold parse bounded even when the repo spans many applications.
const MAX_BOUNDARY_FILES = 512;

/**
 * Check architecture boundary rules against the import graph.
 *
 * Rules use path substring matching:
 *   { from: "src/domain", cannot_import: ["src/infrastructure", "src/api"] }
 *   { from: "src/api", can_only_import: ["src/domain", "src/application"] }
 *
 * `cannot_import` — files matching `from` must NOT import files matching any listed pattern.
 * `can_only_import` — files matching `from` may ONLY import files matching one of the listed patterns.
 */
export async function checkBoundaries(
  repo: string,
  rules: BoundaryRule[],
  options?: { file_pattern?: string | undefined; max_files?: number | undefined; file_offset?: number | undefined; index_updated_at?: number | undefined },
): Promise<CheckBoundariesResult> {
  if (!rules.length) {
    return { violations: [], edges_checked: 0, rules_applied: 0, passed: true, incomplete: false, files_checked: 0, total_files: 0 };
  }

  const index = await getIndexSummary(repo);
  if (!index) throw new Error(`Repository not found: ${repo}`);

  const limit = options?.max_files ?? MAX_BOUNDARY_FILES;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_BOUNDARY_FILES) {
    throw new Error(`max_files must be an integer from 1 to ${MAX_BOUNDARY_FILES}`);
  }
  const matching = index.files.filter((file) => !options?.file_pattern || file.path.includes(options.file_pattern));
  const offset = options?.file_offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0 || (offset > 0 && offset >= matching.length)) {
    throw new Error("file_offset must be an integer within the matching file set");
  }
  if (offset > 0 && options?.index_updated_at !== index.updated_at) {
    throw new Error("Boundary scan index changed or revision missing; restart at file_offset 0");
  }
  const incomplete = offset > 0 || matching.length > limit;
  // Sort only paginated scans, preserving the existing full-scan edge order.
  const selected = incomplete
    ? matching.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0).slice(offset, offset + limit)
    : matching;
  const nextOffset = offset + selected.length;
  // Limit sources, not the resolution context: imports can point outside the scope.
  const filter = selected.length === index.files.length ? undefined : new Set(selected.map((file) => file.path));
  const edges = await collectImportEdges(index, filter);

  const violations: BoundaryViolation[] = [];
  let edgesChecked = 0;

  for (const edge of edges) {
    edgesChecked++;

    for (const rule of rules) {
      if (!edge.from.includes(rule.from)) continue;

      if (rule.cannot_import) {
        for (const forbidden of rule.cannot_import) {
          if (edge.to.includes(forbidden)) {
            violations.push({
              file: edge.from,
              imports: edge.to,
              rule_from: rule.from,
              reason: `"${rule.from}" cannot import "${forbidden}"`,
            });
          }
        }
      }

      if (rule.can_only_import) {
        const allowed = rule.can_only_import.some((pattern) => edge.to.includes(pattern));
        if (!allowed) {
          violations.push({
            file: edge.from,
            imports: edge.to,
            rule_from: rule.from,
            reason: `"${rule.from}" can only import [${rule.can_only_import.join(", ")}]`,
          });
        }
      }
    }
  }

  return {
    violations,
    edges_checked: edgesChecked,
    rules_applied: rules.length,
    passed: !incomplete && violations.length === 0,
    incomplete,
    files_checked: selected.length,
    total_files: matching.length,
    index_updated_at: index.updated_at,
    ...(nextOffset < matching.length ? { next_offset: nextOffset } : {}),
  };
}
