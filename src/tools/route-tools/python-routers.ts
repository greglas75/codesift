import type { RouteIndex } from "./route-index.js";
import { readIndexedFiles } from "./file-sources.js";

export interface PythonRouter {
  framework: "flask" | "fastapi";
  /** The prefix given where the router is created; "" when none is given as a literal. */
  prefix: string;
}

interface RouterMount {
  position: number;
  /** The router or app the call is made on, as written: `app`, `self.app`. */
  parent: string;
  child: string;
  framework: PythonRouter["framework"];
  prefix: string | undefined;
}

/** A name an import brings in: `path` in module `module`, `level` dots up. */
interface ImportBinding {
  position: number;
  scopeEnd: number;
  name: string;
  level: number;
  module: string[];
  /** The name taken from the module; absent for `import module`. */
  member?: string;
}

interface PythonFile {
  routers: Map<string, PythonRouter>;
  mounts: RouterMount[];
  imports: ImportBinding[];
}

export interface PythonRouters {
  /** The router `name` means in `file`, with every path its routes are served under. */
  lookup(file: string, name: string): { framework: PythonRouter["framework"]; prefixes: string[] } | undefined;
}

const ROUTER_ASSIGNMENT =
  /^([ \t]*)(\w+)[ \t]*(?::[^=\n]+)?=[ \t]*(?:\w+\.)*(FastAPI|APIRouter|Flask|Blueprint)[ \t]*\(/gm;
const MOUNT_CALL = /(?<![\w.])([A-Za-z_][\w.]*)\.(include_router|register_blueprint|mount)[ \t]*\(/g;
const FROM_IMPORT = /^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]*(\([^()]*\)|(?:\\\r?\n|[^\n\\;(])+)/gm;
const MODULE_IMPORT = /^[ \t]*import[ \t]+([^\n;]+)/gm;
const ROUTING_HINT =
  /FastAPI|APIRouter|Flask|Blueprint|include_router|register_blueprint|@\w+\.(?:route|get|post|put|delete|patch|options|head)\b/;
const NO_ROUTERS: PythonFile = { routers: new Map(), mounts: [], imports: [] };
const READ_BATCH = 64;
const MAX_REEXPORTS = 8;

/**
 * The routers of a repository and how they are mounted into each other, across files. A prefix that is not a
 * literal (`prefix=settings.API`) counts as empty, so the route is still found by the rest of its path.
 */
export async function loadPythonRouters(index: RouteIndex, paths: readonly string[]): Promise<PythonRouters> {
  const files = new Map<string, PythonFile>();
  for (let start = 0; start < paths.length; start += READ_BATCH) {
    const batch = new Set(paths.slice(start, start + READ_BATCH));
    for (const { path, source } of await readIndexedFiles(index, (path) => batch.has(path))) {
      // Scanning costs far more than reading, and most files of a large repository have no part in routing.
      const relevant = path.endsWith("__init__.py") || ROUTING_HINT.test(source);
      files.set(path, relevant ? scanPythonFile(source) : NO_ROUTERS);
    }
  }

  const mounts = new Map<PythonRouter, Array<{ file: string; mount: RouterMount }>>();
  for (const [file, { mounts: calls }] of files) {
    for (const mount of calls) {
      const child = resolveRouter(files, file, mount.child, mount.position);
      if (!child) continue;
      const list = mounts.get(child);
      if (list) list.push({ file, mount });
      else mounts.set(child, [{ file, mount }]);
    }
  }

  const known = new Map<PythonRouter, string[]>();
  const prefixesOf = (router: PythonRouter): string[] => {
    const cached = known.get(router);
    if (cached) return cached;
    known.set(router, []); // a router mounted into itself adds nothing
    const prefixes = new Set((mounts.get(router) ?? []).flatMap(({ file, mount }) => {
      const parent = resolveRouter(files, file, mount.parent, mount.position);
      // Flask replaces the blueprint's own prefix with the one given at registration; FastAPI joins them.
      const own = mount.framework === "flask"
        ? mount.prefix ?? router.prefix
        : (mount.prefix ?? "") + router.prefix;
      return (parent ? prefixesOf(parent) : [""]).map((prefix) => prefix + own);
    }));
    const result = prefixes.size > 0 ? [...prefixes] : [router.prefix];
    known.set(router, result);
    return result;
  };

  return {
    lookup(file, name) {
      const router = resolveRouter(files, file, name, Infinity);
      return router && { framework: router.framework, prefixes: prefixesOf(router) };
    },
  };
}

/** The router an expression (`router`, `items.router`) names at a position in a file. */
function resolveRouter(
  files: ReadonlyMap<string, PythonFile>, file: string, expression: string, position: number, depth = 0,
): PythonRouter | undefined {
  const scanned = files.get(file);
  if (!scanned || depth > MAX_REEXPORTS) return undefined;
  const [head, ...rest] = expression.split(".");
  if (rest.length === 0 && scanned.routers.has(head!)) return scanned.routers.get(head!);

  // The nearest visible import above, as each function of an app factory may import its own `bp`.
  const named = scanned.imports.filter((binding) => binding.name === head);
  const binding = named.filter((it) => it.position < position && position <= it.scopeEnd).at(-1) ?? named[0];
  if (!binding) return undefined;
  if (rest.length === 0) {
    if (binding.member === undefined) return undefined;
    const target = findModule(files, file, binding.level, binding.module);
    return target === undefined ? undefined : resolveRouter(files, target, binding.member, Infinity, depth + 1);
  }
  const module = [...binding.module, ...(binding.member === undefined ? [] : [binding.member]), ...rest.slice(0, -1)];
  const target = findModule(files, file, binding.level, module);
  return target === undefined ? undefined : resolveRouter(files, target, rest.at(-1)!, Infinity, depth + 1);
}

function findModule(
  files: ReadonlyMap<string, PythonFile>, importer: string, level: number, module: readonly string[],
): string | undefined {
  const directory = importer.split("/").slice(0, -1);
  // An absolute import starts at the repository, at `src`, or at the importer's directory or one above it.
  const roots = level > 0
    ? level - 1 <= directory.length ? [directory.slice(0, directory.length - (level - 1))] : []
    : [[], ["src"], ...directory.map((_, i) => directory.slice(0, directory.length - i))];
  for (const root of roots) {
    const path = [...root, ...module].join("/");
    const found = [path === "" ? "__init__.py" : `${path}/__init__.py`, `${path}.py`].find((name) => files.has(name));
    if (found) return found;
  }
  return undefined;
}

function scanPythonFile(source: string): PythonFile {
  const { text, code } = maskPython(source);
  return { routers: findRouters(text, code), mounts: findMounts(text, code), imports: findImports(code) };
}

/** The routers a file creates. A name assigned twice keeps its module-level router, else the first one. */
function findRouters(text: string, code: string): Map<string, PythonRouter> {
  const routers = new Map<string, PythonRouter>();
  const moduleLevel = new Set<string>();
  for (const match of code.matchAll(ROUTER_ASSIGNMENT)) {
    const [, indent, name, factory] = match;
    if (routers.has(name!) && (indent || moduleLevel.has(name!))) continue;
    if (!indent) moduleLevel.add(name!);
    const framework = factory === "Flask" || factory === "Blueprint" ? "flask" : "fastapi";
    const args = callArguments(text, code, match.index + match[0].length);
    routers.set(name!, { framework, prefix: readPrefix(args, framework) ?? "" });
  }
  return routers;
}

function findMounts(text: string, code: string): RouterMount[] {
  const mounts: RouterMount[] = [];
  for (const match of code.matchAll(MOUNT_CALL)) {
    const [, parent, method] = match;
    const args = callArguments(text, code, match.index + match[0].length);
    const framework = method === "register_blueprint" ? "flask" : "fastapi";
    const child = method === "mount"
      ? readKeyword(args, "app") ?? args[1]
      : readKeyword(args, method === "include_router" ? "router" : "blueprint") ?? args[0];
    if (!child || !/^[A-Za-z_][\w.]*$/.test(child)) continue;
    const prefix = method === "mount"
      ? readPath(readKeyword(args, "path") ?? args[0])
      : readPrefix(args, framework);
    mounts.push({ position: match.index, parent: parent!, child, framework, prefix });
  }
  return mounts;
}

/** An indented import is visible up to the next line that starts at the margin. */
function scopeOf(code: string, match: RegExpExecArray): Pick<ImportBinding, "position" | "scopeEnd"> {
  const position = match.index;
  if (!/^[ \t]/.test(match[0])) return { position, scopeEnd: Infinity };
  const margin = /\n[^\s)]/g;
  margin.lastIndex = position + match[0].length;
  return { position, scopeEnd: margin.exec(code)?.index ?? code.length };
}

function findImports(code: string): ImportBinding[] {
  const bindings: ImportBinding[] = [];
  for (const match of code.matchAll(FROM_IMPORT)) {
    const level = match[1]!.search(/[^.]|$/);
    const module = match[1]!.slice(level).split(".").filter(Boolean);
    for (const item of match[2]!.replace(/[()\\]/g, " ").split(",")) {
      const [, member, alias] = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(item) ?? [];
      if (member) bindings.push({ ...scopeOf(code, match), name: alias ?? member, level, module, member });
    }
  }
  for (const match of code.matchAll(MODULE_IMPORT)) {
    for (const item of match[1]!.split(",")) {
      const [, path, alias] = /^\s*([\w.]+)(?:\s+as\s+(\w+))?\s*$/.exec(item) ?? [];
      if (!path) continue;
      const module = path.split(".");
      // `import a.b` binds only `a`; `import a.b as c` binds the module itself.
      bindings.push({ ...scopeOf(code, match), name: alias ?? module[0]!, level: 0, module: alias ? module : [module[0]!] });
    }
  }
  return bindings.sort((a, b) => a.position - b.position);
}

function readPrefix(args: readonly string[], framework: PythonRouter["framework"]): string | undefined {
  return readPath(readKeyword(args, framework === "flask" ? "url_prefix" : "prefix"));
}

function readKeyword(args: readonly string[], name: string): string | undefined {
  return args.map((arg) => /^(\w+)\s*=(?!=)\s*([\s\S]*)$/.exec(arg)).find((match) => match?.[1] === name)?.[2];
}

/** Undefined when no path is given, "" when it is not a literal. */
function readPath(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const literal = /^"([^"\\\n]*)"$/.exec(value)?.[1] ?? /^'([^'\\\n]*)'$/.exec(value)?.[1] ?? "";
  let end = literal.length;
  while (literal[end - 1] === "/") end--;
  return literal.slice(0, end);
}

/** The arguments of the call whose parenthesis opens just before `start`, without comments. */
function callArguments(text: string, code: string, start: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let from = start;
  let i = start;
  for (; i < code.length; i++) {
    const ch = code[i]!;
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch) && --depth < 0) break;
    else if (ch === "," && depth === 0) {
      args.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  args.push(text.slice(from, i).trim());
  return args;
}

/** The source with comments blanked (`text`), and with strings blanked as well (`code`); offsets are kept. */
function maskPython(source: string): { text: string; code: string } {
  let text = "";
  let code = "";
  let copied = 0;
  const token = /#|"""|'''|["']/g;
  for (let match = token.exec(source); match; match = token.exec(source)) {
    const start = match.index;
    const quote = match[0];
    let end = start + quote.length;
    if (quote === "#") {
      while (end < source.length && source[end] !== "\n") end++;
    } else {
      while (end < source.length && !source.startsWith(quote, end) && (quote.length === 3 || source[end] !== "\n")) {
        end += source[end] === "\\" ? 2 : 1;
      }
      end = Math.min(source.length, source.startsWith(quote, end) ? end + quote.length : end);
    }
    const plain = source.slice(copied, start);
    const blank = source.slice(start, end).replace(/[^\n]/g, " ");
    text += plain + (quote === "#" ? blank : source.slice(start, end));
    code += plain + blank;
    copied = end;
    token.lastIndex = end;
  }
  return { text: text + source.slice(copied), code: code + source.slice(copied) };
}
