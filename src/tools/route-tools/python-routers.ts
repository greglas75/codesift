export interface PythonRouter {
  framework: "flask" | "fastapi";
  /** Path every route of this router starts with; "" when none is given as a literal. */
  prefix: string;
}

const ROUTER_ASSIGNMENT =
  /^([ \t]*)(\w+)[ \t]*(?::[^=\n]+)?=[ \t]*(?:\w+\.)*(FastAPI|APIRouter|Flask|Blueprint)[ \t]*\(/gm;

/**
 * The routers a Python file creates, by variable name. A name assigned twice keeps its module-level
 * router, else the first one. A prefix added where the router is mounted (`include_router`,
 * `register_blueprint`) or a router imported from another file is not resolved.
 */
export function findPythonRouters(source: string): Map<string, PythonRouter> {
  const routers = new Map<string, PythonRouter>();
  const moduleLevel = new Set<string>();
  for (const match of source.matchAll(ROUTER_ASSIGNMENT)) {
    const [, indent, name, factory] = match;
    if (routers.has(name!) && (indent || moduleLevel.has(name!))) continue;
    if (!indent) moduleLevel.add(name!);
    const framework = factory === "Flask" || factory === "Blueprint" ? "flask" : "fastapi";
    const keyword = framework === "flask" ? "url_prefix" : "prefix";
    const args = ownArguments(source, match.index + match[0].length);
    const prefix = new RegExp(`(?:^|,)\\s*${keyword}\\s*=\\s*(['"])(.*?)\\1`).exec(args)?.[2] ?? "";
    routers.set(name!, { framework, prefix: prefix.replace(/\/+$/, "") });
  }
  return routers;
}

/** The value of a keyword argument starts here, so a string in this place is kept. */
const PREFIX_VALUE = /(?:^|,)\s*(?:url_)?prefix\s*=\s*$/;

/** The text of a call's own arguments, without comments, nested brackets and strings other than a prefix. */
function ownArguments(source: string, start: number): string {
  let out = "";
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
    if (ch === "#") {
      while (i + 1 < source.length && source[i + 1] !== "\n") i++;
    } else if (ch === "'" || ch === '"') {
      const quote = source.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      const open = i + quote.length;
      i = open;
      while (i < source.length && !source.startsWith(quote, i)) i += source[i] === "\\" ? 2 : 1;
      if (depth === 0 && PREFIX_VALUE.test(out)) out += ch + source.slice(open, i) + ch;
      i += quote.length - 1;
    } else if ("([{".includes(ch)) {
      depth++;
    } else if (")]}".includes(ch)) {
      if (--depth < 0) break;
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}
