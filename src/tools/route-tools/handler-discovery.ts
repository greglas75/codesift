import { findAstroHandlers, isAstroPageFile } from "../astro-routes.js";
import type { RouteFramework } from "../../types.js";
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

// These scanners also match unrelated member calls or decorators. In a collision,
// prefer a framework-specific match unless the file provides stronger evidence.
const GENERIC_SCANNERS = new Set<RouteFramework>(["express", "fastapi", "flask"]);

const FRAMEWORK_IMPORTS: ReadonlyArray<readonly [RouteFramework, RegExp]> = [
  ["hono", /\b(?:from\s*|require\(\s*)["'](?:hono|@hono\/[^"']+)(?:\/[^"']*)?["']/],
  ["express", /\b(?:from\s*|require\(\s*)["']express["']/],
  ["nestjs", /\b(?:from\s*|require\(\s*)["']@nestjs\/[^"']+["']/],
  ["nextjs", /\b(?:from\s*|require\(\s*)["']next(?:\/[^"']+)?["']/],
  ["astro", /\bfrom\s*["'](?:astro(?=["'/])|astro:)/],
  ["fastapi", /^[\t ]*(?:from|import)\s+fastapi\b/m],
  ["flask", /^[\t ]*(?:from|import)\s+flask\b/m],
  ["django", /^[\t ]*(?:from|import)\s+django\b/m],
  ["ktor", /^[\t ]*import\s+io\.ktor\./m],
  ["spring-kotlin", /^[\t ]*import\s+org\.springframework\./m],
  ["laravel", /^[\t ]*use\s+Illuminate\\/m],
  ["yii2", /^[\t ]*use\s+yii\\/m],
];

async function arbitrateHandlers(index: RouteIndex, handlers: RouteHandler[]): Promise<RouteHandler[]> {
  const byFile = new Map<string, Set<RouteFramework>>();
  for (const { file, framework } of handlers) {
    const candidates = byFile.get(file);
    if (candidates) candidates.add(framework);
    else byFile.set(file, new Set([framework]));
  }

  const ambiguous = new Set([...byFile].filter(([, candidates]) => candidates.size > 1).map(([file]) => file));
  if (ambiguous.size === 0) return handlers;

  const sources = new Map((await readIndexedFiles(index, (file) => ambiguous.has(file)))
    .map(({ path, source }) => [path, source]));
  for (const path of ambiguous) {
    const candidates = byFile.get(path)!;
    const source = sources.get(path) ?? "";
    const detected = FRAMEWORK_IMPORTS.filter(([framework, pattern]) => candidates.has(framework) && pattern.test(source))
      .map(([framework]) => framework);
    const specific = [...candidates].filter((framework) => !GENERIC_SCANNERS.has(framework));
    if (detected.length > 0) byFile.set(path, new Set(detected));
    else if (specific.length > 0) byFile.set(path, new Set(specific));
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
