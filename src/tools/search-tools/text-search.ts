import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { findRepoSymbolsInFiles, getBM25Index, getIndexSummary } from "../index-tools.js";
import { walkDirectory } from "../../utils/walk.js";
import { matchFilePattern } from "../../utils/glob.js";
import { raceWallClock } from "../../utils/wall-clock.js";
import type { FileEntry, TextMatch, TextMatchGroup } from "../../types.js";
import {
  AUTO_GROUP_THRESHOLD,
  BINARY_EXTENSIONS,
  DEFAULT_MAX_REGEX_RESULTS,
  DEFAULT_MAX_TEXT_MATCHES,
  IDENTIFIER_QUERY_RX,
  JSON_OVERHEAD_PER_MATCH,
  MAX_FIRST_MATCH_CHARS,
  MAX_CONTEXT_LINES,
  MAX_LINE_CHARS,
  MAX_RESPONSE_CHARS,
  MAX_TEXT_RESULTS,
  MAX_WALK_FILES,
  REDOS_PATTERNS,
  SEARCH_TEXT_WALL_CLOCK_MS,
  SEARCH_TIMEOUT_MS,
  SERVER_AUTO_GROUP_THRESHOLD,
} from "./constants.js";
import { hasRipgrep, searchWithRipgrep } from "./ripgrep.js";
import { isIndexStorageError } from "../../storage/sqlite-index-store.js";
import type { SearchTextOptions } from "./types.js";

type SearchTextResult = TextMatch[] | TextMatchGroup[] | string;

/**
 * What the scan reads of the index: the root and the file list (ADR-004 stage 2). Both
 * `IndexSummary` and `CodeIndex` satisfy it, and the scan is given the summary — a text search
 * reads files off disk and never needed the symbol array it used to materialise to find them.
 */
interface SearchScope {
  root: string;
  files: FileEntry[];
}

function compileSearchRegex(query: string): RegExp {
  if (REDOS_PATTERNS.some((pattern) => pattern.test(query))) {
    throw new Error("Regex pattern rejected: potential catastrophic backtracking (ReDoS)");
  }
  try {
    return new RegExp(query);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid regex pattern: ${message}`);
  }
}

interface FileSearchOptions {
  content: string;
  filePath: string;
  query: string;
  contextLines: number;
  maxMatches: number;
  deadline: number;
  signal: AbortSignal;
}

function searchFileForMatches(options: FileSearchOptions): TextMatch[] {
  const lines = options.content.split("\n");
  const matches: TextMatch[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (matches.length >= options.maxMatches) break;
    if (options.signal.aborted || Date.now() >= options.deadline) break;
    const line = lines[index];
    if (line === undefined) continue;
    if (!line.includes(options.query)) continue;
    const contextBefore = lines.slice(Math.max(0, index - options.contextLines), index);
    const contextAfter = lines.slice(index + 1, index + options.contextLines + 1);
    const content = line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}...` : line;
    const match: TextMatch = { file: options.filePath, line: index + 1, content };
    if (contextBefore.length > 0) match.context_before = contextBefore;
    if (contextAfter.length > 0) match.context_after = contextAfter;
    matches.push(match);
  }
  return matches;
}

function groupMatchesByFile(matches: TextMatch[]): TextMatchGroup[] {
  const groups = new Map<string, TextMatchGroup>();
  for (const match of matches) {
    const existingGroup = groups.get(match.file);
    if (existingGroup) {
      existingGroup.count++;
      existingGroup.lines.push(match.line);
      continue;
    }
    groups.set(match.file, {
      file: match.file,
      count: 1,
      lines: [match.line],
      first_match: match.content.length > MAX_FIRST_MATCH_CHARS
        ? `${match.content.slice(0, MAX_FIRST_MATCH_CHARS)}...`
        : match.content,
    });
  }
  return [...groups.values()];
}

async function resolveFallbackFiles(
  index: SearchScope,
  filePattern: string | undefined,
): Promise<string[]> {
  if (filePattern) return index.files.map((file) => file.path);
  return walkDirectory(index.root, {
    fileFilter: (extension) => !BINARY_EXTENSIONS.has(extension),
    maxFiles: MAX_WALK_FILES,
    relative: true,
  });
}

interface MatchCollectionOptions {
  index: SearchScope;
  query: string;
  useRegex: boolean;
  filePattern: string | undefined;
  maxResults: number;
  contextLines: number;
  deadline: number;
  signal: AbortSignal;
}

// Keep the script independent of the TS loader so isolation also works in source/dev
// runs and on Node 20. Only fixed code is evaluated; search inputs are worker data.
const REGEX_SCAN_SCRIPT = `
  const { parentPort, workerData } = require("node:worker_threads");
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const { root, files, query, contextLines, maxResults, maxLineChars, deadline } = workerData;
  const regex = new RegExp(query);
  const matches = [];
  for (const file of files) {
    if (matches.length >= maxResults || Date.now() >= deadline) break;
    let content;
    try { content = readFileSync(join(root, file), "utf8"); } catch { continue; }
    const lines = content.split("\\n");
    for (let i = 0; i < lines.length; i++) {
      if (matches.length >= maxResults || Date.now() >= deadline) break;
      const line = lines[i];
      if (!regex.test(line)) continue;
      const match = {
        file, line: i + 1,
        content: line.length > maxLineChars ? line.slice(0, maxLineChars) + "..." : line,
      };
      const before = lines.slice(Math.max(0, i - contextLines), i);
      const after = lines.slice(i + 1, i + contextLines + 1);
      if (before.length) match.context_before = before;
      if (after.length) match.context_after = after;
      matches.push(match);
    }
  }
  parentPort.postMessage(matches);
`;

class RegexSearchDeadlineError extends Error {}

async function searchRegexInWorker(
  options: MatchCollectionOptions,
  files: string[],
): Promise<TextMatch[]> {
  if (options.signal.aborted || Date.now() >= options.deadline) throw new RegexSearchDeadlineError();
  if (files.length === 0 || options.maxResults === 0) return [];
  const worker = new Worker(REGEX_SCAN_SCRIPT, {
    eval: true,
    workerData: {
      root: options.index.root,
      files,
      query: options.query,
      contextLines: options.contextLines,
      maxResults: options.maxResults,
      maxLineChars: MAX_LINE_CHARS,
      deadline: options.deadline,
    },
  });
  // A timer in the worker cannot interrupt synchronous regex evaluation.
  // Abort/terminate from the parent even when the worker never replies.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<TextMatch[]>((resolve, reject) => {
      abort = () => reject(new RegexSearchDeadlineError());
      worker.once("message", (matches: TextMatch[]) => {
        if (Date.now() >= options.deadline) abort?.();
        else resolve(matches);
      });
      worker.once("error", reject);
      worker.once("exit", (code) => reject(new Error(`Regex search worker exited before replying (${code})`)));
      options.signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(abort, Math.max(0, options.deadline - Date.now()));
      if (options.signal.aborted) abort();
    });
  } finally {
    clearTimeout(timer);
    if (abort) options.signal.removeEventListener("abort", abort);
    // The result deadline must not also wait for worker teardown.
    void worker.terminate().catch(() => {
      console.error("[codesift] Regex search worker termination failed");
    });
  }
}

async function searchWithNodeFallback(options: MatchCollectionOptions): Promise<TextMatch[]> {
  const files = await resolveFallbackFiles(options.index, options.filePattern);
  if (options.useRegex) {
    const pattern = options.filePattern;
    const scopedFiles = pattern
      ? files.filter((file) => matchFilePattern(file, pattern))
      : files;
    return searchRegexInWorker(options, scopedFiles);
  }
  const matches: TextMatch[] = [];
  for (const filePath of files) {
    if (matches.length >= options.maxResults) break;
    if (options.signal.aborted || Date.now() >= options.deadline) break;
    if (options.filePattern && !matchFilePattern(filePath, options.filePattern)) continue;
    let content: string;
    try {
      content = await readFile(join(options.index.root, filePath), {
        encoding: "utf-8",
        signal: options.signal,
      });
    } catch {
      continue;
    }
    matches.push(...searchFileForMatches({
      content,
      filePath,
      query: options.query,
      contextLines: options.contextLines,
      maxMatches: options.maxResults - matches.length,
      deadline: options.deadline,
      signal: options.signal,
    }));
  }
  return matches;
}

async function collectMatches(options: MatchCollectionOptions): Promise<TextMatch[]> {
  if (!await hasRipgrep()) return searchWithNodeFallback(options);
  try {
    return await searchWithRipgrep(options.index.root, options.query, {
      regex: options.useRegex,
      filePattern: options.filePattern,
      maxResults: options.maxResults,
      contextLines: options.contextLines,
      signal: options.signal,
    });
  } catch {
    if (options.signal.aborted) return [];
    return searchWithNodeFallback(options);
  }
}

function callerOmittedGrouping(options: SearchTextOptions | undefined): boolean {
  return options?.group_by_file === undefined
    && options?.auto_group === undefined
    && options?.ranked === undefined
    && options?.compact === undefined;
}

async function rankMatches(
  repo: string,
  matches: TextMatch[],
): Promise<TextMatch[]> {
  if (matches.length === 0) return matches;
  try {
    const { classifyHitsWithSymbols } = await import("../search-ranker.js");
    const bm25Index = await getBM25Index(repo);
    if (!bm25Index) return matches;
    // Ranking classifies each hit by its containing symbol — the ONLY part of search_text that reads
    // symbols, and it needs only those of the files the hits are in, without source. It used to load
    // the whole index for that (ADR-004 stage 2): on a 450k-symbol repo, every ranked search
    // materialised every symbol to look up a few files. Freshness already ran for this call.
    const files = [...new Set(matches.map((m) => m.file))];
    const symbols = await findRepoSymbolsInFiles(repo, files, { withSource: false, skipFreshness: true });
    return await classifyHitsWithSymbols(matches, { symbols }, { centrality: bm25Index.centrality });
  } catch (err) {
    // Ranking is an enhancement, so a ranking failure degrades to unranked hits — but a storage
    // fault is not a ranking failure: the `try` now also covers the index load, and swallowing an
    // IndexStorageError would turn "the database is broken" into a normal-looking answer.
    if (isIndexStorageError(err)) throw err;
    return matches;
  }
}

function compactMatches(matches: TextMatch[]): string {
  const groups = new Map<string, string[]>();
  for (const match of matches) {
    const lines = groups.get(match.file) ?? [];
    if (!groups.has(match.file)) groups.set(match.file, lines);
    lines.push(`  ${match.line}: ${match.content}`);
  }
  if (groups.size === matches.length) {
    return matches.map((match) => `${match.file}:${match.line}: ${match.content}`).join("\n");
  }
  return [...groups].map(([file, lines]) => `${file}\n${lines.join("\n")}`).join("\n");
}

function countResponseCharacters(matches: TextMatch[]): number {
  return matches.reduce((total, match) => {
    const before = match.context_before?.reduce((sum, line) => sum + line.length, 0) ?? 0;
    const after = match.context_after?.reduce((sum, line) => sum + line.length, 0) ?? 0;
    return total + match.file.length + match.content.length + before + after + JSON_OVERHEAD_PER_MATCH;
  }, 0);
}

function shouldUseCompactFormat(
  matches: TextMatch[],
  options: SearchTextOptions | undefined,
  contextLines: number,
): boolean {
  if (options?.compact !== undefined) return options.compact;
  return options?.auto_group === true
    && contextLines === 0
    && matches.length > 0
    && matches.length <= AUTO_GROUP_THRESHOLD;
}

function shouldGroupMatches(
  matches: TextMatch[],
  options: SearchTextOptions | undefined,
  omittedGrouping: boolean,
): boolean {
  return options?.group_by_file === true
    || (options?.auto_group && matches.length > AUTO_GROUP_THRESHOLD)
    || (omittedGrouping && matches.length > SERVER_AUTO_GROUP_THRESHOLD)
    || countResponseCharacters(matches) > MAX_RESPONSE_CHARS;
}

function formatMatches(
  matches: TextMatch[],
  options: SearchTextOptions | undefined,
  contextLines: number,
  omittedGrouping: boolean,
): SearchTextResult {
  if (shouldUseCompactFormat(matches, options, contextLines) && !options?.group_by_file) {
    return compactMatches(matches);
  }
  return shouldGroupMatches(matches, options, omittedGrouping)
    ? groupMatchesByFile(matches)
    : matches;
}

interface ResolvedTextSearchOptions {
  useRegex: boolean;
  filePattern: string | undefined;
  maxResults: number;
  contextLines: number;
}

function resolveMaximumResults(
  options: SearchTextOptions | undefined,
  useRegex: boolean,
  filePattern: string | undefined,
): number {
  const defaultMaximum = useRegex && !filePattern
    ? DEFAULT_MAX_REGEX_RESULTS
    : DEFAULT_MAX_TEXT_MATCHES;
  const requestedMaximum = options?.max_results ?? defaultMaximum;
  if (!Number.isFinite(requestedMaximum)) return MAX_TEXT_RESULTS;
  return Math.min(Math.max(Math.trunc(requestedMaximum), 0), MAX_TEXT_RESULTS);
}

function resolveContextLines(options: SearchTextOptions | undefined): number {
  const requestedLines = options?.context_lines ?? 0;
  if (!Number.isFinite(requestedLines)) return MAX_CONTEXT_LINES;
  return Math.min(Math.max(Math.trunc(requestedLines), 0), MAX_CONTEXT_LINES);
}

function resolveTextSearchOptions(options: SearchTextOptions | undefined): ResolvedTextSearchOptions {
  const useRegex = options?.regex ?? false;
  const filePattern = options?.file_pattern;
  const maxResults = resolveMaximumResults(options, useRegex, filePattern);
  return { useRegex, filePattern, maxResults, contextLines: resolveContextLines(options) };
}

function shouldRankMatches(
  query: string,
  options: SearchTextOptions | undefined,
  useRegex: boolean,
  omittedGrouping: boolean,
): boolean {
  if (options?.ranked === true) return true;
  return omittedGrouping && !useRegex && IDENTIFIER_QUERY_RX.test(query);
}

async function searchTextInner(
  repo: string,
  query: string,
  options?: SearchTextOptions,
  signal: AbortSignal = new AbortController().signal,
): Promise<SearchTextResult> {
  const index = await getIndexSummary(repo);
  if (!index) throw new Error(`Repository "${repo}" not found. Run index_folder first.`);
  const { useRegex, filePattern, maxResults, contextLines } = resolveTextSearchOptions(options);
  if (useRegex) compileSearchRegex(query);
  const matches = await collectMatches({
    index,
    query,
    useRegex,
    filePattern,
    maxResults,
    contextLines,
    deadline: Date.now() + Math.min(SEARCH_TIMEOUT_MS, SEARCH_TEXT_WALL_CLOCK_MS),
    signal,
  });
  const omittedGrouping = callerOmittedGrouping(options);
  if (shouldRankMatches(query, options, useRegex, omittedGrouping) && matches.length > 0) {
    const rankedMatches = await rankMatches(repo, matches);
    if (options?.group_by_file === true || options?.compact === true) {
      return formatMatches(rankedMatches, options, contextLines, false);
    }
    return rankedMatches;
  }
  return formatMatches(matches, options, contextLines, omittedGrouping);
}

export async function searchText(
  repo: string,
  query: string,
  options?: SearchTextOptions & { group_by_file: true },
): Promise<TextMatchGroup[]>;
export async function searchText(
  repo: string,
  query: string,
  options?: SearchTextOptions & { compact: true },
): Promise<string>;
export async function searchText(
  repo: string,
  query: string,
  options?: SearchTextOptions,
): Promise<TextMatch[]>;
export async function searchText(
  repo: string,
  query: string,
  options?: SearchTextOptions,
): Promise<SearchTextResult> {
  const controller = new AbortController();
  const timeoutResult = (timeoutMs: number): SearchTextResult => {
    controller.abort();
    const timeoutMessage = `search exceeded ${timeoutMs}ms — narrow scope with file_pattern (e.g. "src/**/*.ts") or use search_symbols for identifier lookup. Ranked mode runs after the regex scan and does not speed it up.`;
    if (options?.group_by_file) {
      return [{ file: "<truncated>", count: 1, lines: [0], first_match: timeoutMessage }];
    }
    if (options?.compact) return `<truncated>:0: ${timeoutMessage}`;
    return [{
      file: "<truncated>",
      line: 0,
      content: timeoutMessage,
      truncated: true,
      hint: "narrow scope with file_pattern, or use search_symbols for identifier lookup",
    }];
  };
  return raceWallClock(
    searchTextInner(repo, query, options, controller.signal).catch((error: unknown) => {
      if (error instanceof RegexSearchDeadlineError) {
        return timeoutResult(Math.min(SEARCH_TIMEOUT_MS, SEARCH_TEXT_WALL_CLOCK_MS));
      }
      throw error;
    }),
    SEARCH_TEXT_WALL_CLOCK_MS,
    () => timeoutResult(SEARCH_TEXT_WALL_CLOCK_MS),
  );
}
