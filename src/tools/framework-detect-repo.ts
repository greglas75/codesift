import { join } from "node:path";
import { FRAMEWORK_SOURCE_SAMPLE, detectFrameworks, type Framework } from "../utils/framework-detect.js";
import { findRepoSymbols, getIndexSummary, streamRepoSymbols } from "./index-tools.js";

/**
 * Framework detection for a repo by name, without materialising its index (ADR-004 stage 2).
 *
 * The Hono tools, nest_audit and the cross-repo resolver each loaded the whole index only to run
 * `detectFrameworks` (file list + the first 200 symbols' source) and, for Hono, to find the first
 * symbol containing `new Hono(`. The summary carries `getCodeIndex`'s null semantics (unknown or
 * stale → null) and runs the freshness check once; the reads after it skip it. Rows come back in
 * rowid order. Cross-repo contract discovery opts into a producer search beyond the sample.
 */
export interface RepoFrameworkScan {
  root: string;
  files: ReadonlyArray<{ path: string }>;
  frameworks: Set<Framework>;
}

export async function detectRepoFrameworks(
  repo: string,
  opts?: { findLateProducers?: boolean },
): Promise<RepoFrameworkScan | null> {
  const summary = await getIndexSummary(repo);
  if (!summary) return null;
  const sample = await findRepoSymbols(
    repo,
    { withSource: true, limit: FRAMEWORK_SOURCE_SAMPLE },
    { skipFreshness: true },
  );
  const frameworks = detectFrameworks({ files: summary.files, symbols: sample });
  if (opts?.findLateProducers && summary.symbol_count > FRAMEWORK_SOURCE_SAMPLE) {
    await detectLateProducers(repo, frameworks);
  }
  return { root: summary.root, files: summary.files, frameworks };
}

const PRODUCER_SOURCE_MARKERS = {
  hono: ["Hono", "hono", "factory.createApp"],
  nestjs: ["@nestjs/", "NestFactory"],
} as const;

async function detectLateProducers(repo: string, frameworks: Set<Framework>): Promise<void> {
  const missing = (["hono", "nestjs"] as const).filter((framework) => !frameworks.has(framework));
  if (missing.length === 0) return;
  await streamRepoSymbols(
    repo,
    { withSource: true, sourceContainsAny: missing.flatMap((framework) => [...PRODUCER_SOURCE_MARKERS[framework]]) },
    (batch) => {
      for (let start = 0; start < batch.length; start += FRAMEWORK_SOURCE_SAMPLE) {
        const symbols = batch.slice(start, start + FRAMEWORK_SOURCE_SAMPLE);
        const detected = detectFrameworks({ files: [], symbols });
        for (const framework of missing) if (detected.has(framework)) frameworks.add(framework);
        if (missing.every((framework) => frameworks.has(framework))) return false;
      }
      return true;
    },
    { skipFreshness: true },
  );
}

/** `new Hono()`, `new Hono<…>()`, `new OpenAPIHono()` and `new OpenAPIHono<…>()`. */
const HONO_INSTANTIATION = /new\s+(?:Hono|OpenAPIHono)\s*(?:<[^>]*>)?\s*\(/;

/**
 * The entry file of a repo's Hono app: the first symbol (index order) whose source instantiates
 * Hono, as an absolute path. `route-tools/hono.ts` has its own resolver that prefers non-test files —
 * a different rule. Pages through the table and stops at the first hit instead of holding
 * every symbol's source to scan it.
 */
export async function resolveRepoHonoEntryFile(repo: string, root: string): Promise<string | null> {
  let found: string | null = null;
  await streamRepoSymbols(
    repo,
    // Every HONO_INSTANTIATION match contains the literal "Hono", so the store can skip the rest.
    { withSource: true, sourceContainsAny: ["Hono"] },
    (batch) => {
      const hit = batch.find((sym) => sym.source !== undefined && HONO_INSTANTIATION.test(sym.source));
      if (!hit) return true;
      found = join(root, hit.file);
      return false;
    },
    { skipFreshness: true },
  );
  return found;
}
