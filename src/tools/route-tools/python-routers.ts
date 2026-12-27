export interface PythonRouter {
  framework: "flask" | "fastapi";
  /** Path every route of this router starts with; "" when none is given as a literal. */
  prefix: string;
}

const ROUTER_ASSIGNMENT =
  /^[ \t]*(\w+)[ \t]*(?::[^=\n]+)?=[ \t]*(?:\w+\.)*(FastAPI|APIRouter|Flask|Blueprint)[ \t]*\(/gm;

/** The routers a Python file creates, by variable name. */
export function findPythonRouters(source: string): Map<string, PythonRouter> {
  const routers = new Map<string, PythonRouter>();
  for (const match of source.matchAll(ROUTER_ASSIGNMENT)) {
    const factory = match[2]!;
    const framework = factory === "Flask" || factory === "Blueprint" ? "flask" : "fastapi";
    const keyword = framework === "flask" ? "url_prefix" : "prefix";
    const args = ownArguments(source, match.index + match[0].length);
    const prefix = new RegExp(`(?:^|,)\\s*${keyword}\\s*=\\s*(['"])(.*?)\\1`).exec(args)?.[2] ?? "";
    routers.set(match[1]!, { framework, prefix });
  }
  return routers;
}

/** The text of a call's own arguments: comments and the contents of nested brackets are left out. */
function ownArguments(source: string, start: number): string {
  let out = "";
  let depth = 0;
  for (let i = start; i < source.length; i++) {
    const ch = source[i]!;
    if (ch === "#") {
      while (i + 1 < source.length && source[i + 1] !== "\n") i++;
    } else if (ch === "'" || ch === '"') {
      const open = i++;
      while (i < source.length && source[i] !== ch) i += source[i] === "\\" ? 2 : 1;
      if (depth === 0) out += source.slice(open, i + 1);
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
