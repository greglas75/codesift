import { readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import type { RepoEndpoint } from "../types.js";
import { adaptHonoContract, adaptNestInventory, adaptNextjsContract } from "./cross-repo-contract-adapters.js";
import type { RepoContractData } from "./cross-repo-contract-types.js";
import { extractOutboundCalls, type OutboundCall } from "./cross-repo-outbound-calls.js";

/** Source extensions scanned for outbound consumer calls. */
const CONSUMER_SOURCE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cts", ".mts"]);
const MAX_SCAN_FILES_PER_REPO = 2000;
const CONSUMER_SCAN_CONCURRENCY = 16;
const MAX_CACHED_FILES = 8000;
const MAX_CACHEABLE_SOURCE_BYTES = 64 * 1024;

const consumerCache = new Map<string, { fingerprint: string; calls: OutboundCall[] }>();

async function readConsumerCalls(absolutePath: string): Promise<OutboundCall[]> {
  const info = await stat(absolutePath, { bigint: true });
  if (!info.isFile()) throw new Error("not a regular file");
  const fingerprint = `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
  const cached = consumerCache.get(absolutePath);
  consumerCache.delete(absolutePath);
  if (cached?.fingerprint === fingerprint) {
    consumerCache.set(absolutePath, cached);
    return cached.calls;
  }

  const calls = extractOutboundCalls(await readFile(absolutePath, "utf-8"), absolutePath);
  if (info.size <= MAX_CACHEABLE_SOURCE_BYTES) {
    consumerCache.set(absolutePath, { fingerprint, calls });
    const oldest = consumerCache.keys().next().value;
    if (consumerCache.size > MAX_CACHED_FILES && oldest !== undefined) consumerCache.delete(oldest);
  }
  return calls;
}

/**
 * Default repo resolver: index summary → framework-detected producer
 * extraction (hono/nest/nextjs adapters) + indexed-source outbound scan.
 * Dynamic imports avoid a register-tools ↔ index-tools cycle at module load.
 */
async function defaultRepoResolver(repo: string): Promise<RepoContractData> {
  const { detectRepoFrameworks } = await import("./framework-detect-repo.js");
  const scan = await detectRepoFrameworks(repo);
  if (!scan) return { producers: [], consumers: [], indexed: false };

  const frameworks = scan.frameworks;

  // --- producers: run EVERY detected framework's extractor (a monorepo can
  // serve Hono + NestJS + Next.js side by side — an else-if chain would drop
  // all but the first). Each runs in its own try so one failure neither aborts
  // the others nor hides itself (it surfaces a per-framework warning).
  const producers: RepoEndpoint[] = [];
  const repoWarnings: string[] = [];
  const producerJobs: Array<[string, () => Promise<RepoEndpoint[]>]> = [];
  if (frameworks.has("hono")) {
    producerJobs.push(["hono", async () => {
      const { extractApiContract } = await import("./hono-api-contract.js");
      return adaptHonoContract(repo, await extractApiContract(repo, undefined, "summary"));
    }]);
  }
  if (frameworks.has("nestjs")) {
    producerJobs.push(["nestjs", async () => {
      const { nestRouteInventory } = await import("./nest-tools.js");
      return adaptNestInventory(repo, await nestRouteInventory(repo));
    }]);
  }
  if (frameworks.has("nextjs")) {
    producerJobs.push(["nextjs", async () => {
      const { nextjsApiContract } = await import("./nextjs-api-contract-tools.js");
      return adaptNextjsContract(repo, await nextjsApiContract(repo));
    }]);
  }
  for (const [fw, job] of producerJobs) {
    try {
      producers.push(...(await job()));
    } catch (err: unknown) {
      // Surface so a genuine extraction failure is distinguishable from "no endpoints".
      repoWarnings.push(`repo "${repo}" ${fw} producer extraction failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // --- consumers: scan indexed source files for outbound fetch/axios/got calls,
  // in bounded-concurrency batches so a large repo does not serialize thousands
  // of awaited readFile calls (CQ17 — avoids per-call latency stacking).
  const scanFiles = [];
  let truncated = false;
  for (const file of scan.files) {
    if (!CONSUMER_SOURCE_EXT.has(extname(file.path))) continue;
    if (scanFiles.length === MAX_SCAN_FILES_PER_REPO) {
      truncated = true;
      repoWarnings.push(`repo "${repo}" consumer scan capped at ${MAX_SCAN_FILES_PER_REPO} source files`);
      break;
    }
    scanFiles.push(file);
  }
  const consumers: Array<OutboundCall & { repo: string }> = [];
  for (let b = 0; b < scanFiles.length; b += CONSUMER_SCAN_CONCURRENCY) {
    const batch = scanFiles.slice(b, b + CONSUMER_SCAN_CONCURRENCY);
    const scans = await Promise.all(batch.map(async (fe) => {
      try {
        return { file: fe.path, calls: await readConsumerCalls(join(scan.root, fe.path)) };
      } catch (err: unknown) {
        return {
          warning: `repo "${repo}" consumer scan failed for "${fe.path}": ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }));
    for (const scan of scans) {
      if (scan.warning) repoWarnings.push(scan.warning);
      if (scan.calls) {
        for (const call of scan.calls) consumers.push({ ...call, file: scan.file, repo });
      }
    }
  }

  return {
    producers, consumers, indexed: true,
    ...(repoWarnings.length > 0 ? { warnings: repoWarnings } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}

export { defaultRepoResolver };
