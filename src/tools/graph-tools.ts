import { getCodeIndex, getIndexSummary, findRepoSymbols, streamRepoSymbols } from "./index-tools.js";
import { isTestFileStrict as isTestFile } from "../utils/test-file.js";
import { REACT_STDLIB_HOOKS } from "./react-tools.js";
import type { CodeSymbol, Direction, CallNode } from "../types.js";
import { nativeAdjacency, nativeGraphFor, graphSymbolsAt, type AdjacencyLookup } from "./graph-native.js";
import type { NativeCallGraphHandle } from "../native/index.js";
import { finishAnalysisSteps } from "./analysis-deadline.js";

const DEFAULT_CALL_DEPTH = 1;

/** Maximum total nodes in a call tree to prevent runaway expansion */
const MAX_TREE_NODES = 500;

/** Maximum children per node to keep output readable */
const MAX_CHILDREN_PER_NODE = 20;

/** Minimum symbol name length to consider as a call edge (skip `id`, `e`, etc.) */
const MIN_CALL_NAME_LENGTH = 3;

/** Symbol kinds that represent callable entities */
const CALLABLE_KINDS = new Set([
  "function", "method", "class", "default_export", "variable",
  "component", "hook",
]);

/**
 * Pre-computed adjacency lists for O(1) lookup during BFS.
 * Built once per traceCallChain / impactAnalysis call.
 */
export interface AdjacencyIndex {
  /** symbol id → symbols that this symbol references (callees). Only `get` is part of the contract:
   *  the native graph (graph-native.ts) answers it without materialising the whole map. */
  callees: AdjacencyLookup;
  /** symbol id → symbols that reference this symbol (callers) */
  callers: AdjacencyLookup;
}

/**
 * The adjacency of `symbols` (which must be `repo`'s loaded index): the Rust core's graph when it can
 * serve it, else `buildAdjacencyIndex`. Same answer either way — `nativeAdjacency` proves its node
 * order against `symbols` before using it — at a fraction of the main-thread cost.
 */
export async function adjacencyFor(
  repo: string,
  symbols: CodeSymbol[],
  skipTests = true,
  filterReactHooks = false,
): Promise<AdjacencyIndex> {
  const build = () => buildAdjacencyIndex(symbols, skipTests, filterReactHooks);
  return (await nativeAdjacency(repo, symbols, skipTests, filterReactHooks, build)) ?? build();
}

export interface CallSite {
  name: string;
  is_method_call: boolean;
}

/**
 * Extract identifiers that look like function/method calls from source code.
 * Matches patterns like: `functionName(`, `obj.methodName(`, `this.method(`.
 * Also matches JSX component usage: `<ComponentName`.
 *
 * Returns an array of CallSite entries with an `is_method_call` flag so
 * downstream graph consumers can exclude method calls from bare-function
 * caller edges (root cause fix for builtin hub contamination, spec D4).
 *
 * Method-call detection: the match position is preceded by `.` or `?.`
 * (including surrounding whitespace). Bracket notation `obj["map"]()` is
 * NOT detected (documented residual noise per spec).
 */
function extractCallSites(source: string): CallSite[] {
  const calls: CallSite[] = [];
  const seen = new Set<string>();

  function push(name: string, is_method_call: boolean): void {
    const key = `${name}\0${is_method_call ? "1" : "0"}`;
    if (seen.has(key)) return;
    seen.add(key);
    calls.push({ name, is_method_call });
  }

  // Method-call detection — look back one or two chars for `.` or `?.`
  function isMethodCallAt(index: number): boolean {
    let i = index - 1;
    // skip whitespace between dot and identifier (rare but valid: `obj . map(`)
    while (i >= 0 && (source[i] === " " || source[i] === "\t")) i--;
    if (i < 0) return false;
    if (source[i] === ".") {
      // `?.map(` — optional chaining
      if (i - 1 >= 0 && source[i - 1] === "?") return true;
      return true;
    }
    return false;
  }

  // Match: word followed by ( — captures function calls and method calls
  // Also handles: this.method(, obj.method(, await func(, new Class(
  const callPattern = /\b([a-zA-Z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = callPattern.exec(source)) !== null) {
    const name = match[1]!;
    if (KEYWORD_SET.has(name) || name.length < MIN_CALL_NAME_LENGTH) continue;
    push(name, isMethodCallAt(match.index));
  }

  // JSX component usage: <PascalCaseComponent ...> or <PascalCaseComponent/>
  const jsxPattern = /<([A-Z][a-zA-Z0-9_$]*)\b/g;
  while ((match = jsxPattern.exec(source)) !== null) {
    const name = match[1]!;
    if (name.length >= MIN_CALL_NAME_LENGTH) {
      push(name, false);
    }
  }

  // PHP method and static calls: ->method(, ::method(
  const phpCallPattern = /(?:->|::)([a-zA-Z_][\w]*)\s*\(/g;
  while ((match = phpCallPattern.exec(source)) !== null) {
    const name = match[1]!;
    if (!KEYWORD_SET.has(name) && name.length >= MIN_CALL_NAME_LENGTH) {
      // -> and :: are accessor operators — these are method/static calls
      push(name, true);
    }
  }

  return calls;
}

/** JS/TS keywords that appear with ( but are not function calls */
const KEYWORD_SET = new Set([
  "if", "for", "while", "switch", "catch", "return", "typeof", "instanceof",
  "new", "throw", "delete", "void", "yield", "await", "import", "export",
  "from", "const", "let", "var", "function", "class", "extends", "implements",
  "interface", "type", "enum", "async", "static", "get", "set", "constructor",
  "super", "this", "true", "false", "null", "undefined", "try", "finally",
  "else", "case", "default", "break", "continue", "do", "in", "of",
  "as", "is", "keyof", "readonly", "declare", "abstract", "override",
  "public", "private", "protected",
  // Kotlin keywords that appear with ( but are not function calls
  "when", "fun", "val", "var", "data", "sealed", "object", "companion",
  "suspend", "inline", "reified", "lateinit", "init", "typealias", "by",
  "internal", "open", "inner", "crossinline", "noinline", "tailrec",
  "operator", "infix", "annotation", "actual", "expect",
  // PHP keywords that appear with ( but are not function calls
  "foreach", "endforeach", "endif", "endwhile", "endfor", "endswitch",
  "match", "fn", "list", "array", "empty", "isset", "unset", "print",
  "echo", "include", "include_once", "require", "require_once",
  "global", "clone", "instanceof", "trait", "namespace", "use",
]);

/**
 * Build caller/callee adjacency lists by extracting actual call sites from source code.
 *
 * For each symbol with source, extracts identifiers used as function calls (pattern: `name(`)
 * and looks them up in the symbol name index. This produces much more accurate edges than
 * simple word-boundary matching, which matches any mention of a symbol name.
 *
 * @param allSymbols - All symbols in the index
 * @param skipTests - If true, exclude symbols from test files (default: true)
 * @param filterReactHooks - If true, skip edges to React stdlib hooks (useState, useEffect, etc.)
 *                           to reduce call graph noise in React codebases.
 */
function buildAdjacencyIndex(
  allSymbols: CodeSymbol[],
  skipTests = true,
  filterReactHooks = false,
): { callees: Map<string, CodeSymbol[]>; callers: Map<string, CodeSymbol[]> } {
  return finishAnalysisSteps(adjacencySteps(allSymbols, skipTests, filterReactHooks));
}

/** Yield during both passes, including a symbol with many call edges. */
export function* adjacencySteps(
  allSymbols: CodeSymbol[],
  skipTests: boolean,
  filterReactHooks = false,
): Generator<void, { callees: Map<string, CodeSymbol[]>; callers: Map<string, CodeSymbol[]> }> {
  const callees = new Map<string, CodeSymbol[]>();
  const callers = new Map<string, CodeSymbol[]>();

  // Filter symbols: optionally skip test files
  const symbols = skipTests
    ? allSymbols.filter(s => !isTestFile(s.file))
    : allSymbols;

  // Build name → symbols lookup (only callable kinds for callee targets)
  const nameToSymbols = new Map<string, CodeSymbol[]>();
  let work = 0;
  for (const sym of symbols) {
    if (++work % 1024 === 0) yield;
    if (!CALLABLE_KINDS.has(sym.kind)) continue;
    if (sym.name.length < MIN_CALL_NAME_LENGTH) continue;

    const existing = nameToSymbols.get(sym.name);
    if (existing) existing.push(sym);
    else nameToSymbols.set(sym.name, [sym]);
  }

  // For each symbol with source, extract call sites and find matching targets
  for (const sym of symbols) {
    if (++work % 1024 === 0) yield;
    if (!sym.source) continue;

    const callSites = extractCallSites(sym.source);
    const symCallees: CodeSymbol[] = [];

    for (const site of callSites) {
      if (++work % 1024 === 0) yield;
      // Root-cause fix for builtin hub contamination (D4 Layer 1):
      // `arr.map(...)` is a method call on the receiver's type, not a
      // call to a bare function named `map`. Drop method calls from
      // caller-edge construction so `map`/`filter`/`slice`/etc defined
      // locally don't accumulate fake callers.
      if (site.is_method_call) continue;
      const calledName = site.name;
      // Filter out React stdlib hooks when requested (reduces graph noise)
      if (filterReactHooks && REACT_STDLIB_HOOKS.has(calledName)) continue;

      const targets = nameToSymbols.get(calledName);
      if (!targets) continue;

      for (const target of targets) {
        if (++work % 1024 === 0) yield;
        if (target.id === sym.id) continue;
        // Skip self-file references for common patterns (e.g., method calling sibling method)
        // Keep cross-file references always
        symCallees.push(target);

        // Record reverse edge (caller)
        const targetCallers = callers.get(target.id);
        if (targetCallers) targetCallers.push(sym);
        else callers.set(target.id, [sym]);
      }
    }

    if (symCallees.length > 0) {
      callees.set(sym.id, symCallees);
    }
  }

  return { callees, callers };
}

/**
 * BFS traversal to build a call chain tree up to the given depth.
 * Uses pre-built adjacency index for O(1) neighbor lookups.
 * Enforces MAX_TREE_NODES and MAX_CHILDREN_PER_NODE limits.
 */
function buildCallTree(
  root: CodeSymbol,
  adjacency: AdjacencyIndex,
  direction: Direction,
  maxDepth: number,
): CallNode {
  const visited = new Set<string>([root.id]);
  const adj = direction === "callees" ? adjacency.callees : adjacency.callers;
  let totalNodes = 1;

  function expand(symbol: CodeSymbol, depth: number): CallNode {
    if (depth >= maxDepth || totalNodes >= MAX_TREE_NODES) {
      return { symbol, children: [] };
    }

    const neighbors = adj.get(symbol.id) ?? [];

    const children: CallNode[] = [];
    for (const neighbor of neighbors) {
      if (totalNodes >= MAX_TREE_NODES) break;
      if (children.length >= MAX_CHILDREN_PER_NODE) break;
      if (visited.has(neighbor.id)) continue;
      visited.add(neighbor.id);
      totalNodes++;
      children.push(expand(neighbor, depth + 1));
    }

    return { symbol, children };
  }

  return expand(root, 0);
}

/** Ids of a neighbour list, fetched in slices: a hub can have 100k callers and BFS reads ~20. */
function lazyIds(graph: NativeCallGraphHandle, positions: Uint32Array): (i: number) => string {
  const SLICE = 64;
  const cache: string[] = [];
  return (i: number) => {
    if (cache[i] === undefined) {
      const start = i - (i % SLICE);
      const ids = graph.idsAt(positions.subarray(start, Math.min(positions.length, start + SLICE)));
      for (let k = 0; k < ids.length; k++) cache[start + k] = ids[k]!;
    }
    return cache[i]!;
  };
}

/**
 * `buildCallTree` over the Rust graph, with no index in memory (stage 7): the same visit order, the
 * same id-keyed `visited` set and the same node limits, then ONE store read for the symbols the tree
 * actually holds. `null` when the graph cannot serve this repo, or a row changed under it — the caller
 * then takes the TypeScript path, so the answer never depends on which one ran.
 */
async function nativeCallTree(
  repo: string,
  symbolName: string,
  direction: Direction,
  maxDepth: number,
  includeSource: boolean,
  includeTests: boolean,
  filterReactHooks: boolean,
): Promise<CallNode | null> {
  // The target first: this read runs the freshness check, so a moved HEAD is re-indexed before the
  // graph reads the database. Same candidate order as `index.symbols.filter` (rowid order).
  const candidates = await findRepoSymbols(repo, { withSource: includeSource, name: symbolName });
  const graph = await nativeGraphFor(repo, !includeTests, filterReactHooks);
  if (!graph) return null;
  let target: CodeSymbol | undefined;
  if (!includeTests) target = candidates.find((s) => !isTestFile(s.file));
  target ??= candidates[0];
  if (!target) throw new Error(`Symbol "${symbolName}" not found in repository "${repo}"`);

  try {
    return await nativeCallTreeFrom(graph, target, direction, maxDepth, includeSource);
  } catch {
    return null; // released under us, or a row changed — the TypeScript path re-reads everything
  }
}

async function nativeCallTreeFrom(
  graph: NativeCallGraphHandle,
  target: CodeSymbol,
  direction: Direction,
  maxDepth: number,
  includeSource: boolean,
): Promise<CallNode | null> {
  interface Pending { pos: number; children: Pending[] }
  const visited = new Set<string>([target.id]);
  let totalNodes = 1;
  const neighbours = (id: string): Uint32Array | null =>
    direction === "callees" ? graph.callees(id) : graph.callers(id);
  const expand = (id: string, depth: number): Pending[] => {
    if (depth >= maxDepth || totalNodes >= MAX_TREE_NODES) return [];
    const positions = neighbours(id);
    if (!positions || positions.length === 0) return [];
    const idAt = lazyIds(graph, positions);
    const children: Pending[] = [];
    for (let i = 0; i < positions.length; i++) {
      if (totalNodes >= MAX_TREE_NODES) break;
      if (children.length >= MAX_CHILDREN_PER_NODE) break;
      const neighbourId = idAt(i);
      if (visited.has(neighbourId)) continue;
      visited.add(neighbourId);
      totalNodes++;
      children.push({ pos: positions[i]!, children: expand(neighbourId, depth + 1) });
    }
    return children;
  };
  const rootChildren = expand(target.id, 0);

  const order: number[] = [];
  const collect = (list: Pending[]): void => {
    for (const p of list) { order.push(p.pos); collect(p.children); }
  };
  collect(rootChildren);
  const fetched = await graphSymbolsAt(graph, order, includeSource);
  const byPos = new Map<number, CodeSymbol>();
  order.forEach((pos, i) => byPos.set(pos, fetched[i]!));
  const toNode = (p: Pending): CallNode => ({ symbol: byPos.get(p.pos)!, children: p.children.map(toNode) });
  return { symbol: target, children: rootChildren.map(toNode) };
}

/**
 * Strip the `source` field from a CodeSymbol, keeping compact metadata.
 */
function stripSource(sym: CodeSymbol): CodeSymbol {
  const { source: _, repo: _r, tokens: _t, start_col: _sc, end_col: _ec, id, ...rest } = sym;
  const shortId = id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
  return { ...rest, id: shortId } as CodeSymbol;
}

/**
 * Recursively strip `source` from all symbols in a CallNode tree.
 */
function stripCallTreeSource(node: CallNode): CallNode {
  return {
    symbol: stripSource(node.symbol),
    children: node.children.map(stripCallTreeSource),
  };
}

export type OutputFormat = "json" | "mermaid";

export interface TraceOptions {
  depth?: number | undefined;
  include_source?: boolean | undefined;
  include_tests?: boolean | undefined;
  output_format?: OutputFormat | undefined;
  /** Skip edges to React stdlib hooks (useState, useEffect, etc.) to reduce graph noise. */
  filter_react_hooks?: boolean | undefined;
}

/**
 * Trace the call chain for a symbol in a repository.
 * Returns a tree of callers or callees up to the specified depth.
 * By default, source code is stripped from symbols to keep output compact.
 * Test files are excluded by default (use include_tests: true to include them).
 */
export async function traceCallChain(
  repo: string,
  symbolName: string,
  direction: Direction,
  depthOrOptions?: number | TraceOptions,
): Promise<CallNode> {
  // Support both legacy (depth: number) and new (options: TraceOptions) signatures
  let maxDepth: number;
  let includeSource: boolean;
  let includeTests: boolean;
  let outputFormat: OutputFormat;
  let filterReactHooks: boolean;
  if (typeof depthOrOptions === "object" && depthOrOptions !== null) {
    maxDepth = depthOrOptions.depth ?? DEFAULT_CALL_DEPTH;
    includeSource = depthOrOptions.include_source ?? false;
    includeTests = depthOrOptions.include_tests ?? false;
    outputFormat = depthOrOptions.output_format ?? "json";
    filterReactHooks = depthOrOptions.filter_react_hooks ?? false;
  } else {
    maxDepth = depthOrOptions ?? DEFAULT_CALL_DEPTH;
    includeSource = false;
    includeTests = false;
    outputFormat = "json";
    filterReactHooks = false;
  }

  // The Rust graph answers without materialising the index (stage 7); `null` means it cannot here.
  const nativeTree = await nativeCallTree(repo, symbolName, direction, maxDepth, includeSource, includeTests, filterReactHooks);
  if (nativeTree) {
    if (outputFormat === "mermaid") {
      return { mermaid: callTreeToMermaid(nativeTree, direction), direction, root: symbolName, depth: maxDepth } as unknown as CallNode;
    }
    return includeSource ? nativeTree : stripCallTreeSource(nativeTree);
  }

  const index = await getCodeIndex(repo);
  if (!index) {
    throw new Error(`Repository not found: ${repo}`);
  }

  // Find the target symbol — prefer non-test files when tests are excluded
  const candidates = index.symbols.filter((s) => s.name === symbolName);
  let target: CodeSymbol | undefined;
  if (!includeTests) {
    target = candidates.find((s) => !isTestFile(s.file));
  }
  target ??= candidates[0];

  if (!target) {
    throw new Error(
      `Symbol "${symbolName}" not found in repository "${repo}"`,
    );
  }

  const adjacency = await adjacencyFor(repo, index.symbols, !includeTests, filterReactHooks);
  const tree = buildCallTree(target, adjacency, direction, maxDepth);

  if (outputFormat === "mermaid") {
    const mermaid = callTreeToMermaid(tree, direction);
    // Return as a special shape that serializes to the diagram string
    return { mermaid, direction, root: symbolName, depth: maxDepth } as unknown as CallNode;
  }

  return includeSource ? tree : stripCallTreeSource(tree);
}

/**
 * Convert a CallNode tree to a Mermaid flowchart diagram.
 */
function callTreeToMermaid(tree: CallNode, direction: Direction): string {
  const lines: string[] = ["graph TD"];
  const visited = new Set<string>();

  function nodeId(sym: CodeSymbol): string {
    // Sanitize for Mermaid: replace special chars
    return sym.id.replace(/[^a-zA-Z0-9_]/g, "_");
  }

  function nodeLabel(sym: CodeSymbol): string {
    const shortFile = sym.file.split("/").pop() ?? sym.file;
    return `${sym.name}<br/><small>${shortFile}:${sym.start_line}</small>`;
  }

  function walk(node: CallNode, parentId?: string): void {
    const id = nodeId(node.symbol);

    if (!visited.has(id)) {
      visited.add(id);
      lines.push(`  ${id}["${nodeLabel(node.symbol)}"]`);
    }

    if (parentId) {
      if (direction === "callees") {
        lines.push(`  ${parentId} --> ${id}`);
      } else {
        lines.push(`  ${id} --> ${parentId}`);
      }
    }

    for (const child of node.children) {
      walk(child, id);
    }
  }

  walk(tree);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Symbol role classification
// ---------------------------------------------------------------------------

export type SymbolRole = "entry" | "core" | "utility" | "dead" | "leaf";

export interface SymbolRoleInfo {
  id: string;
  name: string;
  kind: string;
  file: string;
  role: SymbolRole;
  callers: number;
  callees: number;
}

/**
 * Classify every symbol's architectural role based on call graph connectivity.
 *
 * - entry: many callees, few callers (handlers, main, CLI commands)
 * - core: high connectivity both ways (key business logic)
 * - utility: many callers, few callees (helpers, formatters, validators)
 * - dead: zero callers (potentially unused)
 * - leaf: zero callees (terminal functions)
 */
export async function classifySymbolRoles(
  repo: string,
  options?: { file_pattern?: string | undefined; include_tests?: boolean | undefined; top_n?: number | undefined },
): Promise<SymbolRoleInfo[]> {
  const skipTests = !(options?.include_tests ?? false);
  const native = await nativeSymbolRoles(repo, skipTests, options);
  if (native) return native;

  const index = await getCodeIndex(repo);
  if (!index) throw new Error(`Repository not found: ${repo}`);

  const adjacency = await adjacencyFor(repo, index.symbols, skipTests);

  const results: SymbolRoleInfo[] = [];

  for (const sym of index.symbols) {
    if (skipTests && isTestFile(sym.file)) continue;
    if (options?.file_pattern && !sym.file.includes(options.file_pattern)) continue;
    if (!CALLABLE_KINDS.has(sym.kind)) continue;

    const callerCount = (adjacency.callers.get(sym.id) ?? []).length;
    const calleeCount = (adjacency.callees.get(sym.id) ?? []).length;

    const role = classifyRole(callerCount, calleeCount);

    results.push({
      id: sym.id,
      name: sym.name,
      kind: sym.kind,
      file: sym.file,
      role,
      callers: callerCount,
      callees: calleeCount,
    });
  }

  results.sort((a, b) => (b.callers + b.callees) - (a.callers + a.callees));

  const limit = options?.top_n ?? 100;
  return results.slice(0, limit);
}

function classifyRole(callers: number, callees: number): SymbolRole {
  if (callers === 0 && callees === 0) return "dead";
  if (callers === 0) return "dead";
  if (callees === 0) return "leaf";

  const ratio = callers / (callees || 1);

  // High callers, few callees → utility (helpers called by many)
  if (ratio >= 3 && callers >= 3) return "utility";

  // Few callers, many callees → entry point (orchestrator)
  if (ratio <= 0.33 && callees >= 3) return "entry";

  // Both high → core business logic
  if (callers >= 2 && callees >= 2) return "core";

  // Default: leaf-like
  return "leaf";
}

// ---------------------------------------------------------------------------
// Circular dependency detection via DFS on import graph
// ---------------------------------------------------------------------------

export interface CircularDep {
  cycle: string[];   // file paths forming the cycle
  length: number;
}

export interface CircularDepsResult {
  cycles: CircularDep[];
  total_files: number;
  total_edges: number;
  /** Package-level cycles in JS/TS monorepos. Present when index.workspaces
   *  is non-null (Task 12 of monorepo workspace intelligence plan). */
  package_cycles?: Array<{ cycle: string[]; length: number }>;
  /** Workspace dependency targets that don't match any known workspace name.
   *  Surfaced as a diagnostic; never crashes SCC. */
  unresolved_workspace_refs?: Array<{ from_workspace: string; missing_dep: string }>;
}

export async function findCircularDeps(
  repo: string,
  options?: { max_cycles?: number; file_pattern?: string },
): Promise<CircularDepsResult> {
  const { collectImportEdges } = await import("../utils/import-graph.js");
  // The SUMMARY: cycle detection is a graph over file paths, and this function never reads a
  // symbol. The other entry points in this file DO (trace_call_chain, impact analysis), which is
  // why the conversion is per-function rather than per-file.
  const index = await getIndexSummary(repo);
  if (!index) throw new Error(`Repository "${repo}" not found`);

  const edges = await collectImportEdges(index);
  // Exclude type-only edges from cycle detection. `edge.type_only === true` is
  // explicit type-only (Python TYPE_CHECKING / TS `import type`); `undefined`
  // and `false` continue to participate so JS/JSX/PHP cycle detection works
  // and TS-AST-failure regex-fallback edges are still considered.
  const runtimeEdges = edges.filter((e) => e.type_only !== true);
  const filteredEdges = options?.file_pattern
    ? runtimeEdges.filter((e) => e.from.includes(options.file_pattern!) || e.to.includes(options.file_pattern!))
    : runtimeEdges;

  // Build directed adjacency (from → to only)
  const adj = new Map<string, string[]>();
  for (const edge of filteredEdges) {
    let list = adj.get(edge.from);
    if (!list) { list = []; adj.set(edge.from, list); }
    list.push(edge.to);
  }

  const maxCycles = options?.max_cycles ?? 50;
  const cycles: CircularDep[] = [];
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const stack: string[] = [];

  function dfs(node: string): void {
    if (cycles.length >= maxCycles) return;
    if (inStack.has(node)) {
      // Found a cycle — extract it
      const cycleStart = stack.indexOf(node);
      if (cycleStart >= 0) {
        const cycle = [...stack.slice(cycleStart), node];
        cycles.push({ cycle, length: cycle.length - 1 });
      }
      return;
    }
    if (visited.has(node)) return;

    visited.add(node);
    inStack.add(node);
    stack.push(node);

    for (const neighbor of adj.get(node) ?? []) {
      dfs(neighbor);
      if (cycles.length >= maxCycles) return;
    }

    stack.pop();
    inStack.delete(node);
  }

  for (const node of adj.keys()) {
    if (!visited.has(node) && cycles.length < maxCycles) {
      dfs(node);
    }
  }

  const result: CircularDepsResult = {
    cycles,
    total_files: new Set([...filteredEdges.map((e) => e.from), ...filteredEdges.map((e) => e.to)]).size,
    total_edges: filteredEdges.length,
  };

  // Package-level cycles (Task 12) — only when index.workspaces is populated.
  if (index.workspaces && index.workspaces.length > 0) {
    const pkg = computePackageLevelCycles(index.workspaces);
    if (pkg.package_cycles.length > 0) result.package_cycles = pkg.package_cycles;
    if (pkg.unresolved.length > 0) result.unresolved_workspace_refs = pkg.unresolved;
  }

  return result;
}

interface PackageCycleResult {
  package_cycles: Array<{ cycle: string[]; length: number }>;
  unresolved: Array<{ from_workspace: string; missing_dep: string }>;
}

/** Compute package-level cycles in a JS/TS monorepo workspace graph.
 *  Filters unresolved dependencies before SCC to avoid crashes (gemini fix
 *  in plan rev 5). Cycles are returned as arrays of workspace names; each
 *  closed cycle includes the wrap-around (e.g. ["a", "b", "a"]).
 *  Limitation: DFS-with-color guarantees finding at least one elementary
 *  cycle per strongly-connected component but does NOT enumerate all of
 *  them. Sufficient for monorepo scale (<100 packages). */
function computePackageLevelCycles(
  workspaces: import("../types.js").Workspace[],
): PackageCycleResult {
  const knownNames = new Set<string>();
  for (const ws of workspaces) {
    if (ws.name) knownNames.add(ws.name);
  }

  const adj = new Map<string, string[]>();
  const unresolved: PackageCycleResult["unresolved"] = [];
  for (const ws of workspaces) {
    if (!ws.name) continue;
    const filtered: string[] = [];
    for (const dep of ws.dependencies.workspace) {
      if (knownNames.has(dep)) {
        filtered.push(dep);
      } else {
        unresolved.push({ from_workspace: ws.name, missing_dep: dep });
      }
    }
    if (filtered.length > 0) adj.set(ws.name, filtered);
  }

  // DFS-based cycle detection on the cleaned graph (mirrors file-level pattern)
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const stack: string[] = [];
  const cycleSignatures = new Set<string>();
  const package_cycles: PackageCycleResult["package_cycles"] = [];

  function dfs(node: string): void {
    if (inStack.has(node)) {
      const idx = stack.indexOf(node);
      if (idx >= 0) {
        const cycle = [...stack.slice(idx), node];
        // Canonicalize so [a,b,a] and [b,a,b] dedupe to one entry
        const signature = canonicalCycleSignature(cycle.slice(0, -1));
        if (!cycleSignatures.has(signature)) {
          cycleSignatures.add(signature);
          package_cycles.push({ cycle, length: cycle.length - 1 });
        }
      }
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    inStack.add(node);
    stack.push(node);
    for (const next of adj.get(node) ?? []) dfs(next);
    stack.pop();
    inStack.delete(node);
  }

  for (const node of adj.keys()) dfs(node);
  return { package_cycles, unresolved };
}

function canonicalCycleSignature(nodes: string[]): string {
  if (nodes.length === 0) return "";
  let minIdx = 0;
  for (let i = 1; i < nodes.length; i++) {
    if (nodes[i]! < nodes[minIdx]!) minIdx = i;
  }
  return [...nodes.slice(minIdx), ...nodes.slice(0, minIdx)].join(">");
}

// Export shared utilities for impact-tools and testing
export { buildAdjacencyIndex, extractCallSites, buildCallTree, nativeCallTreeFrom, stripSource, isTestFile, classifyRole };

/**
 * `callNeighbours` over the Rust graph with no index in memory: dedupe by id in list order, the first
 * `limit` of each, then one store read for exactly those symbols. `null` → the TypeScript path.
 */
async function nativeNeighbours(
  repo: string,
  symbolIds: readonly string[],
  limit: number,
): Promise<Map<string, { callers: CodeSymbol[]; callees: CodeSymbol[]; callersTotal: number; calleesTotal: number }> | null> {
  await getIndexSummary(repo); // the freshness check getCodeIndex would have run
  const graph = await nativeGraphFor(repo, true, false);
  if (!graph) return null;
  try {
    return await nativeNeighboursFrom(graph, symbolIds, limit);
  } catch {
    return null;
  }
}

async function nativeNeighboursFrom(
  graph: NativeCallGraphHandle,
  symbolIds: readonly string[],
  limit: number,
): Promise<Map<string, { callers: CodeSymbol[]; callees: CodeSymbol[]; callersTotal: number; calleesTotal: number }>> {
  const pick = (positions: Uint32Array | null): { kept: number[]; total: number } => {
    if (!positions || positions.length === 0) return { kept: [], total: 0 };
    const ids = graph.idsAt(positions);
    const seen = new Set<string>();
    const unique: number[] = [];
    for (let i = 0; i < positions.length; i++) {
      if (seen.has(ids[i]!)) continue;
      seen.add(ids[i]!);
      unique.push(positions[i]!);
    }
    return { kept: unique.slice(0, limit), total: unique.length };
  };
  const plan = symbolIds.map((id) => ({ id, callers: pick(graph.callers(id)), callees: pick(graph.callees(id)) }));
  const wanted = plan.flatMap((p) => [...p.callers.kept, ...p.callees.kept]);
  const fetched = await graphSymbolsAt(graph, wanted, false);
  let cursor = 0;
  const take = (n: number): CodeSymbol[] => fetched.slice(cursor, (cursor += n)).map(stripSource);
  const out = new Map<string, { callers: CodeSymbol[]; callees: CodeSymbol[]; callersTotal: number; calleesTotal: number }>();
  for (const p of plan) {
    out.set(p.id, {
      callers: take(p.callers.kept.length),
      callees: take(p.callees.kept.length),
      callersTotal: p.callers.total,
      calleesTotal: p.callees.total,
    });
  }
  return out;
}

/**
 * `classifySymbolRoles` over the Rust graph: the callable symbols streamed in index order without
 * source, their degrees read off the graph in batches. `null` → the TypeScript path.
 */
async function nativeSymbolRoles(
  repo: string,
  skipTests: boolean,
  options: { file_pattern?: string | undefined; top_n?: number | undefined } | undefined,
): Promise<SymbolRoleInfo[] | null> {
  await getIndexSummary(repo); // the freshness check getCodeIndex would have run
  const graph = await nativeGraphFor(repo, skipTests, false);
  if (!graph) return null;
  const results: SymbolRoleInfo[] = [];
  try {
  await streamRepoSymbols(repo, { withSource: false, kinds: [...CALLABLE_KINDS] }, (batch) => {
    const kept = batch.filter((sym) =>
      !(skipTests && isTestFile(sym.file)) && !(options?.file_pattern && !sym.file.includes(options.file_pattern)));
    if (kept.length === 0) return;
    const degrees = graph.degrees(kept.map((s) => s.id));
    kept.forEach((sym, i) => {
      const callerCount = degrees[i * 2]!;
      const calleeCount = degrees[i * 2 + 1]!;
      results.push({
        id: sym.id,
        name: sym.name,
        kind: sym.kind,
        file: sym.file,
        role: classifyRole(callerCount, calleeCount),
        callers: callerCount,
        callees: calleeCount,
      });
    });
  }, { skipFreshness: true });
  } catch {
    return null; // released under us — the TypeScript path answers
  }
  results.sort((a, b) => (b.callers + b.callees) - (a.callers + a.callees));
  return results.slice(0, options?.top_n ?? 100);
}

/**
 * Adjacency per loaded symbol array. Building it scans the source of every symbol, which is the
 * whole cost of trace_call_chain; `explore` asks for neighbours on every call, so it must not pay
 * that per call. Keyed by the index's symbols array: a re-index replaces the array, so a stale
 * entry becomes unreachable and is collected instead of being served.
 */
const neighbourAdjacency = new WeakMap<CodeSymbol[], AdjacencyIndex>();

/** Direct callers and callees (depth 1, tests excluded) for each requested symbol id. */
export async function callNeighbours(
  repo: string,
  symbolIds: readonly string[],
  limit = 8,
): Promise<Map<string, { callers: CodeSymbol[]; callees: CodeSymbol[]; callersTotal: number; calleesTotal: number }>> {
  const out = new Map<string, { callers: CodeSymbol[]; callees: CodeSymbol[]; callersTotal: number; calleesTotal: number }>();
  if (symbolIds.length === 0) return out;
  const native = await nativeNeighbours(repo, symbolIds, limit);
  if (native) return native;
  const index = await getCodeIndex(repo);
  if (!index) throw new Error(`Repository not found: ${repo}`);
  let adjacency = neighbourAdjacency.get(index.symbols);
  if (!adjacency) {
    adjacency = await adjacencyFor(repo, index.symbols, true, false);
    neighbourAdjacency.set(index.symbols, adjacency);
  }
  const dedupe = (list: CodeSymbol[]): CodeSymbol[] => {
    const seen = new Set<string>();
    return list.filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)));
  };
  for (const id of symbolIds) {
    const callers = dedupe(adjacency.callers.get(id) ?? []);
    const callees = dedupe(adjacency.callees.get(id) ?? []);
    out.set(id, {
      callers: callers.slice(0, limit).map(stripSource),
      callees: callees.slice(0, limit).map(stripSource),
      callersTotal: callers.length,
      calleesTotal: callees.length,
    });
  }
  return out;
}
