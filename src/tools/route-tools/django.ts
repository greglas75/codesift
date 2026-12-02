import { detectSrcLayout, resolvePythonImport } from "../../utils/python-import-resolver.js";
import { stripSource } from "../graph-tools.js";
import { type IndexedFileSource, readIndexedFiles } from "./file-sources.js";
import { asRouteIndex, type RouteIndex, type RouteIndexInput } from "./route-index.js";
import type { RouteHandler } from "./types.js";

interface ImportBinding {
  module: string;
  level: number;
}

interface DjangoRoute {
  regex: boolean;
  pattern: string;
  view: string;
  includeFile: string | null;
}

type ResolveModule = (module: string, level?: number) => string | null;

function withoutComments(source: string): string {
  // Preserve string contents (including regex '#' literals); exclude Python line comments.
  return source.replace(/("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|#[^\n]*/g,
    (_match, quoted: string | undefined) => quoted ?? "");
}

function importBindings(source: string): Map<string, ImportBinding> {
  const bindings = new Map<string, ImportBinding>();
  const imports = /^\s*(?:from\s+(\.*)([\w.]*)\s+)?import\s+(\([^)]*\)|[^\n#]+)/gm;
  for (const [, dots, module, targets] of source.matchAll(imports)) {
    for (const target of (targets ?? "").replace(/^\(|\)$/g, "").split(",")) {
      const match = /^\s*([\w.]+)(?:\s+as\s+(\w+))?\s*$/.exec(target);
      if (!match?.[1]) continue;
      const name = match[1];
      const alias = match[2];
      const local = alias ?? name.split(".")[0]!;
      // An unaliased 'import a.b' binds a, while 'from a import b' binds b.
      const imported = module !== undefined
        ? [module, name].filter(Boolean).join(".")
        : alias ? name : local;
      bindings.set(local, { module: imported, level: dots?.length ?? 0 });
    }
  }
  return bindings;
}

function resolveReference(
  reference: string,
  bindings: Map<string, ImportBinding>,
  resolve: ResolveModule,
): string | null {
  const [first, ...rest] = reference.split(".");
  const binding = bindings.get(first ?? "");
  return binding
    ? resolve([binding.module, ...rest].join("."), binding.level)
    : resolve(reference);
}

function parseRoutes(
  source: string, bindings: Map<string, ImportBinding>, resolve: ResolveModule,
): DjangoRoute[] {
  const routes: DjangoRoute[] = [];
  const declarations = /\b(path|re_path)\s*\(\s*[rR]?(['"])((?:\\.|(?!\2)[^\\])*)\2\s*,\s*([\w.]+)(?:\s*\(\s*\(?\s*(?:(['"])([\w.]+)\5|([\w.]+)))?/g;
  for (const [, kind, , pattern, view, , includeModule, includeRef] of source.matchAll(declarations)) {
    if (pattern === undefined || !view) continue;
    const include = view === "include" || bindings.get(view)?.module === "django.urls.include";
    const includeFile = include
      ? includeModule ? resolve(includeModule) : includeRef ? resolveReference(includeRef, bindings, resolve) : null
      : null;
    if (include && !includeFile) continue;
    routes.push({ regex: kind === "re_path", pattern, view, includeFile });
  }
  return routes;
}

const CONVERTERS: Record<string, string> = {
  str: "[^/]+", int: "[0-9]+", slug: "[-a-zA-Z0-9_]+",
  uuid: "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", path: ".+",
};

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function literalPattern(pattern: string): string {
  let result = "";
  let offset = 0;
  for (const match of pattern.matchAll(/<(?:(\w+):)?\w+>/g)) {
    result += escapeRegex(pattern.slice(offset, match.index));
    const converter = match[1] ?? "str";
    result += Object.hasOwn(CONVERTERS, converter) ? CONVERTERS[converter] : CONVERTERS.str;
    offset = match.index + match[0].length;
  }
  return result + escapeRegex(pattern.slice(offset));
}

/** Consume exactly the prefix Django's resolver consumes; child patterns match the remainder. */
function matchRoute(route: DjangoRoute, remaining: string): string | null {
  try {
    const pattern = route.regex
      ? route.pattern.replace(/\(\?P</g, "(?<").replace(/\\A/g, "^").replace(/\\Z/g, "$")
      : `^${literalPattern(route.pattern)}${route.includeFile ? "" : "$"}`;
    const fullMatch = route.regex && !route.includeFile && route.pattern.endsWith("$");
    const match = new RegExp(fullMatch ? `^(?:${pattern})$` : pattern).exec(remaining);
    return match ? remaining.slice(match.index + match[0].length) : null;
  } catch {
    // Python-only or malformed regex syntax cannot be matched by JavaScript.
    return null;
  }
}

async function resolveView(
  index: RouteIndex, urlFile: string, view: string,
  bindings: Map<string, ImportBinding>, resolve: ResolveModule,
): Promise<RouteHandler> {
  const parts = view.split(".");
  if (parts.at(-1) === "as_view") parts.pop();
  let name = parts.pop() ?? view;
  let file: string | null;
  if (parts.length) {
    file = resolveReference(parts.join("."), bindings, resolve);
  } else {
    const binding = bindings.get(name);
    if (binding) {
      const moduleParts = binding.module.split(".");
      name = moduleParts.pop() ?? name;
      file = resolve(moduleParts.join("."), binding.level);
    } else {
      file = urlFile;
    }
  }
  const [symbol] = file ? await index.find({ file, name, withSource: false, limit: 1 }) : [];
  const targetFile = file ?? urlFile;
  return {
    symbol: symbol ? stripSource(symbol) : {
      id: `${targetFile}:${name}`, name, kind: "function", file: targetFile,
      start_line: 1, end_line: 1,
    } as ReturnType<typeof stripSource>,
    file: symbol?.file ?? targetFile,
    framework: "django",
  };
}

interface UrlConf {
  routes: DjangoRoute[];
  bindings: Map<string, ImportBinding>;
  resolve: ResolveModule;
}

/** Find static Django URL declarations and follow include chains from their roots. */
export async function findDjangoHandlers(input: RouteIndexInput, searchPath: string): Promise<RouteHandler[]> {
  const index = asRouteIndex(input);
  const files = new Set(index.files.map((file) => file.path));
  const layout = detectSrcLayout([...files]);
  const configs = new Map<string, UrlConf>();
  const children = new Set<string>();

  function load(file: IndexedFileSource): void {
    if (configs.has(file.path)) return;
    const resolve: ResolveModule = (module, level = 0) =>
      resolvePythonImport({ module, level }, file.path, files, layout);
    const source = withoutComments(file.source);
    const bindings = importBindings(source);
    const routes = parseRoutes(source, bindings, resolve);
    configs.set(file.path, { routes, bindings, resolve });
    for (const route of routes) {
      if (route.includeFile) children.add(route.includeFile);
    }
  }

  for (const file of await readIndexedFiles(index, (path) => path.endsWith("urls.py"))) load(file);
  // Static includes can reference arbitrary Python module names, not only urls.py.
  const attempted = new Set(configs.keys());
  while (true) {
    const pending = new Set([...children].filter((child) => !attempted.has(child)));
    if (!pending.size) break;
    for (const child of pending) attempted.add(child);
    for (const file of await readIndexedFiles(index, (path) => pending.has(path))) load(file);
  }

  const handlers: RouteHandler[] = [];
  async function visit(file: string, remaining: string, ancestors: Set<string>): Promise<void> {
    const config = configs.get(file);
    if (!config || ancestors.has(file)) return;
    const nextAncestors = new Set(ancestors).add(file);
    for (const route of config.routes) {
      const rest = matchRoute(route, remaining);
      if (rest === null) continue;
      if (route.includeFile) {
        await visit(route.includeFile, rest, nextAncestors);
      } else {
        handlers.push(await resolveView(index, file, route.view, config.bindings, config.resolve));
      }
    }
  }
  for (const file of configs.keys()) {
    if (!children.has(file)) await visit(file, searchPath.replace(/^\//, ""), new Set());
  }
  return handlers;
}
