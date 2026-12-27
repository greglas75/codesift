/**
 * Visit every character of `source` from `start` that is outside a quoted span
 * ('…', "…", `…`, with doubled-quote escaping; $$…$$ and $tag$…$tag$), outside block
 * comments — and, when `lineComments` is set, outside `--` comments. The quote characters
 * and the comment text, including its closing newline, are not visited. Returns the index at which `visit` returned
 * true, or -1.
 */
export function scanSqlCode(
  source: string,
  start: number,
  { lineComments }: { lineComments: boolean },
  visit: (ch: string, index: number) => boolean | void,
): number {
  let quote = "";
  let inLineComment = false;
  let dollarEnd = -1;
  for (let k = start; k < source.length; k++) {
    const ch = source[k]!;
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
    } else if (quote) {
      if (ch !== quote) continue;
      if (source[k + 1] === quote) k++;
      else quote = "";
    } else if (lineComments && ch === "-" && source[k + 1] === "-") {
      inLineComment = true;
      k++;
    } else if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === "/" && source[k + 1] === "*") {
      const close = source.indexOf("*/", k + 2);
      if (close === -1) return -1;
      k = close + 1;
    } else if (ch === "$" && (dollarEnd = dollarQuoteEnd(source, k)) !== -1) {
      k = dollarEnd;
    } else if (visit(ch, k)) {
      return k;
    }
  }
  return -1;
}

/** Last index of the PostgreSQL dollar-quoted string opening at `at`, or -1 when none opens there. */
function dollarQuoteEnd(source: string, at: number): number {
  if (/[\w$]/.test(source[at - 1] ?? "")) return -1; // a$b$c is an identifier
  const delimiter = /\$(?:[A-Za-z_]\w*)?\$(?!\.)/y; // $schema$.table is a template placeholder
  delimiter.lastIndex = at;
  const tag = delimiter.exec(source)?.[0];
  if (!tag) return -1;
  const close = source.indexOf(tag, at + tag.length);
  return close === -1 ? -1 : close + tag.length - 1;
}
