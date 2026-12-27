import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getIndexSummary } from "../index-tools.js";
import type { NestToolError } from "../nest-tools.js";
import { stripCommentsAndStrings } from "../../utils/source-stripper.js";

/**
 * The SUMMARY — root and file list. Every nest-ext tool filters `files` by path and reads the
 * matches off disk; none of them reads a symbol, so materialising the whole index to hand them a
 * file list was pure cost (ADR-004 stage 2). The type has no `symbols` field at all, so a future
 * tool that needs symbols fails to compile instead of reading an empty array as "none".
 */
export type NestCodeIndex = NonNullable<Awaited<ReturnType<typeof getIndexSummary>>>;

export interface NestClassRange {
  name: string;
  start: number;
  bodyStart: number;
  end: number;
}

export interface NestDecoratorCall {
  start: number;
  end: number;
  args: string;
}

export interface NestMethodMatch {
  name: string;
  start: number;
}

export async function requireNestCodeIndex(repo: string): Promise<NestCodeIndex> {
  const index = await getIndexSummary(repo);
  if (!index) throw new Error(`Repository "${repo}" not found. Index it first with index_folder.`);
  return index;
}

export async function readNestSource(
  index: NestCodeIndex,
  file: string,
  errors: NestToolError[],
): Promise<string | undefined> {
  try {
    return await readFile(join(index.root, file), "utf-8");
  } catch (err) {
    errors.push({
      file,
      reason: `readFile failed: ${err instanceof Error ? err.message : String(err)}`,
    });
    return undefined;
  }
}

export function maskNestSource(source: string): string {
  return stripCommentsAndStrings(source);
}

export function findNestClassRanges(source: string): NestClassRange[] {
  const masked = maskNestSource(source);
  const ranges: NestClassRange[] = [];
  const classRe = /\bclass\s+(\w+)/g;
  let match: RegExpExecArray | null;
  while ((match = classRe.exec(masked)) !== null) {
    let angle = 0;
    let round = 0;
    let square = 0;
    let bodyStart = -1;
    for (let cursor = classRe.lastIndex; cursor < masked.length; cursor++) {
      const char = masked[cursor];
      if (char === "<") angle++;
      else if (char === ">" && angle > 0) angle--;
      else if (char === "(") round++;
      else if (char === ")" && round > 0) round--;
      else if (char === "[") square++;
      else if (char === "]" && square > 0) square--;
      else if (char === "{" && angle === 0 && round === 0 && square === 0) {
        bodyStart = cursor;
        break;
      }
    }
    if (bodyStart === -1) continue;
    let depth = 1;
    let cursor = bodyStart + 1;
    while (cursor < masked.length && depth > 0) {
      if (masked[cursor] === "{") depth++;
      else if (masked[cursor] === "}") depth--;
      cursor++;
    }
    if (depth !== 0) continue;
    ranges.push({
      name: match[1]!,
      start: match.index,
      bodyStart,
      end: cursor,
    });
  }
  return ranges;
}

/**
 * Offset of the first code after `position` that is not a decorator, on a MASKED source (comments
 * are blanks there, so they are skipped too). Undefined when a decorator's arguments never close.
 */
export function skipNestDecorators(masked: string, position: number): number | undefined {
  let cursor = position;
  const skipWhitespace = (): void => {
    while (cursor < masked.length && /\s/.test(masked[cursor]!)) cursor++;
  };

  skipWhitespace();
  while (masked[cursor] === "@") {
    cursor++;
    while (cursor < masked.length && /[\w$.]/.test(masked[cursor]!)) cursor++;
    skipWhitespace();
    if (masked[cursor] === "(") {
      let depth = 1;
      cursor++;
      while (cursor < masked.length && depth > 0) {
        if (masked[cursor] === "(") depth++;
        else if (masked[cursor] === ")") depth--;
        cursor++;
      }
      if (depth !== 0) return undefined;
    }
    skipWhitespace();
  }
  return cursor;
}

export function findNestMethodAfter(
  source: string,
  position: number,
): NestMethodMatch | undefined {
  const masked = maskNestSource(source);
  let cursor = skipNestDecorators(masked, position);
  if (cursor === undefined) return undefined;
  const skipWhitespace = (): void => {
    while (cursor! < masked.length && /\s/.test(masked[cursor!]!)) cursor!++;
  };

  const method = /^(?:(?:public|private|protected|static|abstract|readonly|override)\s+)*(?:async\s+)?(?:get\s+|set\s+)?(\w+)\s*/.exec(
    masked.slice(cursor),
  );
  if (!method) return undefined;
  const start = cursor;
  cursor += method[0].length;
  if (masked[cursor] === "<") {
    let depth = 1;
    for (cursor++; cursor < masked.length && depth > 0; cursor++) {
      if (masked[cursor] === "<") depth++;
      else if (masked[cursor] === ">" && masked[cursor - 1] !== "=") depth--;
    }
    skipWhitespace();
  }
  if (masked[cursor] !== "(") return undefined;
  return { name: method[1]!, start };
}

export function findNestDecoratorBlockStart(
  source: string,
  decoratorStart: number,
  lowerBound = 0,
): number {
  const masked = maskNestSource(source);
  let blockStart = decoratorStart;
  while (blockStart > lowerBound) {
    let cursor = blockStart - 1;
    while (cursor >= lowerBound && /\s/.test(masked[cursor]!)) cursor--;
    if (cursor < lowerBound || masked[cursor] !== ")") break;

    let depth = 1;
    cursor--;
    while (cursor >= lowerBound && depth > 0) {
      if (masked[cursor] === ")") depth++;
      else if (masked[cursor] === "(") depth--;
      cursor--;
    }
    if (depth !== 0) break;
    while (cursor >= lowerBound && /\s/.test(masked[cursor]!)) cursor--;
    while (cursor >= lowerBound && /[\w$.]/.test(masked[cursor]!)) cursor--;
    if (masked[cursor] !== "@") break;
    blockStart = cursor;
  }
  return blockStart;
}

export function findClassAtPosition(
  ranges: NestClassRange[],
  position: number,
): NestClassRange | undefined {
  return ranges.find((range) => position >= range.bodyStart && position < range.end);
}

export function findDecoratorCalls(source: string, decorator: string): NestDecoratorCall[] {
  const masked = maskNestSource(source);
  const calls: NestDecoratorCall[] = [];
  const decoratorRe = new RegExp(`@${decorator}\\s*\\(`, "g");
  let match: RegExpExecArray | null;
  while ((match = decoratorRe.exec(masked)) !== null) {
    const open = masked.indexOf("(", match.index);
    let depth = 1;
    let cursor = open + 1;
    while (cursor < masked.length && depth > 0) {
      if (masked[cursor] === "(") depth++;
      else if (masked[cursor] === ")") depth--;
      cursor++;
    }
    if (depth !== 0) continue;
    calls.push({
      start: match.index,
      end: cursor,
      args: source.slice(open + 1, cursor - 1).trim(),
    });
  }
  return calls;
}

export function findDecoratedClass(
  ranges: NestClassRange[],
  call: NestDecoratorCall,
): NestClassRange | undefined {
  return ranges.find((range) => range.start >= call.end);
}

export function isNodeModulesPath(path: string): boolean {
  return path.replace(/\\/g, "/").split("/").includes("node_modules");
}

export function firstNestDecoratorArgument(args: string): string {
  const masked = maskNestSource(args);
  let round = 0;
  let square = 0;
  let curly = 0;
  for (let index = 0; index < masked.length; index++) {
    switch (masked[index]) {
      case "(":
        round++;
        break;
      case ")":
        round--;
        break;
      case "[":
        square++;
        break;
      case "]":
        square--;
        break;
      case "{":
        curly++;
        break;
      case "}":
        curly--;
        break;
      case ",":
        if (round === 0 && square === 0 && curly === 0) {
          return args.slice(0, index).trim();
        }
        break;
    }
  }
  return args.trim();
}

export function splitTopLevelNestArguments(args: string): string[] {
  const masked = maskNestSource(args);
  const parts: string[] = [];
  let start = 0;
  let round = 0;
  let square = 0;
  let curly = 0;
  for (let index = 0; index < masked.length; index++) {
    switch (masked[index]) {
      case "(": round++; break;
      case ")": round--; break;
      case "[": square++; break;
      case "]": square--; break;
      case "{": curly++; break;
      case "}": curly--; break;
      case ",":
        if (round === 0 && square === 0 && curly === 0) {
          parts.push(args.slice(start, index).trim());
          start = index + 1;
        }
        break;
    }
  }
  parts.push(args.slice(start).trim());
  return parts.filter(Boolean);
}

export function stripLeadingNestComments(value: string): string {
  return value.replace(
    /^\s*(?:(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))\s*)*/,
    "",
  );
}

/** Source text of a top-level property of an object literal; nested objects and string contents are not searched. */
export function findNestObjectProperty(objectSource: string, property: string): string | undefined {
  const trimmed = stripLeadingNestComments(objectSource).trim();
  if (!trimmed.startsWith("{")) return undefined;
  const named = new RegExp(`^["']?${property}["']?\\s*:\\s*([\\s\\S]+)$`);
  for (const part of splitTopLevelNestArguments(trimmed.slice(1, trimmed.lastIndexOf("}")))) {
    const value = named.exec(stripLeadingNestComments(part))?.[1];
    if (value) return value;
  }
  return undefined;
}

/**
 * The paths of a routing decorator (`@Controller`, `@Get`): a literal, an array of them, `{ path }`, or a
 * constant from `source`. Undefined when it cannot be read — an empty path would name another route.
 */
export function readNestPaths(args: string, source: string): string[] | undefined {
  const value = stripLeadingNestComments(firstNestDecoratorArgument(args)).trim();
  if (value === "") return [""];
  const literal = readStringLiteral(value);
  if (literal !== undefined) return [literal];
  if (value.startsWith("[") && value.endsWith("]")) {
    const paths = splitTopLevelNestArguments(value.slice(1, -1)).map((item) => readNestPaths(item, source));
    return paths.includes(undefined) ? undefined : (paths as string[][]).flat();
  }
  if (value.startsWith("{")) {
    const path = findNestObjectProperty(value, "path");
    if (path !== undefined) return readNestPaths(path, source);
    return /\bpath\b|\.\.\./.test(maskNestSource(value)) ? undefined : [""]; // `{ path }`, `{ ...options }`
  }
  if (!/^[A-Za-z_$][\w$]*$/.test(value)) return undefined;
  const masked = maskNestSource(source);
  const declarations = [...source.matchAll(new RegExp(`\\bconst\\s+${value.replace(/\$/g, "\\$")}\\b[^\\n;]*`, "g"))]
    .filter((match) => masked.startsWith("const", match.index));
  const constant = declarations.length === 1 ? readConstantString(declarations[0]![0]) : undefined;
  return constant === undefined ? undefined : [constant];
}

function readStringLiteral(value: string): string | undefined {
  return /^(['"])((?:(?!\1)[^\\\n])*)\1$/.exec(value)?.[2] ?? /^`([^`$\\]*)`$/.exec(value)?.[1];
}

/** The string a `const X = "..."` declaration holds; undefined when it is computed. */
export function readConstantString(declaration: string): string | undefined {
  const value = /^[^=]*=\s*([\s\S]*)$/.exec(declaration)?.[1];
  return value && readStringLiteral(value.replace(/\s*\/\/.*$/, "").replace(/[\s;]*$/, "").replace(/\s+as\s+const$/, ""));
}

export function findTopLevelStringProperty(
  objectSource: string,
  property: string,
): string | undefined {
  const masked = maskNestSource(objectSource);
  let depth = 0;
  for (let index = 0; index < masked.length; index++) {
    if (masked[index] === "{") {
      depth++;
      continue;
    }
    if (masked[index] === "}") {
      depth--;
      continue;
    }
    if (depth !== 1 || !masked.startsWith(property, index)) continue;
    const before = masked[index - 1];
    const after = masked[index + property.length];
    if ((before && /[\w$]/.test(before)) || (after && /[\w$]/.test(after))) continue;
    let colon = index + property.length;
    while (colon < masked.length && /\s/.test(masked[colon]!)) colon++;
    if (masked[colon] !== ":") continue;
    const match = /^\s*['"`]([^'"`]+)['"`]/.exec(objectSource.slice(colon + 1));
    if (match) return match[1];
  }
  return undefined;
}
