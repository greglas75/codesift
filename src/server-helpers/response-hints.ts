import { repoRootFor } from "./repo-resolution.js";
import { currentClient, currentRequestContext, currentCwd } from "./request-context.js";
import { findWorkingTree, isAnswerFromWrongTree } from "../utils/worktree.js";
import { getSessionState } from "../storage/session-state.js";
const HIGH_CARDINALITY_THRESHOLD = 50;
/** How many listed paths H5 remembers. A forgotten one costs a missed hint, never a wrong one. */
const FILE_TREE_MEMORY_CAP = 1000;

/**
 * Record `key` as the most recently used and say whether it was already there, forgetting the least
 * recently used key at `cap`. Bounded because the shared daemon outlives every session, and an
 * unbounded Set keyed by caller-supplied strings is a leak with a friendly face.
 */
function seenBefore(seen: Set<string>, key: string, cap: number): boolean {
  const known = seen.delete(key);
  if (!known && seen.size >= cap) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  seen.add(key);
  return known;
}

/** How many (caller tree, repo) pairs H19 remembers having warned about. See `worktreeMismatchNote`. */
const H19_MEMORY_CAP = 200;
const BATCHABLE_TOOLS = new Set(["search_text", "search_symbols", "find_references", "get_symbol"]);
const SEQUENTIAL_HINT_THRESHOLD = 3;
const SNAPSHOT_REMINDER_CALLS = 50;

/** What the cross-call hints (H2, H3, H5, H7, H8, H10, H12) know about one caller. */
interface CallerCalls {
  lastCallAt: number;
  total: number;
  lastToolName: string;
  consecutive: number;
  listRepos: number;
  searchedSymbols: boolean;
  getSymbol: number;
  fileTreePaths: Set<string>;
  searchTextPatterns: Set<string>;
  // One-shot nudges, not per-call banners.
  h10Emitted: boolean;
  h12Emitted: boolean;
}

/** Callers remembered at once. A forgotten one starts counting again. */
const CALLER_CAP = 200;
/** A caller silent this long is taken for a new session in the same directory. */
const CALLER_IDLE_MS = 60 * 60_000;
/**
 * Keyed by caller because the shared daemon serves many sessions from one process: with one set of
 * counters, two agents each calling list_repos once told the second to stop calling it. The daemon
 * knows no session id, only the directory and client of a request, so two sessions of one client in
 * one directory still share an entry.
 */
const callers = new Map<string, CallerCalls>();

function callerCalls(): CallerCalls {
  // Not currentCwd(): it throws for a directory that is gone, and here the path only tells callers apart.
  const key = `${currentRequestContext()?.cwd ?? process.cwd()}\0${currentClient() ?? ""}`;
  const now = Date.now();
  let caller = callers.get(key);
  callers.delete(key); // re-inserted below as the most recently used
  if (!caller || now - caller.lastCallAt > CALLER_IDLE_MS) {
    caller = {
      lastCallAt: now, total: 0, lastToolName: "", consecutive: 0, listRepos: 0,
      searchedSymbols: false, getSymbol: 0, fileTreePaths: new Set(), searchTextPatterns: new Set(),
      h10Emitted: false, h12Emitted: false,
    };
  }
  caller.lastCallAt = now;
  if (callers.size >= CALLER_CAP) {
    const oldest = callers.keys().next().value;
    if (oldest !== undefined) callers.delete(oldest);
  }
  callers.set(key, caller);
  return caller;
}

/** Track sequential calls + session-level state. Exported for testing. */
export function trackSequentialCalls(toolName: string): void {
  const caller = callerCalls();
  caller.total++;
  const continues = toolName === caller.lastToolName && BATCHABLE_TOOLS.has(toolName);
  caller.consecutive = continues ? caller.consecutive + 1 : 1;
  caller.lastToolName = toolName;
  if (toolName === "list_repos") caller.listRepos++;
  if (toolName === "search_symbols") caller.searchedSymbols = true;
  if (toolName === "get_symbol") caller.getSymbol++;
  // H12 tracking is in buildResponseHint (needs args, which trackSequentialCalls doesn't receive)
}
const QUESTION_PATTERN = /^(how|where|why|what|when|which)\b/i;
const ROUTE_PATTERN = /\/api\/|endpoint|handler|router\.|middleware|app\.(get|post|put|delete)/i;
const SECRET_PATTERN = /api[._-]?key|AWS_|OPENAI_|SECRET_KEY|password|credential/i;
/**
 * H18: literal substrings that show up in the regex string of Jest/Vitest/RTL
 * test-quality audit patterns. Matches against the raw `query` text the agent
 * passed (treated as a string, not as a parsed regex) — so escapes like `\b`
 * appear as `\\b` here. Detection triggers a "batch via codebase_retrieval"
 * hint to collapse 100+ per-pattern calls into one composite call.
 */
const TEST_ANTIPATTERN_SUBSTRINGS = [
  // Distinctive Jest/Vitest/RTL matcher names — unlikely to appear outside test
  // audit context, so plain substring match is safe.
  "toBeTruthy", "toBeFalsy", "toBeDefined", "toBeGreaterThan", "toBeLessThan",
  "toBeNull", "toBeUndefined",
  "toHaveBeenCalled", "toHaveLength", "toHaveProperty",
  "toMatchSnapshot", "toMatchInlineSnapshot",
  // Common Jest/Vitest regex shapes — note backslash-escaped parens are LITERAL
  // chars in the query string the agent passes (regex=true mode).
  "toBe\\(true", "toBe\\(false", "expect\\(true", "expect\\(false",
  "\\.skip\\(", "\\.only\\(",
  // Use only the regex-escaped form for short tokens like "as any" — the bare
  // 6-char string was false-positive prone (e.g. "has any value", "cargo has anyone").
  "\\bas\\s+any",
  "TODO|FIXME", "FIXME|TODO",
];
function isTestAntipatternQuery(query: string): boolean {
  for (const sig of TEST_ANTIPATTERN_SUBSTRINGS) {
    if (query.includes(sig)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Hint codes — compact symbols decoded via CLAUDE.md legend.
// Each hint costs ~3-5 tokens instead of 20-50 tokens in verbose form.
// Legend lives in CLAUDE.md so LLM sees it once per session.
// ---------------------------------------------------------------------------
//
// H1(n)  = >50 matches, add group_by_file=true
// H2(n,t)= consecutive identical tool calls, batch them
// H3(n)  = list_repos called multiple times, result is static
// H4     = include_source without file_pattern, add file_pattern
// H5(p)  = duplicate get_file_tree path, cache result
// H6(n)  = many search_symbols results without detail_level, use compact
// H7     = get_symbol after search_symbols, use get_context_bundle instead
// H8(n)  = 3+ get_symbol calls, use assemble_context(level='L1')
// H9     = question-word text query, use semantic search
// H19    = answering from a DIFFERENT git working tree than your CWD
// ---------------------------------------------------------------------------


/**
 * True when the caller NAMED the tree it was answered from, rather than being handed it.
 *
 * `getRepoName` suffixes a LINKED worktree's registry name with `@<worktree>`, and a bare name
 * never contains `@` — so the suffix is precisely the signal that the caller picked this tree on
 * purpose. Resolution has already matched the string to that entry, so there is nothing to warn
 * about: the answer describes the files that were asked for.
 *
 * This is what H19 was missing, and it dominated the hint. Measured on this machine over 14 days:
 * 2,721 H19 firings, **2,678 of them (98.4%) on a repo named with the `@` suffix**, 0 on a path —
 * and `search_text` calls carrying H19 came back EMPTY LESS often than calls without it (19.1% vs
 * 23.8%), which is the opposite of what a wrong-tree answer looks like. The advice was wrong too:
 * `index_folder(path=<cwd>)` addresses the caller's own tree, which is not the tree it asked about.
 *
 * The dangerous case is untouched, because it cannot carry a suffix: a BARE name resolving to the
 * main checkout while the CWD is a linked worktree is exactly how an agent silently gets another
 * checkout's files (ResearchShield: 4042 lines served for a file that was 1415 in the caller's own
 * tree). An absolute path also keeps warning — it binds to any registered ancestor, which is the
 * same hazard wearing different clothes.
 */
function callerNamedThisWorktree(repo: string, root: string): boolean {
  if (!repo.includes("@")) return false;
  return findWorkingTree(root)?.linked === true;
}

/**
 * Build the H19 note when the resolved repo is a different working tree than
 * the process CWD. Returns null in the ordinary case (same checkout), so this
 * costs nothing on the hot path beyond one stat walk.
 *
 * Emitted ONCE per caller tree and repo, for as long as the pair is among the last H19_MEMORY_CAP
 * used. The tree is part of the key because the shared daemon has ONE session state for all its
 * clients: keyed by repo alone, the first worktree's warning silenced every other worktree of that
 * repo until the daemon restarted. It used to ride every single call, which is how one 26-hour
 * session collected 932 copies of it — all 932 after that session's first `index_folder`,
 * because the session was deliberately working across several trees of one repo from one CWD. A
 * banner that repeats 932 times has stopped being information and is teaching the agent to skip
 * hints; the honest form is to say it once and then be quiet.
 *
 * Best-effort by design: any failure resolving git or registry state yields no
 * hint rather than a wrong one.
 */
function worktreeMismatchNote(args: Record<string, unknown>): string | null {
  const repo = args["repo"];
  if (typeof repo !== "string" || repo.length === 0) return null;
  try {
    const cwd = currentCwd();
    const root = repoRootFor(repo);
    if (!root || !isAnswerFromWrongTree(cwd, root)) return null;
    if (callerNamedThisWorktree(repo, root)) return null;

    const tree = findWorkingTree(cwd);
    const warned = getSessionState().h19EmittedFor;
    const key = `${tree?.root ?? cwd}\0${repo}`;
    // Forgetting the least recently used pair costs one repeated warning if that tree comes back.
    if (seenBefore(warned, key, H19_MEMORY_CAP)) return null;

    const what = tree?.linked ? "a linked worktree" : "a different checkout";
    return `⚡H19 answering from "${repo}" (${root}) but your CWD is ${what} (${tree?.root ?? cwd}) `
      + `— results describe DIFFERENT files. Index this tree with index_folder(path="${tree?.root ?? cwd}").`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Hint reachability — a hint naming a tool the agent cannot call is worse than no hint
// ---------------------------------------------------------------------------

/**
 * Which tools this process actually registered, and the full catalog to recognise names by.
 *
 * Hints name tools: `codebase_retrieval(queries=[…])`, `search_symbols(…)`, `trace_route(…)`. That
 * is only useful advice while the named tool is reachable. It is NOT always reachable — the surface
 * varies by host (frozen-list platforms), by project language gating, and by an explicit
 * CODESIFT_VISIBLE_TOOLS restriction. Observed in a benchmark run whose surface was cut to nine
 * tools: the server told the agent to batch three searches into `codebase_retrieval`, which was not
 * among the nine. The agent cannot act on that, and the cheapest thing it can do about it — a
 * ToolSearch to go find the tool — costs a turn to learn the advice was unusable.
 *
 * Injected rather than imported: register-tools already depends on server-helpers, so importing the
 * registry here would close a cycle. Null means "nobody told us", and then nothing is filtered —
 * the pre-existing behaviour, which is right for any caller that never wires this up.
 */
let knownToolNames: ReadonlySet<string> | null = null;
let callableToolNames: ReadonlySet<string> | null = null;

export function setHintToolVisibility(
  known: ReadonlySet<string> | null,
  callable: ReadonlySet<string> | null,
): void {
  knownToolNames = known;
  callableToolNames = callable;
}

/**
 * A hint survives unless it names a catalog tool that this process did not register.
 *
 * Matches bare identifiers, not just `name(` — hints name tools both ways, and the first version of
 * this filter only caught the call form. `⚡H2(3,codebase_retrieval)` names the tool after a comma
 * and sailed straight through while `⚡H12(…) batch them: codebase_retrieval(queries=…)` was caught,
 * so the same unreachable tool was suppressed in one hint and advertised in the next.
 */
function hintIsActionable(hint: string): boolean {
  if (!knownToolNames || !callableToolNames) return true;
  for (const m of hint.matchAll(/[a-z][a-z0-9_]{2,}/g)) {
    const name = m[0] as string;
    if (knownToolNames.has(name) && !callableToolNames.has(name)) return false;
  }
  return true;
}

interface HintCall {
  toolName: string;
  args: Record<string, unknown>;
  data: unknown;
  caller: CallerCalls;
}

/** Returns the hint to emit, or null. A detector may also record per-caller state (H5, H10, H12, H19). */
type HintDetector = (call: HintCall) => string | null;

/** The query of a search_text call; null for any other tool or a non-string query. */
function textQuery({ toolName, args }: HintCall): string | null {
  return toolName === "search_text" && typeof args["query"] === "string" ? args["query"] : null;
}

function stringArg(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  return typeof value === "string" ? value : "";
}

function isEmptyResult(data: unknown): boolean {
  return Array.isArray(data) && data.length === 0;
}

function highCardinality({ toolName, args, data }: HintCall): string | null {
  if (toolName !== "search_text" || !Array.isArray(data) || data.length <= HIGH_CARDINALITY_THRESHOLD) return null;
  return args["group_by_file"] || args["auto_group"] ? null : `⚡H1(${data.length})`;
}

// Fire ONCE per streak (=== not >=). With >= it re-fired on the 4th, 5th, 6th…
// consecutive call, turning advice into wallpaper — telemetry (2026-07-20):
// H2 emitted 73×, applied 1× (1.4%).
function sequentialCalls({ toolName, caller }: HintCall): string | null {
  if (caller.consecutive !== SEQUENTIAL_HINT_THRESHOLD || !BATCHABLE_TOOLS.has(toolName)) return null;
  const batchTool = toolName === "get_symbol" ? "get_symbols" : "codebase_retrieval";
  return `⚡H2(${caller.consecutive},${batchTool})`;
}

function repeatedListRepos({ toolName, caller }: HintCall): string | null {
  return toolName === "list_repos" && caller.listRepos > 1 ? `⚡H3(${caller.listRepos})` : null;
}

function sourceWithoutFilePattern({ toolName, args }: HintCall): string | null {
  return toolName === "search_symbols" && args["include_source"] && !args["file_pattern"] ? `⚡H4` : null;
}

function duplicateFileTree({ toolName, args, caller }: HintCall): string | null {
  if (toolName !== "get_file_tree") return null;
  const pathPrefix = stringArg(args, "path_prefix");
  const pathKey = `${stringArg(args, "repo")}\0${pathPrefix}`;
  return seenBefore(caller.fileTreePaths, pathKey, FILE_TREE_MEMORY_CAP) ? `⚡H5(${pathPrefix || "/"})` : null;
}

function missingDetailLevel({ toolName, args, data }: HintCall): string | null {
  if (toolName !== "search_symbols" || args["detail_level"]) return null;
  return Array.isArray(data) && data.length > 5 ? `⚡H6(${data.length})` : null;
}

// H15: search_symbols("<bare keyword>") returned 0 results → query is likely a
// substring/concept, not a symbol name. Telemetry showed 98× zero-result calls
// for queries like "auth", "user", "render" — agents kept retrying instead of
// switching tool. Detect lowercase ≤8-char queries with no uppercase/underscore
// (true identifiers conventionally include caps or underscores).
function keywordAsSymbol({ toolName, args, data }: HintCall): string | null {
  if (toolName !== "search_symbols" || !isEmptyResult(data)) return null;
  const q = stringArg(args, "query");
  if (!/^[a-z]{2,8}$/.test(q)) return null;
  return `⚡H15 "${q}" returned 0 symbols — looks like a keyword, not a symbol name. Try search_text("${q}") for substring matches.`;
}

// H11: search_text returned 0 matches → guide next step. Most common causes:
// file_pattern too narrow, identifier not present as text (only as binding),
// or concept question that needs semantic search.
function emptyTextSearch(call: HintCall): string | null {
  const { args, data } = call;
  const q = textQuery(call);
  if (!q || !isEmptyResult(data)) return null;
  const tips: string[] = [];
  if (args["file_pattern"]) tips.push(`drop file_pattern`);
  if (!args["regex"] && /^[A-Za-z_][A-Za-z0-9_]{2,}$/.test(q)) {
    tips.push(`use search_symbols("${q}") for the declaration`);
  }
  if (QUESTION_PATTERN.test(q)) {
    tips.push(`use semantic_search for concept questions`);
  } else if (tips.length === 0) {
    tips.push(`try a broader query or codebase_retrieval(type="semantic")`);
  }
  return `⚡H11 0 matches for "${q.slice(0, 60)}" — ${tips.join(", or ")}.`;
}

// H16: get_file_tree returned an empty list while name_pattern was set →
// pattern matched nothing. Most common in telemetry: agents trying patterns
// for extensions the repo doesn't have (e.g. "*.kt" in a JS-only repo).
function emptyFileTree({ toolName, args, data }: HintCall): string | null {
  const namePattern = stringArg(args, "name_pattern");
  if (toolName !== "get_file_tree" || !namePattern) return null;
  const entries = typeof data === "object" && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)["entries"]
    : data;
  if (!isEmptyResult(entries)) return null;
  return `⚡H16 0 files match name_pattern="${namePattern}". Try omitting name_pattern, or use get_repo_outline to see file structure.`;
}

// H17: find_references returned 0 → symbol_name probably misspelled or not a
// registered symbol. Telemetry showed 94% empty rate for find_references.
// Agents should verify the symbol exists via search_symbols first.
function emptyReferences({ toolName, args, data }: HintCall): string | null {
  const name = stringArg(args, "symbol_name");
  if (toolName !== "find_references" || !name || !isEmptyResult(data)) return null;
  return `⚡H17 0 references to "${name}" — verify with search_symbols(query="${name}") first; symbol may be misspelled, external, or only referenced in strings/comments (try search_text).`;
}

// H18 (Wariant B): search_text with regex matching a known test-antipattern
// signature → agents are running per-pattern audits one regex at a time.
// Suggest batching via codebase_retrieval. Catches the bursts of 100+ calls
// observed in zuvo:test-audit / zuvo:fix-tests sessions.
function testAntipatternRegex(call: HintCall): string | null {
  const q = textQuery(call);
  if (q === null || !call.args["regex"] || !isTestAntipatternQuery(q)) return null;
  return `⚡H18 query looks like a test-quality pattern — batch multiple via codebase_retrieval(queries=[{type:"text",regex:true,query:"..."}, ...]) to scan once instead of N times.`;
}

function symbolAfterSearch({ toolName, caller }: HintCall): string | null {
  return toolName === "get_symbol" && caller.searchedSymbols ? `⚡H7` : null;
}

function repeatedGetSymbol({ toolName, caller }: HintCall): string | null {
  return toolName === "get_symbol" && caller.getSymbol >= 3 ? `⚡H8(${caller.getSymbol})` : null;
}

function questionQuery(call: HintCall): string | null {
  const q = textQuery(call);
  if (q === null || !QUESTION_PATTERN.test(q)) return null;
  // Auto-reveal semantic_search so agents can use it immediately
  import("../register-tools.js").then(m => m.enableToolByName("semantic_search")).catch(() => {});
  return `⚡H9`;
}

// H10: Session snapshot reminder after 50 calls, once. The flag is set here, with the hint: while
// wrapTool set it before the hint was built, no agent ever received H10.
function snapshotReminder({ caller }: HintCall): string | null {
  if (caller.total < SNAPSHOT_REMINDER_CALLS || caller.h10Emitted) return null;
  caller.h10Emitted = true;
  return `⚡H10 50+ tool calls this session → call get_session_snapshot to preserve context`;
}

function routeQuery(call: HintCall): string | null {
  const q = textQuery(call);
  return q !== null && ROUTE_PATTERN.test(q)
    ? `⚡H13 route query → try trace_route(path=) for full endpoint tracing`
    : null;
}

function secretQuery(call: HintCall): string | null {
  const q = textQuery(call);
  return q !== null && SECRET_PATTERN.test(q) ? `⚡H14 secret pattern → try scan_secrets(min_confidence="high")` : null;
}

// H12: Repeated search_text with different file_patterns → suggest codebase_retrieval batch.
// Fire ONCE per session. This counted DISTINCT file_patterns across the whole
// session, so past the threshold it fired on every subsequent search_text
// forever — telemetry (2026-07-20): H12 emitted 117×, applied 2× (1.7%).
// It also advised batching calls that had ALREADY happened, which is not
// actionable; as a one-shot nudge it lands while the pattern is still live.
function separateScopes({ toolName, args, caller }: HintCall): string | null {
  if (toolName !== "search_text" || caller.h12Emitted) return null;
  caller.searchTextPatterns.add((args["file_pattern"] as string | undefined) ?? "__none__");
  const scopes = caller.searchTextPatterns.size;
  if (scopes < SEQUENTIAL_HINT_THRESHOLD) return null;
  caller.h12Emitted = true;
  return `⚡H12(${scopes}) ${scopes} scopes searched separately → next time batch them: codebase_retrieval(queries=[{type:"text",...}, ...])`;
}

/**
 * Every rule runs on every call, in this order, and the order is the order in the response: it is
 * agent-visible, so append a new rule unless it must be read before an existing one.
 */
const HINT_RULES: readonly HintDetector[] = [
  // H19 first: every other hint is about an answer that may describe a different checkout.
  // A linked worktree at `<repo>/.worktrees/<task>` has `<repo>` as an ancestor, so before H19
  // existed an agent in a worktree silently got the main checkout's index: on ResearchShield
  // `result.service.ts` came back as 4042 lines while the agent's own file was 1415, with the very
  // methods it had already extracted. An agent cannot detect that from the outside.
  ({ args }) => worktreeMismatchNote(args), // H19
  highCardinality,          // H1
  sequentialCalls,          // H2
  repeatedListRepos,        // H3
  sourceWithoutFilePattern, // H4
  duplicateFileTree,        // H5
  missingDetailLevel,       // H6
  keywordAsSymbol,          // H15
  emptyTextSearch,          // H11
  emptyFileTree,            // H16
  emptyReferences,          // H17
  testAntipatternRegex,     // H18
  symbolAfterSearch,        // H7
  repeatedGetSymbol,        // H8
  questionQuery,            // H9
  snapshotReminder,         // H10
  routeQuery,               // H13
  secretQuery,              // H14
  separateScopes,           // H12
];

/**
 * Build optimization hints based on response data + call patterns.
 * Returns compact hint codes (decoded in CLAUDE.md).
 */
export function buildResponseHint(toolName: string, args: Record<string, unknown>, data: unknown): string | null {
  const call: HintCall = { toolName, args, data, caller: callerCalls() };
  const actionable = HINT_RULES
    .map((detect) => detect(call))
    .filter((hint): hint is string => hint !== null)
    .filter(hintIsActionable);
  return actionable.length > 0 ? actionable.join(" ") : null;
}

export function resetHintState(): void {
  callers.clear();
}
