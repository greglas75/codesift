import { getParser } from "../../parser/parser-manager.js";
import type { RouteFramework } from "../../types.js";
import { extractTypeScriptImports } from "../../utils/ts-imports.js";
import { findAstroHandlers, isAstroPageFile } from "../astro-routes.js";
import { findDjangoHandlers } from "./django.js";
import { findExpressHandlers } from "./express.js";
import { readIndexedFiles } from "./file-sources.js";
import { findHonoHandlers } from "./hono.js";
import { findKtorHandlers } from "./ktor.js";
import { findLaravelHandlers } from "./laravel.js";
import { findNestJSHandlers } from "./nest.js";
import { findNextJSHandlers, findPagesRouterHandlers } from "./next.js";
import { findFastAPIHandlers, findFlaskHandlers } from "./python-decorators.js";
import { asRouteIndex, type RouteIndex, type RouteIndexInput } from "./route-index.js";
import { findSpringBootKotlinHandlers } from "./spring-kotlin.js";
import type { RouteHandler } from "./types.js";
import { findYii2Handlers } from "./yii2.js";

// Files can host another framework inside a file-based router, e.g. hono/vercel in Next.js.
const PATH_ROUTED = new Set<RouteFramework>(["nextjs", "astro"]);
const ARBITRATION_READ_BATCH = 16;

const JS_FRAMEWORK_MODULES: ReadonlyArray<readonly [RouteFramework, RegExp]> = [
  ["hono", /^(?:hono(?:\/|$)|@hono\/)/],
  ["express", /^express$/],
  ["nestjs", /^@nestjs\//],
  ["nextjs", /^next(?:\/|$)/],
  ["astro", /^astro(?:[:/]|$)/],
];

const FRAMEWORK_IMPORTS: ReadonlyArray<readonly [RouteFramework, RegExp]> = [
  ["fastapi", /^[\t ]*(?:from|import)\s+fastapi\b/m],
  ["flask", /^[\t ]*(?:from|import)\s+flask\b/m],
  ["django", /^[\t ]*(?:from|import)\s+django\b/m],
  ["ktor", /^[\t ]*import\s+io\.ktor\./m],
  ["spring-kotlin", /^[\t ]*import\s+org\.springframework\./m],
  ["laravel", /^[\t ]*use\s+Illuminate\\/m],
  ["yii2", /^[\t ]*use\s+yii\\/m],
];

async function runtimeJsModules(path: string, source: string): Promise<string[]> {
  const language = path.endsWith(".tsx") ? "tsx" : /\.[mc]?ts$/.test(path) ? "typescript" : "javascript";
  try {
    const parser = await getParser(language);
    const tree = parser?.parse(source);
    if (!tree) return [];
    try {
      if (tree.rootNode.hasError) return [];
      return extractTypeScriptImports(tree).filter((edge) => !edge.is_type_only && edge.kind !== "mock")
        .map((edge) => edge.path);
    } finally {
      tree.delete();
    }
  } catch {
    console.warn(`[codesift] route framework evidence unavailable for ${path}; keeping scanner candidates`);
    return [];
  }
}

async function frameworkEvidence(path: string, source: string): Promise<ReadonlySet<RouteFramework>> {
  if (/\.(?:[mc]?[jt]s|[jt]sx)$/.test(path)) {
    const modules = await runtimeJsModules(path, source);
    return new Set(JS_FRAMEWORK_MODULES.filter(([, pattern]) => modules.some((name) => pattern.test(name)))
      .map(([framework]) => framework));
  }
  return new Set(FRAMEWORK_IMPORTS.filter(([, pattern]) => pattern.test(source)).map(([framework]) => framework));
}

async function arbitrateHandlers(index: RouteIndex, handlers: RouteHandler[]): Promise<RouteHandler[]> {
  const byFile = new Map<string, Set<RouteFramework>>();
  for (const { file, framework } of handlers) {
    const candidates = byFile.get(file);
    if (candidates) candidates.add(framework);
    else byFile.set(file, new Set([framework]));
  }

  const ambiguous = new Set([...byFile].filter(([, candidates]) => candidates.size > 1).map(([file]) => file));
  if (ambiguous.size === 0) return handlers;

  const files = index.files.filter(({ path }) => ambiguous.has(path));
  // Conflicting route files can be numerous. Retain only their framework names between batches.
  for (let i = 0; i < files.length; i += ARBITRATION_READ_BATCH) {
    const batch = files.slice(i, i + ARBITRATION_READ_BATCH);
    for (const { path, source } of await readIndexedFiles({ root: index.root, files: batch }, () => true)) {
      const candidates = byFile.get(path);
      if (!candidates) continue;
      const detected = await frameworkEvidence(path, source);
      // Absence of a signal (including an unreadable file) is not evidence against a scanner.
      if ([...candidates].some((framework) => detected.has(framework))) {
        byFile.set(path, new Set([...candidates].filter((framework) =>
          detected.has(framework) || PATH_ROUTED.has(framework),
        )));
      }
    }
  }
  return handlers.filter(({ file, framework }) => byFile.get(file)?.has(framework));
}

export async function collectRouteHandlers(
  repo: string,
  input: RouteIndexInput,
  path: string,
): Promise<RouteHandler[]> {
  const index = asRouteIndex(input);
  // Astro reads only the page files' symbols — one read for all of them.
  const astroPages = index.files.filter((file) => isAstroPageFile(file.path)).map((file) => file.path);
  const astroIndex = {
    files: index.files,
    symbols: astroPages.length > 0 ? await index.inFiles(astroPages, false) : [],
  };

  const [nest, hono, yii2, laravel, ktor, springKotlin, django, next, pages, express, fastapi, flask] = await Promise.all([
    findNestJSHandlers(index, path),
    findHonoHandlers(repo, index, path),
    findYii2Handlers(index, path),
    findLaravelHandlers(index, path),
    findKtorHandlers(index, path),
    findSpringBootKotlinHandlers(index, path),
    findDjangoHandlers(index, path),
    findNextJSHandlers(index, path),
    findPagesRouterHandlers(index, path),
    findExpressHandlers(index, path),
    findFastAPIHandlers(index, path),
    findFlaskHandlers(index, path),
  ]);

  return arbitrateHandlers(index, [
    ...nest,
    ...next,
    ...pages,
    ...express,
    ...hono,
    ...yii2,
    ...laravel,
    ...ktor,
    ...springKotlin,
    ...findAstroHandlers(astroIndex, path),
    ...fastapi,
    ...flask,
    ...django,
  ]);
}
