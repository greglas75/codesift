/**
 * Secret scanning tool — detects hardcoded secrets in indexed files.
 *
 * Uses @sanity-labs/secret-scan for pattern matching. CodeSift adds:
 * - AST context (which function/class the secret is in)
 * - Confidence demotion for test/doc/placeholder contexts
 * - File-level caching keyed by mtime
 * - Inline allowlist via `// codesift:allow-secret`
 */

import { join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { currentAbortSignal, currentAnalysisSignal } from "../server-helpers/request-context.js";
import picomatch from "picomatch";
import { beforeAnalysisDeadline } from "./analysis-deadline.js";
import { findRepoSymbols, getIndexSummary } from "./index-tools.js";
import {
  getSecretCache,
  isMissingFileError,
  scanFileForSecrets,
  severityAtLeast,
  shouldSkipFile,
} from "./secret-scan-shared.js";
export {
  SEVERITY_MAP,
  classifyContext,
  enrichWithSymbolContext,
  getSecretCache,
  getSeverity,
  isAllowlisted,
  isDocFile,
  maskSecret,
  offsetToLine,
  onFileChanged,
  onFileDeleted,
  resetSecretCache,
  scanFileForSecrets,
} from "./secret-scan-shared.js";
export type {
  SecretCacheEntry,
  SecretContext,
  SecretFinding,
  SecretSeverity,
} from "./secret-scan-shared.js";
import { isTestFile } from "../utils/test-file.js";
import type { SecretFinding, SecretSeverity } from "./secret-scan-shared.js";

export interface ScanSecretsResult {
  findings: SecretFinding[];
  files_scanned: number;
  files_with_secrets: number;
  scan_coverage: "none" | "partial" | "full";
  files_failed?: number;
  partial_failure?: boolean;
  /** Set when the cap hid findings. Absent means `findings` is everything that matched. */
  truncated?: boolean;
  /** How many matched in total, when more matched than were returned. */
  total_findings?: number;
  /** Set when the walk did not finish: the remaining files were never looked at. */
  stopped_early?: "aborted" | "budget";
  hint?: string;
  incomplete?: string;
}

/**
 * Wall-clock ceiling for the file walk.
 *
 * Keep the existing short scan budget, including for callers outside MCP.
 */
const SCAN_BUDGET_MS = 60_000;

// ---------------------------------------------------------------------------
// Main handler
// ---------------------------------------------------------------------------

/**
 * Scan all indexed files in a repo for secrets.
 * Returns findings filtered by options.
 */
export async function scanSecrets(
  repo: string,
  options?: {
    file_pattern?: string | undefined;
    min_confidence?: "high" | "medium" | "low" | undefined;
    exclude_tests?: boolean | undefined;
    severity?: SecretSeverity | undefined;
    max_results?: number | undefined;
  },
): Promise<ScanSecretsResult> {
  const filePattern = options?.file_pattern;
  const excludeTests = options?.exclude_tests ?? true;
  const minSeverity = options?.severity ?? "low";
  const maxResults = options?.max_results ?? 200;
  const confidenceOrder = { high: 3, medium: 2, low: 1 };
  const minConfidenceLevel = confidenceOrder[options?.min_confidence ?? "medium"];
  const fileMatcher = filePattern ? picomatch(filePattern) : null;

  const abortSignal = currentAbortSignal();
  const budget = AbortSignal.timeout(SCAN_BUDGET_MS);
  const requestSignal = currentAnalysisSignal() ?? abortSignal;
  const signal = requestSignal ? AbortSignal.any([budget, requestSignal]) : budget;
  const allFindings: SecretFinding[] = [];
  let filesScanned = 0;
  let filesFailed = 0;
  let filesTotal: number | undefined;
  let indexedFiles: number | undefined;
  const filesWithSecrets = new Set<string>();

  function result(stoppedEarly?: "aborted" | "budget"): ScanSecretsResult {
    const totalFindings = allFindings.length;
    const truncated = totalFindings > maxResults;
    const cachedFiles = getSecretCache().get(repo)?.size ?? 0;
    let scanCoverage: ScanSecretsResult["scan_coverage"] = cachedFiles === 0 ? "none"
      : cachedFiles >= (indexedFiles ?? Infinity) ? "full" : "partial";
    if (stoppedEarly) scanCoverage = filesScanned > 0 ? "partial" : "none";

    const incomplete = stoppedEarly
      ? (filesTotal === undefined ? "file inventory pending" : `scanned ${filesScanned}/${filesTotal} files in scope`)
        + ". The unscanned files are NOT known to be clean. Narrow with file_pattern and re-run."
      : "";
    const truncationHint = truncated
      ? `Showing ${maxResults} of ${totalFindings} findings. Narrow with file_pattern / severity / min_confidence — the rest are NOT clean.`
      : "";
    const hint = [incomplete, truncationHint].filter(Boolean).join(" ");

    return {
      findings: truncated ? allFindings.slice(0, maxResults) : allFindings.slice(),
      ...(truncated && {
        truncated: true,
        total_findings: totalFindings,
      }),
      ...(stoppedEarly && { incomplete, stopped_early: stoppedEarly }),
      ...(hint && { hint }),
      files_scanned: filesScanned,
      files_with_secrets: filesWithSecrets.size,
      scan_coverage: scanCoverage,
      ...(filesFailed > 0 && { files_failed: filesFailed, partial_failure: true }),
    };
  }

  const partial = () => result(abortSignal?.aborted ? "aborted" : "budget");
  return beforeAnalysisDeadline(async () => {
    const index = await getIndexSummary(repo);
    if (signal.aborted) return partial();
    if (!index) {
      throw new Error(`Repository "${repo}" not found. Index it first with index_folder.`);
    }
    indexedFiles = index.files.length;
    const files: typeof index.files = [];
    let examined = 0;
    for (const file of index.files) {
      if (++examined % 256 === 0) await yieldTurn();
      if (signal.aborted) return partial();
      const { path } = file;
      if ((!fileMatcher || fileMatcher(path)) && (!excludeTests || !isTestFile(path)) && !shouldSkipFile(path)) {
        files.push(file);
      }
    }
    filesTotal = files.length;
    for (const file of files) {
      if (signal.aborted) break;
      try {
        const findings = await scanFileForSecrets(
          join(index.root, file.path),
          file.path,
          repo,
          () => findRepoSymbols(repo, { file: file.path, withSource: false }, { skipFreshness: true }),
        );
        if (signal.aborted) break;
        filesScanned++;
        const filtered = findings.filter(
          (f) => confidenceOrder[f.confidence] >= minConfidenceLevel && severityAtLeast(f.severity, minSeverity),
        );
        if (filtered.length > 0) {
          filesWithSecrets.add(file.path);
          allFindings.push(...filtered);
        }
      } catch (err: unknown) {
        if (signal.aborted || isMissingFileError(err)) continue;
        filesFailed++;
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[codesift] Secret scan failed for ${file.path}: ${message}`);
      }
    }
    return signal.aborted ? partial() : result();
  }, partial, signal);
}
