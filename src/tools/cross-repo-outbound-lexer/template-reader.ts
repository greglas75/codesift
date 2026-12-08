import type { LexerContext } from "./context.js";

export function readTemplateContent(context: LexerContext): string {
  const start = context.index;
  const end = scanTemplate(context, [0]);
  return context.source.slice(start, end);
}

/** Skip an interpolation starting immediately after its opening `${`. */
export function skipTemplateInterpolation(context: LexerContext): void {
  scanTemplate(context, [1]);
}

/** A zero frame is template text. A positive frame is interpolation brace depth. */
function scanTemplate(context: LexerContext, frames: number[]): number {
  while (context.index < context.length) {
    const char = context.current();
    const top = frames.length - 1;
    const depth = frames[top]!;
    if (depth === 0) {
      if (char === "\\") {
        advance(context);
      } else if (char === "$" && context.peek() === "{") {
        frames.push(1);
        context.index += 2;
        continue;
      } else if (char === "`") {
        frames.pop();
        if (frames.length === 0) return context.index++;
      }
    } else if (char === "`") {
      frames.push(0);
    } else if (char === "{") {
      frames[top] = depth + 1;
    } else if (char === "}") {
      if (depth === 1) {
        frames.pop();
        if (frames.length === 0) return context.index++;
      } else {
        frames[top] = depth - 1;
      }
    } else if (char === '"' || char === "'") {
      skipExpressionString(context, char);
      continue;
    }
    if (context.index < context.length) advance(context);
  }
  return context.index;
}

function advance(context: LexerContext): void {
  if (context.current() === "\n") context.line++;
  context.index++;
}

function skipExpressionString(context: LexerContext, quote: string): void {
  context.index++;
  while (context.index < context.length) {
    const char = context.current();
    advance(context);
    if (char === quote) return;
    if (char === "\\" && context.index < context.length) advance(context);
  }
}
