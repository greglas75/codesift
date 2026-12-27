// A Kotlin string template contains a balanced expression that can in turn contain quoted strings.
// Skip that whole expression, not just to the next quote: literal braces must never affect scopes.
function skipInterpolation(source: string, start: number): number {
  let depth = 1;
  let cursor = start;
  while (cursor < source.length && depth > 0) {
    const end = skipToken(source, cursor);
    if (end !== cursor) {
      cursor = end;
      continue;
    }
    if (source[cursor] === "{") depth++;
    else if (source[cursor] === "}") depth--;
    cursor++;
  }
  return cursor;
}

function skipQuoted(source: string, start: number, delimiter: string): number {
  let cursor = start + delimiter.length;
  while (cursor < source.length) {
    if (source.startsWith(delimiter, cursor)) {
      // Extra trailing quotes are part of Kotlin's raw string content.
      if (delimiter === '"""') {
        while (source[cursor + delimiter.length] === '"') cursor++;
      }
      return cursor + delimiter.length;
    }
    if (delimiter !== '"""' && source[cursor] === "\\" && delimiter !== "`") cursor += 2;
    else if (delimiter.startsWith('"') && source.startsWith("${", cursor)) {
      cursor = skipInterpolation(source, cursor + 2);
    } else cursor++;
  }
  return source.length;
}

function skipBlockComment(source: string, start: number): number {
  let depth = 1;
  let cursor = start + 2;
  while (cursor < source.length && depth > 0) {
    if (source.startsWith("/*", cursor)) { depth++; cursor += 2; }
    else if (source.startsWith("*/", cursor)) { depth--; cursor += 2; }
    else cursor++;
  }
  return cursor;
}

function skipToken(source: string, start: number): number {
  if (source.startsWith("//", start)) {
    const end = source.indexOf("\n", start);
    return end === -1 ? source.length : end;
  }
  if (source.startsWith("/*", start)) return skipBlockComment(source, start);
  if (source.startsWith('"""', start)) return skipQuoted(source, start, '"""');
  const character = source[start];
  if (character === '"' || character === "'" || character === "`") {
    return skipQuoted(source, start, character);
  }
  return start;
}

/** Blank comments and literals, preserving UTF-16 offsets and line breaks. */
export function maskKotlinSource(source: string): string {
  return blankTokens(source, () => true);
}

/** Blank comments only: a path literal must stay readable beside a commented-out one. */
export function maskKotlinComments(source: string): string {
  return blankTokens(source, (start) => source[start] === "/");
}

function blankTokens(source: string, isBlanked: (start: number) => boolean): string {
  const parts: string[] = [];
  let copied = 0;
  for (let cursor = 0; cursor < source.length;) {
    const end = skipToken(source, cursor);
    if (end === cursor) { cursor++; continue; }
    if (!isBlanked(cursor)) { cursor = end; continue; }
    parts.push(source.slice(copied, cursor), source.slice(cursor, end).replace(/[^\n]/g, " "));
    copied = end;
    cursor = end;
  }
  parts.push(source.slice(copied));
  return parts.join("");
}
