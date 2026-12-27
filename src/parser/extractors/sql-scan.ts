/**
 * Visit every character of `source` from `start` that is outside a quoted span
 * ('…', "…", `…`, with doubled-quote escaping) — and, when `lineComments` is set,
 * outside `--` comments. The quote characters and the comment text, including its
 * closing newline, are not visited. Returns the index at which `visit` returned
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
    } else if (visit(ch, k)) {
      return k;
    }
  }
  return -1;
}
