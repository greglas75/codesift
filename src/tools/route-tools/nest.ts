import { stripSource } from "../graph-tools.js";
import { matchPath } from "../route-shared.js";
import { findClassAtPosition, findDecoratedClass, findDecoratorCalls, findNestClassRanges, findNestMethodAfter, findTopLevelStringProperty } from "../nest-ext-tools/shared.js";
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

function literalPath(args: string): string | undefined {
  return args === "" ? "" : /^['"`]([^'"`]*)['"`]$/.exec(args)?.[1];
}

async function scanNestFile(
  index: RouteIndex,
  file: string,
  source: string,
  searchPath: string,
): Promise<RouteHandler[]> {
  const classes = findNestClassRanges(source);
  const controllers = new Map(findDecoratorCalls(source, "Controller").flatMap((call) => {
    const owner = findDecoratedClass(classes, call);
    const prefix = literalPath(call.args) ?? findTopLevelStringProperty(call.args, "path") ?? "";
    return owner ? [[owner, prefix]] as const : [];
  }));

  const handlers: RouteHandler[] = [];
  for (const decorator of ["Get", "Post", "Put", "Delete", "Patch"]) {
    for (const call of findDecoratorCalls(source, decorator)) {
      const owner = findClassAtPosition(classes, call.start);
      if (!owner || !controllers.has(owner)) continue;
      const routePath = literalPath(call.args);
      if (routePath === undefined || !matchPath(`/${controllers.get(owner)}/${routePath}`.replace(/\/+/g, "/"), searchPath)) continue;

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
