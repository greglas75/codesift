import type { CodeSymbol } from "../../types.js";
import { asRouteIndex, type RouteIndexInput } from "./route-index.js";
import { stripSource } from "../graph-tools.js";
import { matchPath } from "../route-shared.js";
import { readIndexedFiles } from "./file-sources.js";
import type { RouteHandler } from "./types.js";
import { maskKotlinSource } from "./kotlin-source.js";

const KTOR_METHODS = ["get", "post", "put", "delete", "patch", "head", "options"];

interface RouteScope {
  prefix: string;
  braceDepth: number;
}

interface ScopeState {
  prefixes: RouteScope[];
  braceDepth: number;
}

interface ScopeOpening {
  method: string;
  path: string;
}

function routeOpenings(source: string, code: string): Map<number, ScopeOpening> {
  const openings = new Map<number, ScopeOpening>();
  const pattern = new RegExp(`\\b(route|${KTOR_METHODS.join("|")})\\s*\\(\\s*["']([^"']+)["']\\s*\\)\\s*\\{`, "g");
  for (const match of source.matchAll(pattern)) {
    const opening = match.index + match[0].length - 1;
    if (code[match.index] === match[1]?.[0] && code[opening] === "{") {
      openings.set(opening, { method: match[1]!, path: match[2]! });
    }
  }
  return openings;
}

function closeScope(state: ScopeState): void {
  state.braceDepth--;
  while (state.prefixes.length && state.prefixes.at(-1)!.braceDepth >= state.braceDepth) {
    state.prefixes.pop();
  }
}

function ktorHandler(
  fileSymbols: CodeSymbol[],
  file: string,
  line: number,
  method: string,
  methodPath: string,
): RouteHandler {
  const symbol = fileSymbols.find(
    (candidate) => candidate.start_line <= line && candidate.end_line >= line,
  );
  return {
    symbol: symbol
      ? stripSource(symbol)
      : {
          id: `${file}:${method}:${methodPath}`,
          name: `${method} ${methodPath}`,
          kind: "function",
          file,
          start_line: line,
          end_line: line,
        } as ReturnType<typeof stripSource>,
    file,
    method: method.toUpperCase(),
    framework: "ktor",
  };
}

interface KtorMatch {
  line: number;
  method: string;
  path: string;
}

function scanKtorFile(source: string, searchPath: string): KtorMatch[] {
  if (!/\b(routing|route)\s*[({]/.test(source)) return [];

  const matches: KtorMatch[] = [];
  const state: ScopeState = { prefixes: [], braceDepth: 0 };
  const code = maskKotlinSource(source);
  const openings = routeOpenings(source, code);
  let line = 1;
  for (let offset = 0; offset < code.length; offset++) {
    const character = code[offset];
    if (character === "\n") line++;
    if (character === "}") closeScope(state);
    if (character !== "{") continue;
    const opening = openings.get(offset);
    if (opening?.method === "route") {
      state.prefixes.push({ prefix: opening.path, braceDepth: state.braceDepth });
    } else if (opening) {
      const prefix = state.prefixes.map((scope) => scope.prefix).join("/");
      const fullPath = `${prefix}/${opening.path}`.replace(/\/+/g, "/");
      if (matchPath(fullPath, searchPath)) matches.push({ line, ...opening });
    }
    state.braceDepth++;
  }
  return matches;
}

/** Find Ktor handlers in routing DSL blocks, including nested route prefixes. */
export async function findKtorHandlers(
  input: RouteIndexInput,
  searchPath: string,
): Promise<RouteHandler[]> {
  const index = asRouteIndex(input);
  const files = await readIndexedFiles(index, (path) => /\.kts?$/.test(path));
  const handlers: RouteHandler[] = [];
  for (const { path, source } of files) {
    const matches = scanKtorFile(source, searchPath);
    if (matches.length === 0) continue;
    // A file's symbols are read only when one of its routes matches.
    const fileSymbols = await index.inFiles([path], false);
    for (const match of matches) {
      handlers.push(ktorHandler(fileSymbols, path, match.line, match.method, match.path));
    }
  }
  return handlers;
}
