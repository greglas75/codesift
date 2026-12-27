import { asRouteIndex, type RouteIndex, type RouteIndexInput } from "./route-index.js";
import { stripSource } from "../graph-tools.js";
import { matchPath } from "../route-shared.js";
import { readIndexedFiles } from "./file-sources.js";
import type { RouteHandler } from "./types.js";
import { maskKotlinSource } from "./kotlin-source.js";

const MAPPINGS = [
  { annotation: "GetMapping", method: "GET" },
  { annotation: "PostMapping", method: "POST" },
  { annotation: "PutMapping", method: "PUT" },
  { annotation: "DeleteMapping", method: "DELETE" },
  { annotation: "PatchMapping", method: "PATCH" },
];

interface SpringScanContext {
  index: RouteIndex;
  file: string;
  source: string;
  classPrefix: string;
  code: string;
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

function functionAfterMapping(code: string, start: number): string | undefined {
  const annotation = /^\s*@[\w.]+\s*/;
  const modifier = /^\s*(?:public|private|protected|internal|open|final|abstract|override|suspend|inline|tailrec|operator|infix|external)\b/;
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
    return /^\s*fun\s+(\w+)/.exec(rest)?.[1];
  }
  return undefined;
}

async function scanMapping(
  context: SpringScanContext,
  mapping: typeof MAPPINGS[number],
): Promise<RouteHandler[]> {
  const { index, file, source, code, classPrefix, searchPath } = context;
  // A quoted path (positional, `value =` or `path =`), or no arguments at all — the latter maps the
  // class prefix itself. Other argument forms are not guessed at.
  const pattern = new RegExp(
    `@${mapping.annotation}\\b(?:\\s*\\(\\s*(?:(?:value|path)\\s*=\\s*)?["']([^"']*)["']|\\s*\\(\\s*\\)|(?!\\s*\\())`,
    "g",
  );
  const handlers: RouteHandler[] = [];
  for (const match of source.matchAll(pattern)) {
    const fullPath = `${classPrefix}/${match[1] ?? ""}`.replace(/\/+/g, "/");
    if (!matchPath(fullPath, searchPath)) continue;

    if (code[match.index] !== "@") continue;
    let cursor = match.index + mapping.annotation.length + 1;
    while (/\s/.test(code[cursor] ?? "")) cursor++;
    if (code[cursor] === "(") cursor = afterAnnotationArguments(code, cursor);
    const functionName = functionAfterMapping(code, cursor);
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

  // `.exec(source)` took the FIRST @RequestMapping anywhere in the file. A method-level mapping
  // declared above the class annotation therefore became the prefix for every route in it. Anchor
  // on the one that actually precedes the class declaration.
  const code = maskKotlinSource(source);
  const classPrefix = [...source.matchAll(/@RequestMapping\s*\(\s*(?:(?:value|path)\s*=\s*)?["']([^"']*)["'](?=[\s\S]{0,400}?\bclass\b)/g)]
    .find((match) => code[match.index] === "@")?.[1] ?? "";
  const context = { index, file, source, code, classPrefix, searchPath };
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
