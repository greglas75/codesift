import { LexerContext } from "./context.js";
import { peekNextCodeToken, tryReadUrlArgument } from "./literal-readers.js";
import type { LexerOutboundCall, OutboundCallee } from "./types.js";

const HTTP_METHODS = ["delete", "patch", "post", "put", "get"] as const;

export function isIdentifierCharacter(char: string): boolean {
  return /[a-zA-Z0-9_$]/.test(char);
}

function emitThrough(context: LexerContext, end: number): void {
  while (context.index < end) {
    if (context.current() === "\n") context.line++;
    context.emit();
  }
}

function detectMethod(context: LexerContext): string | null {
  for (const method of HTTP_METHODS) {
    const candidate = context.source.slice(context.index, context.index + method.length);
    const after = context.source[context.index + method.length] ?? "";
    if (candidate.toLowerCase() === method && !isIdentifierCharacter(after)) return method;
  }
  return null;
}

function readCall(
  context: LexerContext,
  callee: OutboundCallee,
  line: number,
  method?: string,
): LexerOutboundCall | null {
  const openingParen = context.skipWhitespace();
  if (context.source[openingParen] !== "(") return null;
  emitThrough(context, openingParen);
  context.emit("(");
  context.parenDepth++;
  const urlLiteral = tryReadUrlArgument(context);
  if (!urlLiteral) return null;
  const urlEnd = context.index;
  const call: LexerOutboundCall = {
    callee,
    ...(method ? { method } : {}),
    urlLiteral,
    urlEnd,
    nextCodeToken: peekNextCodeToken(context),
    argumentsEnd: null,
    line,
  };
  context.openCalls.push({ depth: context.parenDepth, call });
  return call;
}

/** `fetch(url)` and `ky(url)`: the verb, if any, is in the options argument. */
function detectBareCall(context: LexerContext, callee: "fetch" | "ky"): LexerOutboundCall | undefined {
  const start = context.index;
  const end = start + callee.length;
  if (context.source.slice(start, end) !== callee) return undefined;
  if (start > 0 && isIdentifierCharacter(context.source[start - 1]!)) return undefined;
  // `ky` is short enough to be somebody's method name; `window.fetch(…)` stays a call.
  if (callee === "ky" && /\.\s*$/.test(context.source.slice(Math.max(0, start - 80), start))) return undefined;
  if (context.source[context.skipWhitespace(end)] !== "(") return undefined;
  const line = context.line;
  emitThrough(context, end);
  return readCall(context, callee, line) ?? undefined;
}

function detectMethodCall(
  context: LexerContext,
  callee: "axios" | "got" | "ky",
): LexerOutboundCall | undefined {
  const start = context.index;
  const nameLength = callee.length;
  if (context.source.slice(start, start + nameLength) !== callee) return undefined;
  if (start > 0 && isIdentifierCharacter(context.source[start - 1]!)) return undefined;
  if (callee !== "axios" && isIdentifierCharacter(context.source[start + nameLength] ?? "")) return undefined;
  const line = context.line;
  emitThrough(context, start + nameLength);
  const dot = callee !== "axios" ? context.skipWhitespace() : context.index;
  if (context.source[dot] !== ".") return undefined;
  emitThrough(context, dot);
  context.emit(".");
  const method = detectMethod(context);
  if (!method) return undefined;
  emitThrough(context, context.index + method.length);
  return readCall(context, callee, line, method.toUpperCase()) ?? undefined;
}

export function detectOutboundCall(context: LexerContext): LexerOutboundCall | undefined {
  return detectBareCall(context, "fetch")
    ?? detectBareCall(context, "ky")
    ?? detectMethodCall(context, "axios")
    ?? detectMethodCall(context, "got")
    ?? detectMethodCall(context, "ky");
}
