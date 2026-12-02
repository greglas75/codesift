import { findRepoSymbolsInFiles, getIndexSummary } from "./index-tools.js";
import { runGit, runGitPrefix } from "./git-exec.js";
import { buildGitDiffArgs } from "../utils/git-validation.js";
import type { CodeSymbol, FileEntry } from "../types.js";
import { assertGitTreeMatches } from "./git-tree-guard.js";
import { diffHeaderPath } from "./dup-check-git.js";
import { summarizeDiffCoverage, type ChangedPath, type DiffCoverage } from "./diff-coverage.js";

export interface DiffOutlineResult {
  added: CodeSymbol[];
  modified: CodeSymbol[];
  deleted: string[];
  coverage: DiffCoverage;
}

export interface ChangedFileSymbols extends ChangedPath {
  symbols: string[];
  diff?: string | null;
}

interface DiffHunk {
  file: string;
  startLine: number;
  lineCount: number;
}

/** NUL-delimited name-status preserves whitespace, quoted paths and both sides of renames. */
function parseChangedPaths(output: string): ChangedPath[] {
  if (!output) return [];
  if (!output.endsWith("\0")) throw new Error("Incomplete Git name-status output");
  const fields = output.split("\0");
  const paths: ChangedPath[] = [];
  for (let i = 0; i < fields.length - 1;) {
    const change = fields[i++];
    const file = fields[i++];
    if (!change || !file) throw new Error("Incomplete Git name-status record");
    if (change.startsWith("R") || change.startsWith("C")) {
      const target = fields[i++];
      if (!target) throw new Error("Incomplete Git rename/copy record");
      paths.push({ file: target, previous_file: file, change });
    } else {
      paths.push({ file, change });
    }
  }
  return paths;
}

function annotateCoverage(paths: ChangedPath[], files: FileEntry[], symbols: CodeSymbol[]): ChangedPath[] {
  const indexed = new Set(files.map((file) => file.path));
  const withSymbols = new Set(symbols.map((symbol) => symbol.file));
  return paths.map((path) => {
    const reason = path.change === "D" ? "deleted; no target file to analyze"
      : !indexed.has(path.file) ? "not indexed (unsupported or outside index scope)"
      : !withSymbols.has(path.file) ? "no indexed symbols to analyze" : undefined;
    return reason ? { ...path, uncovered_reason: reason } : path;
  });
}

/** Associate each hunk with its own target header, never its position in another diff. */
function parseDiffHunks(diffOutput: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let file: string | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of diffOutput.split("\n")) {
    if (line.startsWith("\\")) continue;
    if (oldLeft > 0 && line.startsWith("-")) { oldLeft--; continue; }
    if (newLeft > 0 && line.startsWith("+")) { newLeft--; continue; }
    if (oldLeft > 0 && newLeft > 0 && line.startsWith(" ")) { oldLeft--; newLeft--; continue; }
    if (line.startsWith("diff --git ")) file = null;
    if (line.startsWith("+++ ")) file = diffHeaderPath(line.slice(4), "b/");
    const match = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match?.[2]) continue;
    oldLeft = Number(match[1] ?? 1);
    newLeft = Number(match[3] ?? 1);
    if (file) hunks.push({ file, startLine: Number(match[2]), lineCount: newLeft });
  }
  return hunks;
}

/**
 * Check if a symbol overlaps with any of the changed line ranges.
 */
function symbolOverlapsHunks(symbol: CodeSymbol, hunks: DiffHunk[]): boolean {
  for (const hunk of hunks) {
    if (hunk.file !== symbol.file) continue;

    const hunkEnd = hunk.startLine + hunk.lineCount - 1;
    // Overlap: symbol range intersects hunk range
    if (symbol.start_line <= hunkEnd && symbol.end_line >= hunk.startLine) {
      return true;
    }
  }
  return false;
}

/**
 * Run git diff and return the raw output.
 */
const DIFF_FLAGS = ["--find-renames", "--no-ext-diff", "--no-textconv", "--submodule=short", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];

async function runGitDiff(
  repoRoot: string, since: string, until: string, inventory: boolean,
): Promise<string> {
  // SEC-002: array form, never a shell string — the injection guard survives the move to the
  // async runGit (which blocks nothing; see git-exec.ts for why that mattered).
  // buildGitDiffArgs validates refs and translates the WORKING/STAGED pseudo-refs
  // (uncommitted diffs) that a bare `${since}..${until}` would feed git as unknown revisions.
  const args = buildGitDiffArgs(since, until, false);
  args.splice(1, 0, ...DIFF_FLAGS,
    ...(inventory ? ["--name-status", "-z"] : []));
  try {
    return await runGit(args, { cwd: repoRoot, timeout: 10_000, maxBuffer: 10 * 1024 * 1024 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Git diff failed: ${message}`);
  }
}

/**
 * Outline of changes between two git refs.
 * Classifies symbols as added (in new files), modified (overlapping changed hunks),
 * or deleted (in removed files).
 */
export async function diffOutline(
  repo: string,
  since: string,
  until?: string,
): Promise<DiffOutlineResult> {
  const index = await getIndexSummary(repo);
  if (!index) {
    throw new Error(`Repository not found: ${repo}`);
  }
  assertGitTreeMatches(repo, index.root);

  const untilRef = until ?? "HEAD";
  const paths = parseChangedPaths(await runGitDiff(index.root, since, untilRef, true));
  const diffOutput = await runGitDiff(index.root, since, untilRef, false);
  const hunks = parseDiffHunks(diffOutput);
  const newFileSet = new Set(paths.filter((path) => path.change === "A").map((path) => path.file));
  const deletedFileSet = new Set(paths.filter((path) => path.change === "D").map((path) => path.file));

  const added: CodeSymbol[] = [];
  const modified: CodeSymbol[] = [];

  // Read only changed paths, in index order. Even paths without hunks need a coverage decision.
  const touchedFiles = paths.filter((path) => path.change !== "D").map((path) => path.file);
  const candidates = await findRepoSymbolsInFiles(repo, touchedFiles, {
    withSource: true,
    skipFreshness: true,
  });
  for (const sym of candidates) {
    // Symbols in new files are "added"
    if (newFileSet.has(sym.file)) {
      added.push(sym);
      continue;
    }

    // Skip symbols in deleted files (they won't be in the index anyway,
    // but guard just in case)
    if (deletedFileSet.has(sym.file)) continue;

    // Check if symbol overlaps with any changed hunk
    if (symbolOverlapsHunks(sym, hunks)) {
      modified.push(sym);
    }
  }

  return {
    added,
    modified,
    deleted: [...deletedFileSet],
    coverage: summarizeDiffCoverage(annotateCoverage(paths, index.files, candidates)),
  };
}

const MAX_DIFF_CHARS = 500;

/**
 * List all symbol names in each changed file.
 * Simplified version of diffOutline that only reports symbol names per file.
 */
export async function changedSymbols(
  repo: string,
  since: string,
  until?: string,
  options?: { include_diff?: boolean },
): Promise<ChangedFileSymbols[]> {
  const index = await getIndexSummary(repo);
  if (!index) {
    throw new Error(`Repository not found: ${repo}`);
  }
  assertGitTreeMatches(repo, index.root);

  const untilRef = until ?? "HEAD";
  const paths = parseChangedPaths(await runGitDiff(index.root, since, untilRef, true));
  const changedFiles = paths.filter((path) => path.change !== "D").map((path) => path.file);
  const changedFileSet = new Set(changedFiles);

  // Group symbols by file. Only the changed files' symbols are read, and only their names are used
  // (ADR-004 stage 2); index order within a file is what the old walk produced.
  const symbolsByFile = new Map<string, string[]>();
  const changedFileSymbols = await findRepoSymbolsInFiles(repo, changedFiles, {
    withSource: false,
    skipFreshness: true,
  });
  for (const sym of changedFileSymbols) {
    if (!changedFileSet.has(sym.file)) continue;

    const existing = symbolsByFile.get(sym.file);
    if (existing) {
      existing.push(sym.name);
    } else {
      symbolsByFile.set(sym.file, [sym.name]);
    }
  }

  const result: ChangedFileSymbols[] = annotateCoverage(paths, index.files, changedFileSymbols).map((path) => ({
    ...path,
    symbols: symbolsByFile.get(path.file) ?? [],
  }));

  if (options?.include_diff) {
    for (const entry of result) {
      try {
        // Only MAX_DIFF_CHARS are kept, so git is stopped once they arrive. Buffering the whole
        // diff behind a 50 KB maxBuffer made any larger diff throw, and the file came back as null.
        const diffArgs = buildGitDiffArgs(since, untilRef, false);
        diffArgs.splice(1, 0, ...DIFF_FLAGS);
        const { text, truncated } = await runGitPrefix(
          ["--literal-pathspecs", ...diffArgs, "--",
            ...(entry.previous_file ? [entry.previous_file] : []), entry.file],
          { cwd: index.root, timeout: 10_000, maxChars: MAX_DIFF_CHARS },
        );
        entry.diff = truncated ? text + "\n... (truncated)" : text;
      } catch {
        entry.diff = null;
      }
    }
  }

  return result;
}
