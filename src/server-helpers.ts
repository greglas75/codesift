import { trackToolCall, addSavings, extractResultChunks } from "./storage/usage-tracker.js";
import { recordToolCall as recordSessionCall, recordCacheHit, resetSession, scheduleSidecarFlush } from "./storage/session-state.js";
import { writeFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { markToolActivity } from "./tools/index-tools/state.js";
import { stableStringify } from "./register-tool-groups/handler-wrappers.js";
import { resolveToolRepoArgs } from "./server-helpers/repo-resolution.js";
import { buildResponseHint, resetHintState, trackSequentialCalls } from "./server-helpers/response-hints.js";
import { SHOWN_SOURCE_POINTER_MARK, usesShownSourceLedger } from "./server-helpers/shown-source.js";
import { runWithFormattedDataSlot, type FormattedDataSlot } from "./server-helpers/formatted-data.js";
import { currentAnalysisSignal, currentRequestContext } from "./server-helpers/request-context.js";
import { CHARS_PER_TOKEN, resolveMaxResponseTokens, responseBodyCharBudget } from "./server-helpers/response-budget.js";
export { loadRegistrySync, isAncestorOrEqual, resolveRepoFromCwd, canonicalizeRepoName, _resetRegistryCacheForTests } from "./server-helpers/repo-resolution.js";
export { buildResponseHint, trackSequentialCalls } from "./server-helpers/response-hints.js";
const PERSIST_THRESHOLD_CHARS = 200_000; // ~50k tokens — persist full output to disk
const COMPACT_THRESHOLD = 52_500;   // ~15K tokens at 3.5 chars/tok
const COUNTS_THRESHOLD = 87_500;    // ~25K tokens

/** Estimated token multiplier vs manual grep/Read approach (from benchmark data) */
const SAVINGS_MULTIPLIER: Record<string, number> = {
  search_text: 1.5,
  search_symbols: 1.0,
  get_file_outline: 3.0,
  get_file_tree: 1.25,
  find_references: 1.5,
  codebase_retrieval: 3.0,
  assemble_context: 5.0,
  trace_call_chain: 4.0,
  impact_analysis: 3.0,
  detect_communities: 2.0,
  trace_route: 2.0,
  get_context_bundle: 3.0,
  scan_secrets: 1.2,
  frequency_analysis: 2.0,
};

const OPUS_COST_PER_TOKEN = 30 / 1_000_000; // $30/1M input tokens

// TTLs: response cache is invalidated automatically on index_file/index_folder
// (see INDEX_MUTATING_TOOLS), so it's safe to use longer windows than agents
// would otherwise tolerate. Telemetry showed 853 consecutive identical calls
// within 60s in same session — the previous 30s default missed half of them.
const CACHE_TTL_MS = 60_000; // 60s default for search results
const CACHE_TTL_STATIC_MS = 300_000; // 5min for static data (file tree, outline)
const CACHE_TTL_SYMBOL_MS = 120_000; // 2min for symbol reads (stable unless re-indexed)
const CACHE_MAX_SIZE = 200;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ToolResponse {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

const incompleteResponses = new WeakSet<ToolResponse>();

export function isIncompleteToolResponse(response: ToolResponse): boolean {
  return incompleteResponses.has(response);
}

// ---------------------------------------------------------------------------
// Progressive response shortening — registry + cascade
// ---------------------------------------------------------------------------

interface ShorteningEntry {
  compact?: (data: unknown) => string;
  counts?: (data: unknown) => string;
}

const SHORTENING_REGISTRY = new Map<string, ShorteningEntry>();

export function registerShortener(toolName: string, entry: ShorteningEntry): void {
  SHORTENING_REGISTRY.set(toolName, entry);
}

export function resetShorteningRegistry(): void {
  SHORTENING_REGISTRY.clear();
}

// ---------------------------------------------------------------------------
// In-memory call tracking + response cache + in-flight dedup
// ---------------------------------------------------------------------------

/** Cache completed responses */
const responseCache = new Map<string, { text: string; ts: number }>();

/** In-flight requests — coalesce parallel identical calls */
const inflight = new Map<string, Promise<ToolResponse>>();

function isRelativePath(path: unknown): boolean {
  return typeof path === "string" && !isAbsolute(path);
}

function usesCallerDirectory(toolName: string, args: Record<string, unknown>): boolean {
  // Repo resolution has already run. A repo alone cannot identify a relative file,
  // a project's conversation history, or a memory file in a monorepo subdirectory.
  if (isRelativePath(args.output_path) || isRelativePath(args.output_dir)) return true;
  switch (toolName) {
    case "index_file": return isRelativePath(args.path);
    case "search_conversations": return !args.project || isRelativePath(args.project);
    case "index_conversations":
    case "read_memory":
    case "consolidate_memories": return !args.project_path || isRelativePath(args.project_path);
    // A conversation index is recognised by its root, which the arguments do not show.
    case "analyze_project":
    case "journal_append": return true;
    case "codebase_retrieval":
      return Array.isArray(args.queries) && args.queries.some(
        (q) => q?.type === "conversation" && (!q.project || isRelativePath(q.project)),
      );
    default: return false;
  }
}

function getCacheKey(toolName: string, args: Record<string, unknown>): string {
  // Not currentCwd(): it throws for a directory that is gone, and here the path only tells callers apart.
  const cwd = usesCallerDirectory(toolName, args) ? currentRequestContext()?.cwd ?? process.cwd() : "";
  // A top-level JSON replacer list would drop nested selectors such as queries[].project.
  return `${toolName}\0${cwd}\0${stableStringify(args)}`;
}

const STATIC_TOOLS = new Set(["list_repos", "get_repo_outline", "get_file_tree", "get_file_outline", "get_knowledge_map", "detect_communities"]);

/** Tools whose data changes only when symbols change — use medium TTL */
const SYMBOL_TOOLS = new Set(["get_symbol", "get_symbols", "get_context_bundle", "find_references", "find_dead_code", "find_circular_deps", "find_unused_imports", "analyze_complexity"]);

/** Tools whose cache NEVER expires within a session (repo list doesn't change mid-session) */
const SESSION_PERMANENT_TOOLS = new Set(["list_repos"]);

/**
 * Tools whose repeat is governed by their own delivery tracking, not by this cache.
 *
 * A cache hit returns the FULL text, so it saves compute and latency and exactly zero tokens — the
 * agent's context receives the whole payload a second time. For describe_tools that is the entire
 * cost: measured over August, 2,254 of 8,908 requested schema names (25%) were re-requested inside
 * one session, ~420K tokens re-delivering text the agent already had.
 *
 * It also cannot see the common case. This cache keys on the exact argument set, while the repeats
 * are partial — a call for nine tool names of which five were already delivered is a cache MISS and
 * a full re-send. describeTools tracks delivery per NAME, so it catches those; letting the cache
 * answer first would hide them from it.
 */
const DELIVERY_TRACKED_TOOLS = new Set(["describe_tools"]);

function getCached(key: string): string | null {
  const entry = responseCache.get(key);
  if (!entry) return null;
  const toolName = key.split("\0")[0] ?? "";
  if (DELIVERY_TRACKED_TOOLS.has(toolName)) return null;

  // Session-permanent tools never expire (repo list doesn't change mid-session)
  if (SESSION_PERMANENT_TOOLS.has(toolName)) return entry.text;

  const ttl = STATIC_TOOLS.has(toolName) ? CACHE_TTL_STATIC_MS
    : SYMBOL_TOOLS.has(toolName) ? CACHE_TTL_SYMBOL_MS
    : CACHE_TTL_MS;
  if (Date.now() - entry.ts > ttl) {
    responseCache.delete(key);
    return null;
  }
  return entry.text;
}

function setCache(key: string, text: string): void {
  // A "shown earlier" pointer is true only at the moment it is issued (see shown-source.ts).
  if (text.includes(SHOWN_SOURCE_POINTER_MARK)) return;
  if (responseCache.size >= CACHE_MAX_SIZE) {
    const oldest = responseCache.keys().next().value;
    if (oldest !== undefined) responseCache.delete(oldest);
  }
  responseCache.set(key, { text, ts: Date.now() });
}

/**
 * Tool calls that mutate the index — must invalidate the response cache so
 * the next search/symbol read sees fresh data (otherwise the 30s-5min TTL
 * serves stale results for up to several minutes after an edit).
 *
 * Exported because the registration runtime derives its timeout-exempt allowlist
 * from it (indexing is legitimately long-running — index_repo clones + indexes a
 * remote repo — so it must never be cut off by the client-facing timeout).
 */
export const INDEX_MUTATING_TOOLS: ReadonlySet<string> = new Set<string>([
  "index_file",
  "index_folder",
  "index_repo",
  "invalidate_cache",
]);

/** Drop every cached response. Called after an indexing tool runs. */
export function invalidateResponseCache(): void {
  responseCache.clear();
}

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

export function errorResult(message: string): ToolResponse {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify({ error: message }) },
    ],
    isError: true,
  };
}

function estimateSavings(toolName: string, resultTokens: number): { tokens: number; cost: number } | null {
  const mult = SAVINGS_MULTIPLIER[toolName];
  if (!mult || mult <= 1.0) return null;
  const saved = Math.round(resultTokens * (mult - 1));
  if (saved < 50) return null; // Don't show trivial savings
  return { tokens: saved, cost: saved * OPUS_COST_PER_TOKEN };
}

/**
 * The longest prefix of `text` within `maxChars` that ends on a record boundary — a blank line
 * (between blocks: a symbol, a file group) if one exists in the last quarter of the budget,
 * otherwise a line end. A cut mid-line hands the agent half a path or half a signature, which reads
 * as data rather than as a truncation.
 */
export function cutAtRecordBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const window = text.slice(0, maxChars);
  const floor = Math.floor(maxChars * 0.75);
  const block = window.lastIndexOf("\n\n");
  if (block >= floor) return window.slice(0, block);
  const line = window.lastIndexOf("\n");
  if (line > 0) return window.slice(0, line);
  return window;
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  // A trailing newline ends the last line; it does not start another one.
  let n = text.endsWith("\n") ? 0 : 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

/** Persist oversized output to a temp file, return the file path. */
function persistLargeOutput(text: string, toolName: string): string {
  const dir = join(tmpdir(), "codesift-output");
  mkdirSync(dir, { recursive: true });
  const ts = Date.now();
  const filePath = join(dir, `${toolName}-${ts}.json`);
  writeFileSync(filePath, text, "utf-8");
  return filePath;
}

/** A shortener that fails costs the call nothing: the hard cap below still bounds the text. */
function tryShorten(toolName: string, level: "compact" | "counts", shorten: (data: unknown) => string, data: unknown): string | null {
  try {
    return shorten(data);
  } catch (err) {
    console.error(`[codesift] ${toolName} ${level} shortener failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

function formatResponse(
  text: string,
  toolName: string,
  args: Record<string, unknown>,
  data: unknown,
  shortenerInput: unknown = data,
): ToolResponse {
  // Large output management: persist to disk when output is very large
  let persistedPath: string | undefined;
  if (text.length > PERSIST_THRESHOLD_CHARS) {
    persistedPath = persistLargeOutput(text, toolName);
  }

  // Progressive cascade: try registered shorteners before hard truncation
  const skipCascade =
    toolName === "codebase_retrieval" ||
    typeof args?.detail_level === "string" ||
    typeof args?.token_budget === "number";

  if (!skipCascade) {
    const entry = SHORTENING_REGISTRY.get(toolName);
    if (entry) {
      if (text.length > COMPACT_THRESHOLD && entry.compact) {
        const compact = tryShorten(toolName, "compact", entry.compact, shortenerInput);
        if (compact !== null) text = "[compact] " + compact;
      }
      if (text.length > COUNTS_THRESHOLD && entry.counts) {
        const counts = tryShorten(toolName, "counts", entry.counts, shortenerInput);
        if (counts !== null) text = "[counts] " + counts;
      }
    }
  }

  // Hard cap: truncate oversized responses — at a record boundary, never losing the remainder.
  const maxTokens = resolveMaxResponseTokens();
  const maxChars = responseBodyCharBudget();
  if (text.length > maxChars) {
    const estimatedTokens = Math.round(text.length / CHARS_PER_TOKEN);
    // Everything cut must stay reachable. Persisting only above PERSIST_THRESHOLD_CHARS left a band
    // (cap..200K chars) where the tail was simply gone and the notice could not say where it went.
    persistedPath ??= persistLargeOutput(text, toolName);
    const kept = cutAtRecordBoundary(text, maxChars);
    const keptLines = countLines(kept);
    const totalLines = countLines(text);
    // A line longer than the whole budget is hard-cut mid-line; the rest of THAT line is unread,
    // so the pointer must name it, not the line after it.
    const cutMidLine = text[kept.length] !== undefined && text[kept.length] !== "\n";
    const resumeLine = cutMidLine ? keptLines : keptLines + 1;
    text = kept +
      `\n\n⚠️ Response truncated: showing ${keptLines.toLocaleString()} of ${totalLines.toLocaleString()} lines ` +
      `(~${estimatedTokens.toLocaleString()} tokens exceeded the ${maxTokens.toLocaleString()} token limit). ` +
      `Narrow with file_pattern / token_budget, or group_by_file=true for compact output.` +
      `\n📄 Full output saved to: ${persistedPath} — read line ${resumeLine}${cutMidLine ? " (partially shown)" : ""} onward for the rest.`;
  }

  // Token savings estimate
  const savings = estimateSavings(toolName, Math.round(text.length / CHARS_PER_TOKEN));
  if (savings) {
    text = `⚡ ~${savings.tokens.toLocaleString()} tok saved\n\n` + text;
    addSavings(savings.tokens);
  }

  const hint = buildResponseHint(toolName, args, data);
  if (hint) {
    // Prepend hint so agent sees it first (appended hints get ignored after long output)
    return { content: [{ type: "text" as const, text: hint + "\n\n" + text }] };
  }
  return { content: [{ type: "text" as const, text }] };
}

export function wrapTool<T>(
  toolName: string,
  args: Record<string, unknown>,
  fn: () => Promise<T>,
  opts?: { bypassCache?: boolean },
): () => Promise<ToolResponse> {
  // When bypassing, wrapTool does NOT read/write its inner (args-only) response
  // cache and does NOT join the in-flight dedup map — it only executes the
  // handler and shapes the ToolResponse (error handling, usage tracking, timing
  // are all preserved). Used by the runtime wiring for `cacheable` tools, whose
  // sole cache is the outer index-version-aware withCache; letting the inner
  // args-only cache also serve them would leak stale data after an
  // out-of-process re-index (the inner cache is invalidated only by an
  // in-session index_file).
  return () => {
    // Source handlers must check what this conversation still has before rendering.
    // Replaying text would skip both pointer elision and delivery after compaction.
    const bypassCache = opts?.bypassCache === true || usesShownSourceLedger(toolName);
    // The only signal this process is still in use. Without it an idle server cannot tell
    // "nobody has called me in an hour" from "I am busy", and the caches stay resident forever.
    markToolActivity();
    const setupStart = performance.now();
    let cacheKey: string;
    try {
      resolveToolRepoArgs(toolName, args);
      cacheKey = getCacheKey(toolName, args);
    } catch (err: unknown) {
      try {
        const message = err instanceof Error ? err.message : String(err);
        trackToolCall(toolName, args, message, undefined, performance.now() - setupStart, { error: true });
      } catch {
        // Args that failed setup can also fail telemetry summarization.
      }
      throw err;
    }

    if (!bypassCache) {
      // 1. Return completed cache hit
      const cached = getCached(cacheKey);
      if (cached) {
        trackSequentialCalls(toolName);
        recordCacheHit(toolName, args);
        // Log the cache hit so cache_hit_rate is measurable (excluded from
        // latency/error/empty aggregation by the telemetry aggregator).
        trackToolCall(toolName, args, cached, {}, 0, { cacheHit: true });
        scheduleSidecarFlush();
        return Promise.resolve({
          content: [{
            type: "text" as const,
            text: cached + "\n⚡ cached",
          }],
        });
      }

      // 2. Coalesce with in-flight request (parallel dedup)
      const pending = inflight.get(cacheKey);
      if (pending) {
        return pending.then((response) => ({
          content: [{
            type: "text" as const,
            text: (response.content[0]?.text ?? "") + "\n⚡ deduped",
          }],
        }));
      }
    }

    // 3. Execute and cache
    const promise = (async (): Promise<ToolResponse> => {
      const start = performance.now();
      try {
        const formatted: FormattedDataSlot = {};
        const data = await runWithFormattedDataSlot(formatted, fn);
        const raw = formatted.tool === toolName ? formatted.data : data;
        const incomplete = currentAnalysisSignal()?.aborted || (
          typeof raw === "object" && raw !== null &&
          (("incomplete" in raw && typeof raw.incomplete === "string") || "incomplete_gates" in raw)
        );
        const text = typeof data === "string" ? data : JSON.stringify(data);
        const elapsed = performance.now() - start;
        trackSequentialCalls(toolName);
        recordSessionCall(toolName, args, extractResultChunks(data), data);
        scheduleSidecarFlush();

        // Invalidate response cache after index mutations so subsequent
        // search/symbol reads see fresh data. Without this, the 30s-5min
        // TTL would serve stale results after an edit.
        if (INDEX_MUTATING_TOOLS.has(toolName)) {
          // index_folder can return early or poll a job; its handler invalidates on actual completion.
          if (toolName !== "index_folder") invalidateResponseCache();
        } else if (!bypassCache && !incomplete) {
          setCache(cacheKey, text);
        }
        const shortenerInput = typeof data === "string" && formatted.tool === toolName ? formatted.data : data;
        const response = formatResponse(text, toolName, args, data, shortenerInput);
        if (incomplete) incompleteResponses.add(response);
        // Track AFTER formatting so telemetry can record both the raw size
        // and what was actually sent post-cascade (result_tokens_sent).
        const sentText = response.content[0]?.text ?? "";
        const sentChars = sentText.length;
        // Response-hint codes (H1..H18) are prepended to the sent text by
        // formatResponse; capture just the codes for the hint-efficacy funnel.
        const hintsEmitted = [...new Set(sentText.match(/\bH\d+/g) ?? [])];
        trackToolCall(toolName, args, text, data, elapsed, { sentChars, hintsEmitted });
        return response;
      } catch (err: unknown) {
        const elapsed = performance.now() - start;
        const message = err instanceof Error ? err.message : String(err);
        trackToolCall(toolName, args, message, { error: message }, elapsed, { error: true });
        trackSequentialCalls(toolName);
        recordSessionCall(toolName, args, 0, { error: message });
        scheduleSidecarFlush();
        return errorResult(message);
      } finally {
        if (!bypassCache) inflight.delete(cacheKey);
      }
    })();

    if (!bypassCache) inflight.set(cacheKey, promise);
    return promise;
  };
}

/**
 * Reset all session-level tracking state. Exported for testing only.
 */
export function resetSessionState(): void {
  resetHintState();
  responseCache.clear();
  resetSession();
}
