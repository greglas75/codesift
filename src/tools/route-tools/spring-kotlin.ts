import { asRouteIndex, type RouteIndex, type RouteIndexInput } from "./route-index.js";
import { stripSource } from "../graph-tools.js";
import { matchPath } from "../route-shared.js";
import { readIndexedFiles } from "./file-sources.js";
import type { RouteHandler } from "./types.js";
import { maskKotlinComments, maskKotlinSource } from "./kotlin-source.js";

const MAPPINGS = [
  { annotation: "GetMapping", method: "GET" },
  { annotation: "PostMapping", method: "POST" },
  { annotation: "PutMapping", method: "PUT" },
  { annotation: "DeleteMapping", method: "DELETE" },
  { annotation: "PatchMapping", method: "PATCH" },
];

interface ControllerClass {
  start: number;
  bodyStart: number;
  end: number;
  prefix: string;
}

interface SpringScanContext {
  index: RouteIndex;
  file: string;
  /** The file without comments. */
  text: string;
  /** The file without comments and literals. */
  code: string;
  classes: ControllerClass[];
  searchPath: string;
}

function afterAnnotationArguments(code: string, start: number): number {
  let depth = 1;
  let cursor = start + 1;
  for (; cursor < code.length && depth > 0; cursor++) {
    if (code[cursor] === "(") depth++;
    else if (code[cursor] === ")") depth--;
  }
  return cursor;
}

/** Offset of the declaration keyword (`fun`, `class`) that the annotations at `start` belong to. */
function declarationAfter(code: string, start: number): number {
  const annotation = /^\s*@[\w.]+\s*/;
  const modifier = /^\s*(?:public|private|protected|internal|open|final|abstract|sealed|data|override|suspend|inline|tailrec|operator|infix|external)\b/;
  let cursor = start;
  while (cursor < code.length) {
    const rest = code.slice(cursor);
    const match = annotation.exec(rest);
    if (match) {
      cursor += match[0].length;
      if (code[cursor] === "(") cursor = afterAnnotationArguments(code, cursor);
      continue;
    }
    const mod = modifier.exec(rest);
    if (mod) { cursor += mod[0].length; continue; }
    return cursor + /^\s*/.exec(rest)![0].length;
  }
  return cursor;
}

function afterAnnotation(code: string, at: number, name: string): number {
  let cursor = at + name.length + 1;
  while (/\s/.test(code[cursor] ?? "")) cursor++;
  return code[cursor] === "(" ? afterAnnotationArguments(code, cursor) : cursor;
}

/** Every class with a body, in source order, with the path of its own @RequestMapping. */
function findControllerClasses(text: string, code: string): ControllerClass[] {
  const prefixes = new Map<number, string>();
  for (const match of text.matchAll(/@RequestMapping\s*\(\s*(?:(?:value|path)\s*=\s*)?["']([^"']*)["']/g)) {
    if (code[match.index] !== "@") continue;
    prefixes.set(declarationAfter(code, afterAnnotation(code, match.index, "RequestMapping")), match[1]!);
  }
  const classes: ControllerClass[] = [];
  for (const match of code.matchAll(/\bclass\s+\w+/g)) {
    let round = 0;
    let bodyStart = match.index + match[0].length;
    for (; bodyStart < code.length && (code[bodyStart] !== "{" || round > 0); bodyStart++) {
      if (code[bodyStart] === "(") round++;
      else if (code[bodyStart] === ")") round--;
    }
    let depth = 0;
    let end = bodyStart;
    for (; end < code.length; end++) {
      if (code[end] === "{") depth++;
      else if (code[end] === "}" && --depth === 0) break;
    }
    classes.push({ start: match.index, bodyStart, end, prefix: prefixes.get(match.index) ?? "" });
  }
  return classes;
}

async function scanMapping(
  context: SpringScanContext,
  mapping: typeof MAPPINGS[number],
): Promise<RouteHandler[]> {
  const { index, file, text, code, classes, searchPath } = context;
  // A quoted path (positional, `value =` or `path =`), or no arguments at all — the latter maps the
  // class prefix itself. Other argument forms are not guessed at.
  const pattern = new RegExp(
    `@${mapping.annotation}\\b(?:\\s*\\(\\s*(?:(?:value|path)\\s*=\\s*)?["']([^"']*)["']|\\s*\\(\\s*\\)|(?!\\s*\\())`,
    "g",
  );
  const handlers: RouteHandler[] = [];
  for (const match of text.matchAll(pattern)) {
    // The innermost class, which is the last one declared before the mapping.
    const classPrefix = classes.filter((c) => c.bodyStart < match.index && match.index < c.end).at(-1)?.prefix ?? "";
    const fullPath = `${classPrefix}/${match[1] ?? ""}`.replace(/\/+/g, "/");
    if (!matchPath(fullPath, searchPath)) continue;

    if (code[match.index] !== "@") continue;
    const declaration = declarationAfter(code, afterAnnotation(code, match.index, mapping.annotation));
    const functionName = /^fun\s+(\w+)/.exec(code.slice(declaration))?.[1];
    if (!functionName) continue;
    const [symbol] = await index.find({ file, name: functionName, withSource: false, limit: 1 });
    handlers.push({
      symbol: symbol
        ? stripSource(symbol)
        : {
            id: `${file}:${functionName}`,
            name: functionName,
            kind: "method",
            file,
            start_line: 1,
            end_line: 1,
          } as ReturnType<typeof stripSource>,
      file,
      method: mapping.method,
      framework: "spring-kotlin",
    });
  }
  return handlers;
}

async function scanSpringFile(
  index: RouteIndex,
  file: string,
  source: string,
  searchPath: string,
): Promise<RouteHandler[]> {
  if (!/@(?:RestController|Controller)\b/.test(source)) return [];

  const text = maskKotlinComments(source);
  const code = maskKotlinSource(source);
  const context = { index, file, text, code, classes: findControllerClasses(text, code), searchPath };
  const handlers: RouteHandler[] = [];
  for (const mapping of MAPPINGS) handlers.push(...await scanMapping(context, mapping));
  return handlers;
}

/** Find Spring Boot Kotlin handlers from controller mapping annotations. */
export async function findSpringBootKotlinHandlers(
  input: RouteIndexInput,
  searchPath: string,
): Promise<RouteHandler[]> {
  const index = asRouteIndex(input);
  const files = await readIndexedFiles(index, (path) => /\.kts?$/.test(path));
  const handlers: RouteHandler[] = [];
  for (const { path, source } of files) handlers.push(...await scanSpringFile(index, path, source, searchPath));
  return handlers;
}
