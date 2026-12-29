import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const GIB = 1024 ** 3;

// Mock node:os so we can drive totalmem(). homedir() stays real for config's
// dataDir default. mockedTotal is set per-test.
let mockedTotal = 128 * GIB;
// Keep the RAM-tier cases independent of the test runner's own heap.
let heapLimit = 64 * GIB;
vi.mock("node:v8", async (importActual) => {
  const actual = await importActual<typeof import("node:v8")>();
  return { ...actual, getHeapStatistics: () => ({ ...actual.getHeapStatistics(), heap_size_limit: heapLimit }) };
});
vi.mock("node:os", async (importActual) => {
  const actual = await importActual<typeof import("node:os")>();
  return { ...actual, totalmem: () => mockedTotal };
});

const { localEmbeddingsDisabled, embeddingMemBudgetBytes, indexCacheMemBudgetBytes } =
  await import("../../src/config.js");
const { bm25CacheBudgetBytes, buildBM25Index, evictBM25OverBudget } = await import("../../src/search/bm25.js");

const ENV = [
  "CODESIFT_DISABLE_LOCAL_EMBEDDINGS",
  "CODESIFT_MAX_EMBEDDING_MEM_MB",
  "CODESIFT_MAX_INDEX_CACHE_MB",
  "CODESIFT_MAX_BM25_CACHE_MB",
];

describe("low-RAM protection (auto-lite + RAM-aware cache budget)", () => {
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
    for (const k of ENV) delete process.env[k];
    mockedTotal = 128 * GIB;
  });
  afterEach(() => {
    heapLimit = 64 * GIB;
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("does not let a 128 GiB host fill the stdio heap with index and TypeScript BM25 caches", () => {
    const mib = 1024 ** 2;
    heapLimit = 4288 * mib;
    expect(indexCacheMemBudgetBytes()).toBe(1072 * mib);
    expect(bm25CacheBudgetBytes({}, mockedTotal, "heap")).toBe(536 * mib);
    expect(bm25CacheBudgetBytes({}, mockedTotal, "native")).toBe(4096 * mib);
    expect(embeddingMemBudgetBytes()).toBe(2048 * mib);

    // Use the index's token counters to price a 600 MiB fallback without allocating it.
    const cold = buildBM25Index([]);
    cold.totalFieldLengths.body = 1000;
    const large = buildBM25Index([]);
    large.totalFieldLengths.body = 600 * mib / 40;
    const cache = new Map([["cold", cold], ["large", large]]);
    evictBM25OverBudget(cache);
    expect([...cache.keys()]).toEqual(["large"]);

    expect(bm25CacheBudgetBytes({ CODESIFT_MAX_BM25_CACHE_MB: "900" }, mockedTotal, "heap")).toBe(900 * mib);
    process.env["CODESIFT_MAX_INDEX_CACHE_MB"] = "900";
    expect(indexCacheMemBudgetBytes()).toBe(900 * mib);

    delete process.env["CODESIFT_MAX_INDEX_CACHE_MB"];
    heapLimit = 16 * GIB; // the default daemon heap for this host
    expect(indexCacheMemBudgetBytes()).toBe(4096 * mib);
    heapLimit = 32 * GIB;
    expect(bm25CacheBudgetBytes({}, mockedTotal, "heap")).toBe(4096 * mib);
  });

  it("auto-disables the local model on a 16 GB machine", () => {
    mockedTotal = 16 * GIB;
    expect(localEmbeddingsDisabled()).toBe(true);
  });

  it("keeps the local model on a 128 GB machine", () => {
    mockedTotal = 128 * GIB;
    expect(localEmbeddingsDisabled()).toBe(false);
  });

  it("explicit =0 forces the model on even on a tiny machine", () => {
    mockedTotal = 8 * GIB;
    process.env.CODESIFT_DISABLE_LOCAL_EMBEDDINGS = "0";
    expect(localEmbeddingsDisabled()).toBe(false);
  });

  it("explicit =1 forces lite even on a big machine", () => {
    mockedTotal = 128 * GIB;
    process.env.CODESIFT_DISABLE_LOCAL_EMBEDDINGS = "1";
    expect(localEmbeddingsDisabled()).toBe(true);
  });

  it("scales the cache budget down on small machines", () => {
    mockedTotal = 16 * GIB;
    expect(embeddingMemBudgetBytes()).toBe(256 * 1024 * 1024);
    mockedTotal = 64 * GIB;
    expect(embeddingMemBudgetBytes()).toBe(1024 * 1024 * 1024);
  });

  it("explicit CODESIFT_MAX_EMBEDDING_MEM_MB overrides the scaled default", () => {
    mockedTotal = 16 * GIB;
    process.env.CODESIFT_MAX_EMBEDDING_MEM_MB = "2048";
    expect(embeddingMemBudgetBytes()).toBe(2048 * 1024 * 1024);
  });
});

/**
 * The tiers used to stop at 1024 MB above 32 GB, so a 33 GB laptop and a 128 GB
 * workstation hosting a hundred projects got the same budget. On the big machine
 * that is a LATENCY bug: indexes are ~350 MB, three fit, and a call into an
 * evicted repo pays a cold load — measured at 70.4 s for a 51k-symbol repo,
 * against Claude Code's 30 s connect timeout. The client says "failed to
 * connect"; nothing is broken, the answer just arrives too late.
 */
describe("cache budgets scale past the old 32 GB ceiling", () => {
  const MB = (bytes: number) => bytes / 1024 / 1024;

  it("gives a big machine more than a laptop", () => {
    mockedTotal = 128 * GIB;
    expect(MB(indexCacheMemBudgetBytes())).toBe(4096);
    expect(MB(embeddingMemBudgetBytes())).toBe(2048);
  });

  it("weights the index cache above embeddings — its miss is the one that times out", () => {
    mockedTotal = 128 * GIB;
    expect(MB(indexCacheMemBudgetBytes())).toBeGreaterThan(MB(embeddingMemBudgetBytes()));
  });

  it("leaves small machines exactly as they were", () => {
    for (const [ram, expected] of [[8, 256], [16, 256], [32, 512]] as const) {
      mockedTotal = ram * GIB;
      expect(MB(indexCacheMemBudgetBytes())).toBe(expected);
      expect(MB(embeddingMemBudgetBytes())).toBe(expected);
    }
  });

  it("never drops below the previous 1024 MB for anything above 32 GB", () => {
    // A 33 GB machine used to get 1024; scaling alone would have given it less,
    // which would be a regression dressed as an improvement.
    mockedTotal = 33 * GIB;
    expect(MB(indexCacheMemBudgetBytes())).toBeGreaterThanOrEqual(1024);
    expect(MB(embeddingMemBudgetBytes())).toBeGreaterThanOrEqual(1024);
  });

  it("caps, so a huge host cannot hand the whole machine to caches", () => {
    mockedTotal = 1024 * GIB;
    expect(MB(indexCacheMemBudgetBytes())).toBe(8192);
    expect(MB(embeddingMemBudgetBytes())).toBe(4096);
  });

  it("still lets an explicit setting win", () => {
    mockedTotal = 128 * GIB;
    process.env["CODESIFT_MAX_INDEX_CACHE_MB"] = "777";
    expect(MB(indexCacheMemBudgetBytes())).toBe(777);
    process.env["CODESIFT_MAX_INDEX_CACHE_MB"] = "1e3"; // was read as 1 MB
    expect(MB(indexCacheMemBudgetBytes())).toBe(1000);
  });
});
