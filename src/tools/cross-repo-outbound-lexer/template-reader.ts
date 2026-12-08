import { stepStripMachine } from "../../utils/source-stripper/machine.js";
import { createContext } from "../../utils/source-stripper/state.js";
import type { LexerContext } from "./context.js";

export function readTemplateContent(context: LexerContext): string {
  const start = context.index;
  const end = scanTemplate(context, false);
  return context.source.slice(start, end);
}

/** Skip an interpolation starting immediately after its opening `${`. */
export function skipTemplateInterpolation(context: LexerContext): void {
  scanTemplate(context, true);
}

function scanTemplate(context: LexerContext, interpolation: boolean): number {
  const scanner = createContext(context.source);
  scanner.i = context.index;
  if (interpolation) {
    scanner.braceDepth = 1;
    scanner.templateStack.push({ braceDepth: 1 });
  } else {
    scanner.state = "template";
  }

  const exitState = interpolation ? "template" : "code";
  let closed = false;
  while (scanner.i < context.length) {
    stepStripMachine(scanner, "template-boundary");
    if (scanner.state === exitState && scanner.templateStack.length === 0) {
      closed = true;
      break;
    }
  }
  while (context.index < scanner.i) {
    if (context.current() === "\n") context.line++;
    context.index++;
  }
  return closed ? scanner.i - 1 : scanner.i;
}
