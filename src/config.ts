import { homedir, totalmem } from "node:os";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";

export type EmbeddingProvider = "voyage" | "openai" | "ollama" | "local" | null;

const GIB = 1024 ** 3;

/**
 * Below this much TOTAL system RAM, the on-device embedding model
 * (nomic-embed-text via onnxruntime, ~1-1.5 GB resident) is NOT loaded by
 * default — the exact "lite mode for 16-24 GB machines" the docs recommend,
 * made automatic so codesift stops OOM-ing small machines out of the box.
 * BM25 + tree-sitter symbols still work; only semantic embeddings go dark.
 * Fully overridable: `CODESIFT_DISABLE_LOCAL_EMBEDDINGS=0` forces the model on,
 * a remote provider (Voyage/OpenAI/Ollama) sidesteps it entirely.
 */
const AUTO_LITE_MAX_TOTAL_RAM = 24 * GIB;

let autoLiteLogged = false;

/**
 * `CODESIFT_INDEX_EMBEDDINGS=0`: indexing embeds nothing, while semantic search still embeds its query
 * and reads the vectors already on disk. Measured 2026-10-13: eight embedding runs of ~480k-symbol
 * worktrees held the Mac at load 150-250, where one query embedding took 30 s and every semantic
 * search timed out — the vectors those runs were making could not be used by anyone.
 */
export function indexEmbeddingsEnabled(): boolean {
  const v = process.env["CODESIFT_INDEX_EMBEDDINGS"]?.trim().toLowerCase();
  return !(v === "0" || v === "false" || v === "off" || v === "no");
}

/**
 * Whether the LOCAL embedding model should be skipped. Explicit env wins in
 * both directions ("1"/"true" → skip, "0"/"false" → force load); when unset,
 * auto-skip on low-RAM machines. Only gates the local model — remote providers
 * are unaffected.
 */
export function localEmbeddingsDisabled(): boolean {
  const v = process.env["CODESIFT_DISABLE_LOCAL_EMBEDDINGS"];
  if (v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  const total = totalmem();
  if (total < AUTO_LITE_MAX_TOTAL_RAM) {
    if (!autoLiteLogged) {
      autoLiteLogged = true;
      console.error(
        `[codesift] lite mode: ${Math.round(total / GIB)} GB RAM < 24 GB — ` +
          `local embedding model not loaded (saves ~1.5 GB). BM25 + symbols still work. ` +
          `Set CODESIFT_DISABLE_LOCAL_EMBEDDINGS=0 to force it on.`,
      );
    }
    return true;
  }
  return false;
}

/**
 * Cache budget in MB, scaled to total RAM.
 *
 * The tiers used to STOP at 1024 MB for anything above 32 GB, so a 33 GB laptop
 * and a 128 GB workstation running a hundred projects got the identical budget.
 * On the big machine that is the latency bug, not a memory saving: indexes are
 * ~350 MB each, three fit, everything else is evicted, and the next call into an
 * evicted repo pays a COLD load. Measured 2026-08-28 — a first call into
 * QuotasMobi (2685 files / 51k symbols) took **70.4 s**, while Claude Code gives
 * up at 30 s. The client reports "failed to connect"; nothing is broken, the
 * answer simply arrives after nobody is listening.
 *
 * Small machines keep their exact previous values — the floors below 32 GB are
 * unchanged deliberately, because there the budget really is protecting RAM. Above
 * that it scales with the machine, and the `max(1024, …)` keeps the old value as a
 * floor so no configuration gets smaller than before.
 */
function scaledCacheBudgetMb(divisor: number, cap: number, total: number): number {
  // Inclusive boundaries: a 16 GB machine reports ~16·GiB, and it must get the small budget, not the
  // next tier up.
  if (total <= 16 * GIB) return 256;
  if (total <= 32 * GIB) return 512;
  const totalMb = total / (1024 * 1024);
  return Math.min(cap, Math.max(1024, Math.floor(totalMb / divisor)));
}

/**
 * A RAM-scaled default, limited to `heapShare` of V8's heap limit for a cache that lives in the heap.
 * The two index caches (mostly the same rows) get a quarter each, TypeScript BM25 an eighth and its
 * conversation cache a quarter of that: at most 66% together, the rest is for loads and queries.
 */
export function defaultCacheBudgetBytes(divisor: number, capMb: number, heapShare?: number, total = totalmem()): number {
  const ram = scaledCacheBudgetMb(divisor, capMb, total) * 1024 ** 2;
  return heapShare === undefined ? ram : Math.min(ram, Math.floor(getHeapStatistics().heap_size_limit * heapShare));
}

/**
 * A resident-cache budget in bytes: `envVar` (in MB) when it is a positive number, else the RAM-scaled
 * default, also limited by V8 for heap data.
 */
function cacheBudgetBytes(envVar: string, divisor: number, capMb: number, heapShare?: number): number {
  const raw = process.env[envVar];
  const n = raw ? Number(raw) : NaN; // not parseInt, which reads "1e3" as 1
  const bytes = Math.floor(n * 1024 * 1024);
  if (Number.isSafeInteger(bytes) && bytes > 0) return bytes;
  return defaultCacheBudgetBytes(divisor, capMb, heapShare);
}

/**
 * Budget for the Rust call graphs `graph-native.ts` keeps resident. They live outside the V8 heap, so
 * nothing else bounds them: a count cap of four let two graphs of one 1.4M-symbol repo (tests in and
 * out) hold 6.6 GB on 2026-10-10, half the daemon's RSS. The most recently used graph is always kept.
 */
export function callGraphCacheBudgetBytes(): number {
  return cacheBudgetBytes("CODESIFT_MAX_CALL_GRAPH_CACHE_MB", 32, 8192);
}

/**
 * Resident budget for native vector sets (ADR-006 stage 11): vectors in Rust memory, which V8 cannot
 * see. Sized like the call graph rather than the embedding cache: one rdesigner worktree is 463k ×
 * 768 floats = 1.42 GB, more than the embedding budget lets the TypeScript fallback hold.
 */
export function vectorCacheBudgetBytes(): number {
  return cacheBudgetBytes("CODESIFT_MAX_VECTOR_CACHE_MB", 32, 8192);
}

/**
 * Resident embedding-CACHE RAM budget in bytes. Explicit
 * `CODESIFT_MAX_EMBEDDING_MEM_MB` wins; otherwise scale to total RAM so a 16 GB
 * machine doesn't hold a full 1 GB of embedding vectors on top of everything
 * else. This is pure eviction pressure — semantic search still works, it just
 * keeps fewer repos resident.
 */
export function embeddingMemBudgetBytes(): number {
  return cacheBudgetBytes("CODESIFT_MAX_EMBEDDING_MEM_MB", 64, 4096);
}

/**
 * Resident index-CACHE RAM budget in bytes.
 *
 * The cache used to be bounded by index COUNT, which treats a 411 MB index and a 2 MB one as
 * equal — so the ceiling was really "three times the largest repo you happen to touch", and on
 * the measured tgm-survey-platform index that is 1.2 GB of long-lived heap. Profiling attributed
 * the remaining stalls to GC (`Heap::Scavenge`) rather than to SQLite, and this is the resident
 * object graph doing the pressuring.
 *
 * Budgeting bytes rather than entries is what the neighbouring embedding cache already does; the
 * two now agree. A repo evicted here is re-read, not lost.
 */
export function indexCacheMemBudgetBytes(): number {
  // A larger share than embeddings: this is the cache whose miss costs a cold
  // index load, i.e. the one a client can time out on.
  return cacheBudgetBytes("CODESIFT_MAX_INDEX_CACHE_MB", 32, 8192, 1 / 4);
}

// The former 90 s default cut 13% of calls over 3 days under host load (2026-12-05). Kept below MAX:
// the default is what bounds a stuck call; whole-repo analyses get LONG_ANALYSIS_TIMEOUT_MS (the cap).
const DEFAULT_TOOL_TIMEOUT_MS = 300_000;

/**
 * Upper bound on any timeout budget (10 min). setTimeout's delay is a SIGNED
 * 32-bit int: anything above 2_147_483_647 overflows and Node fires the timer
 * after ~1ms (with a TimeoutOverflowWarning) — i.e. an unclamped
 * CODESIFT_TOOL_TIMEOUT_MS=2147483648 (or a fat-fingered per-tool timeoutMs)
 * would make EVERY non-exempt tool return `timed_out` instantly. Clamping both
 * inputs makes that unrepresentable.
 */
const MAX_TOOL_TIMEOUT_MS = 600_000;

/** Client-facing timeout budget: the tool's own `timeoutMs`, else CODESIFT_TOOL_TIMEOUT_MS, else 300 s. */
export function toolTimeoutBudgetMs(perToolMs?: number): number {
  if (perToolMs !== undefined && perToolMs > 0) return Math.min(perToolMs, MAX_TOOL_TIMEOUT_MS);
  const env = Number(process.env["CODESIFT_TOOL_TIMEOUT_MS"]);
  return Number.isFinite(env) && env > 0 ? Math.min(env, MAX_TOOL_TIMEOUT_MS) : DEFAULT_TOOL_TIMEOUT_MS;
}

function dataDirFromEnv(): string {
  return process.env["CODESIFT_DATA_DIR"] ?? join(homedir(), ".codesift");
}

/**
 * `loadConfig().registryPath` without the config cache, for the synchronous hot paths that must
 * follow CODESIFT_DATA_DIR even when it is set after the first loadConfig().
 */
export function registryPathFromEnv(): string {
  return join(dataDirFromEnv(), "registry.json");
}

export interface Config {
  // Storage
  dataDir: string;          // ~/.codesift by default
  registryPath: string;     // ~/.codesift/registry.json

  // File watcher
  watchDebounceMs: number;  // 500

  // BM25
  bm25FieldWeights: {
    name: number;
    signature: number;
    docstring: number;
    body: number;
    comments: number;
  };

  // Semantic search (defaults to local on-device embeddings — no API key needed)
  embeddingProvider: EmbeddingProvider;
  voyageApiKey: string | null;
  openaiApiKey: string | null;
  /** Any OpenAI-compatible embeddings endpoint (e.g. OpenRouter), its model id and vector width. */
  openaiBaseUrl: string | null;
  openaiModel: string | null;
  openaiDimensions: number | null;
  ollamaUrl: string | null;
  ollamaModel: string | null;
  ollamaDimensions: number | null;
  localModel: string | null;
  embeddingBatchSize: number; // 128
  /**
   * Embedding batches in flight at once (CODESIFT_EMBEDDING_CONCURRENCY): 4 for a remote API, 1 for
   * a model on this machine (Ollama, local, an OpenAI-compatible server on loopback).
   */
  embeddingConcurrency: number;

  // Retrieval
  defaultTokenBudget: number;  // 8000
  defaultTopK: number;         // 50

  // Secret scanning
  secretScanEnabled: boolean;  // true by default

  // PostgreSQL introspection (optional)
  pgConnStr: string | null;
}

let cachedConfig: Config | null = null;

export function loadConfig(): Config {
  if (cachedConfig) return cachedConfig;
  const dataDir = dataDirFromEnv();

  const voyageApiKey = process.env["CODESIFT_VOYAGE_API_KEY"] ?? null;
  const openaiApiKey = process.env["CODESIFT_OPENAI_API_KEY"] ?? null;
  const openaiBaseUrl = process.env["CODESIFT_OPENAI_BASE_URL"]?.trim() || null;
  const openaiModel = process.env["CODESIFT_OPENAI_MODEL"]?.trim() || null;
  // Strict: "1024abc" or "1024.5" is a typo, and a wrong declared width is worse than none.
  const openaiDimsRaw = process.env["CODESIFT_OPENAI_DIMENSIONS"] ?? "";
  const openaiDims = /^[1-9]\d*$/.test(openaiDimsRaw.trim()) ? Number(openaiDimsRaw.trim()) : Number.NaN;
  const ollamaUrl = process.env["CODESIFT_OLLAMA_URL"] ?? null;
  const ollamaModel = process.env["CODESIFT_OLLAMA_MODEL"] ?? null;
  const ollamaDimsRaw = process.env["CODESIFT_OLLAMA_DIMENSIONS"];
  const ollamaDimensions = ollamaDimsRaw ? Number.parseInt(ollamaDimsRaw, 10) : null;
  const localModel = process.env["CODESIFT_LOCAL_MODEL"] ?? null;
  const localDisabled = localEmbeddingsDisabled();
  const explicitProvider = process.env["CODESIFT_EMBEDDING_PROVIDER"] ?? null;

  let embeddingProvider: EmbeddingProvider = null;
  if (explicitProvider === "voyage" || explicitProvider === "openai" || explicitProvider === "ollama" || explicitProvider === "local") {
    embeddingProvider = explicitProvider;
  } else if (voyageApiKey) embeddingProvider = "voyage";
  else if (openaiApiKey) embeddingProvider = "openai";
  else if (ollamaUrl) embeddingProvider = "ollama";
  else if (!localDisabled) embeddingProvider = "local";

  cachedConfig = {
    dataDir,
    registryPath: registryPathFromEnv(),

    watchDebounceMs: parseIntEnv("CODESIFT_WATCH_DEBOUNCE_MS", 500),

    bm25FieldWeights: {
      name: 5.0,
      signature: 2.5,
      docstring: 1.5,
      body: 0.5,
      comments: 0.2,
    },

    embeddingProvider,
    voyageApiKey,
    openaiApiKey,
    openaiBaseUrl,
    openaiModel,
    openaiDimensions: Number.isFinite(openaiDims) && openaiDims > 0 ? openaiDims : null,
    ollamaUrl,
    ollamaModel,
    ollamaDimensions: ollamaDimensions && Number.isFinite(ollamaDimensions) ? ollamaDimensions : null,
    localModel,
    embeddingBatchSize: parseIntEnv("CODESIFT_EMBEDDING_BATCH_SIZE", 128),
    embeddingConcurrency: Math.max(1, parseIntEnv(
      "CODESIFT_EMBEDDING_CONCURRENCY", remoteEmbeddingApi(embeddingProvider, openaiBaseUrl) ? 4 : 1,
    )),

    defaultTokenBudget: parseIntEnv("CODESIFT_DEFAULT_TOKEN_BUDGET", 8000),
    defaultTopK: parseIntEnv("CODESIFT_DEFAULT_TOP_K", 50),

    secretScanEnabled: process.env["CODESIFT_SECRET_SCAN"] !== "false",

    pgConnStr: process.env["CODESIFT_PG_CONN_STR"] ?? null,
  };
  return cachedConfig;
}

/** Reset cached config — for testing only. */
export function resetConfigCache(): void {
  cachedConfig = null;
}

/** Whether embeddings go to a remote API, which takes parallel requests without loading this machine. */
function remoteEmbeddingApi(provider: EmbeddingProvider, openaiBaseUrl: string | null): boolean {
  if (provider === "voyage") return true;
  if (provider !== "openai") return false;
  if (!openaiBaseUrl) return true;
  try {
    const host = new URL(openaiBaseUrl).hostname;
    return !(host === "localhost" || host === "::1" || host === "[::1]" || host.startsWith("127."));
  } catch {
    return true;
  }
}

function parseIntEnv(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (!raw) return defaultValue;
  const parsed = parseInt(raw, 10);
  return isNaN(parsed) ? defaultValue : parsed;
}
