import { scanSqlCode } from "./sql-scan.js";

/** Scan source for next `;` outside strings/comments */
export function findSemicolonByte(source: string, startOffset: number): number {
  const semi = scanSqlCode(source, startOffset, { lineComments: true }, (ch) => ch === ";");
  return semi === -1 ? source.length - 1 : semi;
}

/** Scan source for matching closing paren outside strings/comments */
export function findClosingParenByte(source: string, startOffset: number): number {
  const openIdx = source.indexOf("(", startOffset);
  if (openIdx === -1) return findSemicolonByte(source, startOffset);

  let depth = 0;
  const close = scanSqlCode(source, openIdx, { lineComments: true }, (ch) => {
    if (ch === "(") depth++;
    else if (ch === ")") return --depth === 0;
    return false;
  });
  if (close === -1) return source.length - 1;
  const semi = source.indexOf(";", close);
  return semi !== -1 && semi - close < 200 ? semi : close;
}
