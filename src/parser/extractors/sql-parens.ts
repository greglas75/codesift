import { scanSqlCode } from "./sql-scan.js";

export function sliceBalancedParens(source: string, openIdx: number): string | null {
  if (source[openIdx] !== "(") return null;
  let depth = 0;
  const close = scanSqlCode(source, openIdx, { lineComments: false }, (ch) => {
    if (ch === "(") depth++;
    else if (ch === ")") return --depth === 0;
    return false;
  });
  return close === -1 ? null : source.slice(openIdx + 1, close);
}

/** Split a string on commas at parens-depth 0, ignoring commas inside strings/parens. */
export function splitTopLevelCommas(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  scanSqlCode(body, 0, { lineComments: false }, (ch, k) => {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      out.push(body.slice(start, k));
      start = k + 1;
    }
  });
  if (start < body.length) out.push(body.slice(start));
  return out;
}
