import { execFile, execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { findReferencesLsp } from "../lsp/lsp-tools.js";
import type { Reference } from "../types.js";
import { matchFilePattern } from "../utils/glob.js";
import { relativeIfWithin } from "../utils/path-within.js";
import {
  isNoisePath,
  MAX_CONTEXT_LENGTH,
  MAX_REFERENCES,
  requireIndexSummary,
  wordBoundaryPattern,
} from "./symbol-tool-internals.js";

/**
 * What a reference scan actually looked at.
 *
 * `find_references` returning `[]` is the input to "nobody uses this, safe to rename or delete".
 * That inference is only valid if the scan saw everywhere a reference could be. It routinely does
 * not: generated and vendored paths are skipped by default, files can be unreadable, and per
 * symbol the collection stops at MAX_REFERENCES. None of that was visible in the result.
 *
 * Filled through a caller-supplied sink so the `Record<string, Reference[]>` return shape — which
 * several call sites slice and re-key — stays untouched.
 */
export interface ReferenceScanCoverage {
  /** `unknown` is the honest default when the scan did not report — never assume `complete`. */
  status: "complete" | "partial" | "unknown";
  files_indexed: number;
  files_scanned: number;
  /** Indexed files matching the requested filter, before default noise exclusions. */
  files_in_scope?: number;
  /** Generated/vendored paths skipped because no file_pattern was given. */
  files_skipped_noise?: number;
  files_unreadable?: number;
  /** Symbols whose reference list hit MAX_REFERENCES — their counts are floors, not totals. */
  capped_symbols?: string[];
  detail?: string;
}

export interface ReferenceScanSink {
  coverage?: ReferenceScanCoverage;
  comments_hidden?: Record<string, number>;
}

/**
 * Batch find references for multiple symbols in one pass.
 * Reads each file once instead of N times — critical for large repos.
 */
export async function findReferencesBatch(
  repo: string,
  symbolNames: string[],
  filePattern?: string,
  sink?: ReferenceScanSink,
  // Keep the raw scanner default for existing internal callers; the tool passes its false default.
  includeComments = true,
): Promise<Record<string, Reference[]>> {
  const index = await requireIndexSummary(repo);
  const uniqueNames = [...new Set(symbolNames)];
  const patterns = uniqueNames.map((name) => ({
    name,
    regex: wordBoundaryPattern(name),
  }));

  const result: Record<string, Reference[]> = Object.fromEntries(uniqueNames.map((name) => [name, []]));

  const hiddenComments: Record<string, number> = Object.create(null);
  let filesInScope = 0;
  let filesScanned = 0;
  let filesSkippedNoise = 0;
  let filesUnreadable = 0;
  let timedOut = false;
  const searchStart = Date.now();

  for (const fileEntry of index.files) {
    if (Date.now() - searchStart > SEARCH_TIMEOUT_MS) {
      timedOut = true;
      break;
    }
    if (filePattern && !matchFilePattern(fileEntry.path, filePattern)) continue;
    filesInScope++;
    if (!filePattern && isNoisePath(fileEntry.path)) {
      // Sensible default — but it means "no references" really means "none outside generated
      // and vendored code", and the caller could not tell that scoping had happened.
      filesSkippedNoise++;
      continue;
    }

    let content: string;
    try {
      content = await readFile(join(index.root, fileEntry.path), "utf-8");
      filesScanned++;
    } catch {
      // A reference living only in a file we could not read is invisible here, and the symbol
      // then looks unused.
      filesUnreadable++;
      continue;
    }

    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line === undefined) continue;

      const commentOnly = !includeComments && isCommentOnlyReference(line);
      for (const { name, regex } of patterns) {
        const refs = result[name]!;
        if (!commentOnly && refs.length >= MAX_REFERENCES) continue;
        const match = regex.exec(line);
        if (match) {
          if (commentOnly) {
            hiddenComments[name] = (hiddenComments[name] ?? 0) + 1;
            continue;
          }
          const rawContext = line.trimEnd();
          refs.push({
            file: fileEntry.path,
            line: i + 1,
            col: match.index + 1,
            context: rawContext.length > MAX_CONTEXT_LENGTH
              ? rawContext.slice(0, MAX_CONTEXT_LENGTH) + "..."
              : rawContext,
          });
        }
      }
    }
  }

  if (sink) {
    sink.comments_hidden = hiddenComments;
    const capped = uniqueNames.filter((n) => (result[n]?.length ?? 0) >= MAX_REFERENCES);
    const complete = !timedOut && filesSkippedNoise === 0 && filesUnreadable === 0 && capped.length === 0;
    const reasons: string[] = [];
    if (filesSkippedNoise > 0) {
      reasons.push(`${filesSkippedNoise} generated/vendored files skipped (pass file_pattern to include them)`);
    }
    if (filesUnreadable > 0) reasons.push(`${filesUnreadable} files could not be read`);
    if (timedOut) reasons.push(`scan exceeded ${SEARCH_TIMEOUT_MS}ms`);
    if (capped.length > 0) reasons.push(`${capped.length} symbol(s) hit the ${MAX_REFERENCES}-reference collection cap; collected counts are lower bounds`);
    sink.coverage = {
      status: complete ? "complete" : "partial",
      files_indexed: index.files.length,
      files_scanned: filesScanned,
      ...(!timedOut ? { files_in_scope: filesInScope } : {}),
      ...(filesSkippedNoise > 0 ? { files_skipped_noise: filesSkippedNoise } : {}),
      ...(filesUnreadable > 0 ? { files_unreadable: filesUnreadable } : {}),
      ...(capped.length > 0 ? { capped_symbols: capped } : {}),
      ...(complete
        ? {}
        : {
            detail:
              `${reasons.join("; ")} — an empty or short result is about what was scanned, ` +
              `not proof the symbol is unused`,
          }),
    };
  }

  return result;
}

const SEARCH_TIMEOUT_MS = 30_000;

/** Directories to exclude from ripgrep reference search */
const RG_EXCLUDE_DIRS = [
  "node_modules", ".git", ".next", "dist", ".codesift", "coverage",
  ".playwright-mcp", "__pycache__", "__snapshots__",
];

/** Detect whether `rg` (ripgrep) is available. Cached at module level. */
let rgAvailable: boolean | null = null;
function hasRipgrep(): boolean {
  if (rgAvailable !== null) return rgAvailable;
  try {
    execFileSync("rg", ["--version"], { stdio: "pipe", timeout: 2000 });
    rgAvailable = true;
  } catch {
    rgAvailable = false;
  }
  return rgAvailable;
}

const execFileAsync = promisify(execFile);

/**
 * Find references using ripgrep with word-boundary matching.
 * Returns compact `file:line: context` string when results ≤ threshold.
 */
async function findReferencesWithRipgrep(
  root: string,
  symbolName: string,
  maxResults: number,
  filePattern?: string,
): Promise<Reference[] | null> {
  const args: string[] = [
    "-n", "--no-heading", "-F",
    "--max-columns", String(MAX_CONTEXT_LENGTH),
    "--max-columns-preview",
    "--max-count", String(Math.min(maxResults * 2, 5000)),
  ];

  if (filePattern) {
    args.push("--glob", filePattern);
  } else {
    for (const dir of RG_EXCLUDE_DIRS) args.push("--glob", `!${dir}`);
    for (const ext of [".snap", ".lock", ".map", ".svg", ".png", ".jpg", ".ico", ".woff", ".woff2", ".md", ".json", ".yaml", ".yml", ".toml", ".css", ".scss", ".html"]) {
      args.push("--glob", `!*${ext}`);
    }
    // Default to code files only (matches what agent would grep for)
    args.push("--type-add", "code:*.{ts,tsx,js,jsx,py,go,rs,java,kt,kts,rb,php,vue,svelte}");
    args.push("--type", "code");
  }

  args.push("--", symbolName, root);

  let stdout: string;
  try {
    const result = await execFileAsync("rg", args, {
      encoding: "utf-8",
      maxBuffer: 20 * 1024 * 1024,
      timeout: SEARCH_TIMEOUT_MS,
    });
    stdout = result.stdout;
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code?: number }).code === 1) return [];
    return null;
  }

  const lines = stdout.split("\n").filter(Boolean);
  const refs: Reference[] = [];
  const identifierPattern = wordBoundaryPattern(symbolName);

  for (const rawLine of lines) {
    if (refs.length >= maxResults) break;

    const match = rawLine.match(/^(.+?):(\d+):(.*)/);
    if (!match || !match[1] || !match[2] || match[3] === undefined) continue;

    const absPath = match[1];
    const relPath = relativeIfWithin(root, absPath);
    if (!filePattern && isNoisePath(relPath)) continue;
    // `rg -w` is incorrect for valid identifiers such as `$store` and `#handler`. The literal
    // search keeps metacharacters safe; this Unicode-aware filter supplies language boundaries.
    if (!identifierPattern.test(match[3])) continue;

    refs.push({
      file: relPath,
      line: parseInt(match[2], 10),
      context: match[3].length > MAX_CONTEXT_LENGTH ? match[3].slice(0, MAX_CONTEXT_LENGTH) + "..." : match[3],
    });
  }

  return refs;
}

/**
 * Find references to a symbol name across indexed files.
 * Matches whole words only using word-boundary regex.
 */

/**
 * Is this reference only a mention inside a comment?
 *
 * find_references matches text, so a symbol named in a comment or a docblock comes back beside its
 * real callers. Measured over 8 symbols in this repo: 45 of 314 references (14%) were comment
 * mentions, and for one heavily-documented symbol 21 of 50 (42%).
 *
 * Tokens are the smaller half of the problem. The result is capped at max_refs (50 by default), so
 * comment mentions CONSUME THE CAP — an agent asking who calls a symbol can be shown 21 prose
 * mentions and 29 callers, with the rest silently past the limit. Filtering first means the cap
 * spends itself on code.
 *
 * Line-anchored on purpose. `foo(); // see wrapTool` starts with code and stays; only a line whose
 * first non-space characters open a comment is dropped. A `/* … *\/` body without leading stars is
 * therefore kept — a false negative, which is the safe direction for a filter that removes.
 */
export function isCommentOnlyReference(context: string): boolean {
  return /^\s*(\/\/|\/\*|\*|#)/.test(context);
}

export async function findReferences(
  repo: string,
  symbolName: string,
  filePattern?: string,
): Promise<Reference[]> {
  // Try LSP first (type-safe, no false positives)
  if (!filePattern) {
    const lspRefs = await findReferencesLsp(repo, symbolName);
    if (lspRefs !== null) return lspRefs;
  }

  // Use ripgrep when available (10x+ faster than Node.js file walk)
  if (!filePattern && hasRipgrep()) {
    const index = await requireIndexSummary(repo);
    const result = await findReferencesWithRipgrep(index.root, symbolName, MAX_REFERENCES, filePattern);
    if (result !== null) return result;
    // Any rg failure other than its explicit no-match exit falls through to the index-backed scan.
  }

  // Node.js fallback
  const index = await requireIndexSummary(repo);
  const pattern = wordBoundaryPattern(symbolName);
  const searchStart = Date.now();

  const refs: Reference[] = [];

  for (const fileEntry of index.files) {
    if (refs.length >= MAX_REFERENCES) break;
    if (Date.now() - searchStart > SEARCH_TIMEOUT_MS) break;

    if (filePattern && !matchFilePattern(fileEntry.path, filePattern)) continue;
    if (!filePattern && isNoisePath(fileEntry.path)) continue;

    let content: string;
    try {
      content = await readFile(join(index.root, fileEntry.path), "utf-8");
    } catch {
      continue;
    }

    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (refs.length >= MAX_REFERENCES) break;

      const line = lines[i];
      if (line === undefined) continue;
      const match = pattern.exec(line);
      if (match) {
        const rawContext = line.trimEnd();
        refs.push({
          file: fileEntry.path,
          line: i + 1,
          context: rawContext.length > MAX_CONTEXT_LENGTH
            ? rawContext.slice(0, MAX_CONTEXT_LENGTH) + "..."
            : rawContext,
        });
      }
    }
  }

  return refs;
}
