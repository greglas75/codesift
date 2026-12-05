import { getParser } from "../../parser/parser-manager.js";
import { stripSource } from "../graph-tools.js";
import { matchPath } from "../route-shared.js";
import { readIndexedFiles } from "./file-sources.js";
import { type LaravelRoute, readLaravelApiRegistrations, readLaravelDeclarations } from "./laravel-declarations.js";
import { asRouteIndex, type RouteIndex, type RouteIndexInput } from "./route-index.js";
import type { RouteHandler } from "./types.js";

async function findControllerMethod(index: RouteIndex, route: LaravelRoute) {
  const parts = route.controller.split("\\");
  const name = parts.pop() ?? "";
  const namespace = parts.join("\\");
  const classes = (await index.find({ name, kind: "class", withSource: false }))
    .filter((symbol) => symbol.file.endsWith(".php"));
  const namespaceIds = classes.flatMap((symbol) => symbol.parent ? [symbol.parent] : []);
  const namespaces = new Map(namespaceIds.length
    ? (await index.find({ ids: namespaceIds, kind: "namespace", withSource: false }))
      .map((symbol) => [symbol.id, symbol.name])
    : []);
  const inNamespace = (name: string) => classes.filter((symbol) => (namespaces.get(symbol.parent ?? "") ?? "") === name);
  const exact = inNamespace(namespace);
  // Older Laravel apps commonly register string targets under the default controller namespace.
  const legacy = !namespace && exact.length === 0 ? inNamespace("App\\Http\\Controllers") : [];
  const candidates = !namespace && exact.length === 0 ? (legacy.length ? legacy : classes) : exact;
  const [controller] = candidates;
  if (candidates.length !== 1 || !controller) return undefined;
  const [method] = await index.find({
    file: controller.file, name: route.action, kind: "method", parent: controller.id, withSource: false,
  });
  return method;
}

function matchesLaravelPath(pattern: string, path: string): boolean {
  let candidate = pattern;
  while (true) {
    if (matchPath(candidate, path)) return true;
    // Laravel permits an optional parameter at the end of a route.
    const omitted = candidate.replace(/(?:^|\/)\{[^/{}]+\?\}$/, "");
    if (omitted === candidate) return false;
    candidate = omitted;
  }
}

async function resolveRoute(index: RouteIndex, file: string, route: LaravelRoute): Promise<RouteHandler[]> {
  const controllerMethod = await findControllerMethod(index, route);
  const symbol: RouteHandler["symbol"] = controllerMethod ? stripSource(controllerMethod) : {
    id: `${index.repo}:${file}:${route.controller}::${route.action}:${route.line}`,
    repo: index.repo,
    name: route.action,
    kind: "method",
    file,
    start_line: route.line,
    end_line: route.line,
  };
  return route.verbs.map((method) => ({
    symbol,
    file: symbol.file,
    method,
    framework: "laravel",
    ...(route.middleware.length ? { middleware: route.middleware } : {}),
  }));
}

/** Find Laravel handlers from literal declarations in indexed route files. */
export async function findLaravelHandlers(input: RouteIndexInput, searchPath: string): Promise<RouteHandler[]> {
  const index = asRouteIndex(input);
  const files = await readIndexedFiles(index, (path) => /(?:^|\/)routes\/[^/]+\.php$/.test(path));
  if (!files.length) return [];
  const parser = await getParser("php");
  if (!parser) return [];

  const bootstrap = await readIndexedFiles(index, (path) => /(?:^|\/)bootstrap\/app\.php$/.test(path));
  const apiPrefixes = new Map<string, string>();
  for (const { path, source } of bootstrap) {
    const tree = parser.parse(source);
    if (!tree) continue;
    try {
      for (const registration of readLaravelApiRegistrations(tree.rootNode, path)) apiPrefixes.set(...registration);
    } finally {
      tree.delete();
    }
  }

  const handlers: RouteHandler[] = [];
  for (const { path, source } of files) {
    const tree = parser.parse(source);
    if (!tree) continue;
    let matches: LaravelRoute[];
    try {
      matches = readLaravelDeclarations(tree.rootNode, apiPrefixes.get(path))
        .filter((route) => matchesLaravelPath(route.path, searchPath)
          && !(route.shadowedBy && matchPath(route.shadowedBy, searchPath)));
    } finally {
      tree.delete();
    }
    for (const route of matches) handlers.push(...await resolveRoute(index, path, route));
  }
  return handlers;
}
