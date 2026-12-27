import { stripSource } from "../graph-tools.js";
import { matchPath } from "../route-shared.js";
import { findClassAtPosition, findDecoratedClass, findDecoratorCalls, findNestClassRanges, findNestMethodAfter, readNestPaths } from "../nest-ext-tools/shared.js";
import { asRouteIndex, type RouteIndex, type RouteIndexInput } from "./route-index.js";
import { readIndexedFiles } from "./file-sources.js";
import type { RouteHandler } from "./types.js";

interface NestHandlerInput {
  index: RouteIndex;
  file: string;
  name: string;
  line: number;
  method: string;
}

async function resolveNestHandler(input: NestHandlerInput): Promise<RouteHandler> {
  const { index, file, name, line, method } = input;
  const symbols = await index.find({ file, name, kind: "method", withSource: false });
  const symbol = symbols.find((candidate) => candidate.start_line <= line && line <= candidate.end_line);
  return {
    symbol: symbol
      ? stripSource(symbol)
      : {
          id: `${file}:${name}:${line}`,
          name,
          kind: "method",
          file,
          start_line: line,
          end_line: line,
        } as ReturnType<typeof stripSource>,
    file,
    method,
    framework: "nestjs",
  };
}

const ROUTE_DECORATORS = ["Get", "Post", "Put", "Delete", "Patch", "Head", "Options", "All"];

/** `readNestPaths`, falling back to an exported constant of that name anywhere in the repository. */
async function resolvePaths(index: RouteIndex, args: string, source: string): Promise<string[]> {
  const local = readNestPaths(args, source);
  if (local || !/^[A-Za-z_$][\w$]*$/.test(args)) return local ?? [];
  const declarations = await index.find({ name: args, withSource: true });
  const values = new Set(declarations.flatMap((symbol) =>
    /^[^=]*=\s*(['"`])([^'"`$]*)\1/.exec(symbol.source ?? "")?.[2] ?? []));
  return values.size === 1 ? [...values] : []; // two different values: not known which one is imported
}

async function scanNestFile(
  index: RouteIndex,
  file: string,
  source: string,
  searchPath: string,
): Promise<RouteHandler[]> {
  const classes = findNestClassRanges(source);
  const controllers = new Map<typeof classes[number], string[]>();
  for (const call of findDecoratorCalls(source, "Controller")) {
    const owner = findDecoratedClass(classes, call);
    if (owner) controllers.set(owner, await resolvePaths(index, call.args, source));
  }

  const handlers: RouteHandler[] = [];
  for (const decorator of ROUTE_DECORATORS) {
    for (const call of findDecoratorCalls(source, decorator)) {
      const owner = findClassAtPosition(classes, call.start);
      const prefixes = owner && controllers.get(owner);
      if (!owner || !prefixes) continue;
      const routePaths = await resolvePaths(index, call.args, source);
      if (!prefixes.some((prefix) => routePaths.some((path) =>
        matchPath(`/${prefix}/${path}`.replace(/\/+/g, "/"), searchPath)))) continue;

      const method = findNestMethodAfter(source, call.end);
      if (!method || method.start >= owner.end) continue;
      const line = source.slice(0, method.start).split("\n").length;
      const handler = await resolveNestHandler({ index, file, name: method.name, line, method: decorator.toUpperCase() });
      if (!handlers.some((existing) => existing.symbol.id === handler.symbol.id && existing.method === handler.method)) {
        handlers.push(handler);
      }
    }
  }
  return handlers;
}

/** Find NestJS handlers from controller and method decorators. */
export async function findNestJSHandlers(
  input: RouteIndexInput,
  searchPath: string,
): Promise<RouteHandler[]> {
  const index = asRouteIndex(input);
  const handlers: RouteHandler[] = [];
  const controllerFiles = await readIndexedFiles(
    index,
    (path) => path.endsWith(".controller.ts") || path.endsWith(".controller.js"),
  );

  for (const { path, source } of controllerFiles) {
    handlers.push(...await scanNestFile(index, path, source, searchPath));
  }
  return handlers;
}
