import { stripSource } from "../graph-tools.js";
import { matchPath } from "../route-shared.js";
import type { CodeSymbol } from "../../types.js";
import { loadPythonRouters, type PythonRouter, type PythonRouters } from "./python-routers.js";
import { asRouteIndex, type RouteIndexInput } from "./route-index.js";
import type { RouteHandler } from "./types.js";

function isPythonTestFile(path: string): boolean {
  const basename = path.split("/").pop() ?? path;
  if (basename === "conftest.py") return true;
  if (/^test_.*\.py$/.test(basename)) return true;
  if (/_test\.py$/.test(basename)) return true;
  if (/\/tests?\//.test(path)) return true;
  return false;
}

interface DecoratorRoute {
  /** The variable the decorator is called on: `router` in `@router.get("/x")`. */
  receiver: string;
  routePath: string;
  /** Written as `@x.get(...)`, which Flask and FastAPI share. */
  verb: boolean;
  handler: Pick<RouteHandler, "framework" | "method">;
}

type DecoratorParser = (decorator: string) => DecoratorRoute | null;

/**
 * Flask and FastAPI run side by side over the same index and both need every Python file's symbols;
 * one read per RouteIndex serves both.
 */
const pythonSymbolsByIndex = new WeakMap<object, Promise<CodeSymbol[]>>();
const pythonRoutersByIndex = new WeakMap<object, Promise<PythonRouters>>();

/** One load per RouteIndex; a failed one must not answer the next caller sharing it. */
function loadOnce<T>(cache: WeakMap<object, Promise<T>>, index: object, load: () => Promise<T>): Promise<T> {
  let loaded = cache.get(index);
  if (!loaded) {
    loaded = load();
    cache.set(index, loaded);
    loaded.catch(() => cache.delete(index));
  }
  return loaded;
}

async function findDecoratedPythonHandlers(
  input: RouteIndexInput,
  searchPath: string,
  parseDecorator: DecoratorParser,
): Promise<RouteHandler[]> {
  const index = asRouteIndex(input);
  const handlers: RouteHandler[] = [];
  const pythonFiles = index.files.filter(
    (file) => file.path.endsWith(".py") && !isPythonTestFile(file.path),
  );
  if (pythonFiles.length === 0) return handlers;

  // One read for every Python file's symbols (no source — decorators are not source), grouped back
  // by file so the walk keeps its order: files in index order, symbols in index order within each.
  const pythonPaths = pythonFiles.map((file) => file.path);
  const symbols = await loadOnce(pythonSymbolsByIndex, index, () => index.inFiles(pythonPaths, false));
  const byFile = new Map<string, Array<{ symbol: CodeSymbol; route: DecoratorRoute }>>();
  for (const symbol of symbols) {
    for (const decorator of symbol.decorators ?? []) {
      const route = parseDecorator(decorator);
      if (!route) continue;
      const list = byFile.get(symbol.file);
      if (list) list.push({ symbol, route });
      else byFile.set(symbol.file, [{ symbol, route }]);
    }
  }
  if (byFile.size === 0) return handlers;
  const routers = await loadOnce(pythonRoutersByIndex, index, () => loadPythonRouters(index, pythonPaths));

  for (const file of pythonFiles) {
    for (const { symbol, route } of byFile.get(file.path) ?? []) {
      const router = routers.lookup(file.path, route.receiver);
      // Flask has @app.get too, so both parsers match it. A router that cannot be found is FastAPI's.
      if (route.verb && (router?.framework ?? "fastapi") !== route.handler.framework) continue;
      const prefixes = router?.prefixes ?? [""];
      if (!prefixes.some((prefix) => matchPath(prefix + route.routePath, searchPath))) continue;
      handlers.push({
        symbol: stripSource(symbol),
        file: file.path,
        ...route.handler,
      });
    }
  }

  return handlers;
}

function parseVerbDecorator(framework: PythonRouter["framework"]): DecoratorParser {
  return (decorator) => {
    const match = /@(\w+)\.(get|post|put|delete|patch|options|head)\s*\(\s*(?:(?:path|rule)\s*=\s*)?['"]([^'"]*)['"]/.exec(decorator);
    return match && {
      receiver: match[1]!, routePath: match[3]!, verb: true,
      handler: { framework, method: match[2]!.toUpperCase() },
    };
  };
}

const parseFlaskVerb = parseVerbDecorator("flask");

/** Find Flask @app.route / @bp.route decorators and the verb shortcuts (@app.get). */
export function findFlaskHandlers(index: RouteIndexInput, searchPath: string): Promise<RouteHandler[]> {
  return findDecoratedPythonHandlers(index, searchPath, (decorator) => {
    const match = /@(\w+)\.route\s*\(\s*(?:rule\s*=\s*)?['"]([^'"]*)['"]/.exec(decorator);
    return match
      ? { receiver: match[1]!, routePath: match[2]!, verb: false, handler: { framework: "flask" } }
      : parseFlaskVerb(decorator);
  });
}

/** Find FastAPI verb decorators on app and router instances. */
export function findFastAPIHandlers(index: RouteIndexInput, searchPath: string): Promise<RouteHandler[]> {
  return findDecoratedPythonHandlers(index, searchPath, parseVerbDecorator("fastapi"));
}
