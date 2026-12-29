// Model2Vec / "static" embedding provider.
//
// Model2Vec models (e.g. minishlab/potion-code-16M) are NOT neural networks at
// inference time — they are a frozen token→vector lookup table. Embedding a text
// uses tokenization, weighted row lookup, mean pooling and optional L2 normalization. No ONNX
// runtime, no task prefixes (unlike Nomic/E5 — see comment on `embed`).
//
// Files come from the HF hub via Task 2's ensureModelFile and are parsed with
// Task 1's pure safetensors loader. Load is lazy (first embed) and process-cached,
// mirroring LocalProvider's module-cache + failedModels + warned pattern.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { ensureModelFile } from "../utils/hf-hub-download.js";
import { parseSafetensors, getTensor } from "../utils/safetensors-loader.js";
import { loadConfig } from "../config.js";
import type { EmbeddingProvider, EmbeddingMode } from "./semantic.js";
import { parseTokenizer, tokenize, embedOne, type StaticEmbeddings, type Tokenizer } from "./model2vec-tokenize.js";

const SAFETENSORS_FILE = "model.safetensors";
const TOKENIZER_FILE = "tokenizer.json";
const CONFIG_FILE = "config.json";
const EMBED_SLICE_MS = 8;

// The model field keys persisted vectors and checkpoints. Hub paths keep the original id.
export function staticEmbeddingModel(modelId: string): string {
  return `${modelId}#model2vec-v2`;
}

/**
 * Known output dimensions per static model id. Keeps `dimensions` honest BEFORE
 * the matrix is loaded; after the first embed it is reconciled to the real
 * loaded matrix column count (see {@link StaticEmbeddingProvider.dimensions}).
 */
const KNOWN_STATIC_DIMS: Readonly<Record<string, number>> = {
  "minishlab/potion-code-16M": 256,
  "minishlab/potion-base-8M": 256,
};
const DEFAULT_STATIC_DIMS = 256;

function lookupStaticDimensions(model: string): number {
  return KNOWN_STATIC_DIMS[model] ?? DEFAULT_STATIC_DIMS;
}

interface LoadedStaticModel extends StaticEmbeddings {
  rows: number;
  tokenizer: Tokenizer;
}

function parseMatrices(bytes: Uint8Array) {
  const parsed = parseSafetensors(bytes);
  const entry = getTensor(parsed, "embeddings");
  if (entry.dtype !== "F32") throw new Error("static-embedding: embeddings must be an F32 matrix");
  const [rows, cols] = entry.shape;
  const mapping = parsed.find((t) => t.name === "mapping")?.data;
  const weights = parsed.find((t) => t.name === "weights")?.data;
  if (weights && (!(weights instanceof Float64Array) || weights.length !== rows))
    throw new Error(`static-embedding: weights must be F64 [${rows}]`);
  if (mapping) {
    if (!(mapping instanceof BigInt64Array) || mapping.length !== rows)
      throw new Error(`static-embedding: mapping must be I64 [${rows}]`);
    for (const row of mapping) {
      const index = Number(row);
      if (!Number.isSafeInteger(index) || index < 0 || index >= rows)
        throw new Error(`static-embedding: mapping value ${row} must be a safe integer in range [0, ${rows})`);
    }
  }
  return { matrix: entry.data, rows, cols, mapping, weights };
}

// Module-level cache: model weights are immutable, so one load per process per
// model is correct (no TTL needed — same lifecycle as LocalProvider's caches).
const staticModelCache = new Map<string, LoadedStaticModel>();
// Promise cache: memoize in-flight load promises to prevent concurrent stampede.
const staticLoadPromises = new Map<string, Promise<LoadedStaticModel>>();
// Failure timestamps: model → timestamp of last failure (epoch ms).
// Fast-fail only within STATIC_FAILURE_COOLDOWN_MS to allow retry after transient errors.
export const STATIC_FAILURE_COOLDOWN_MS = 60_000;
export const _failedStaticModels = new Map<string, number>();
let staticLoadWarned = false;

function defaultCacheDir(): string {
  return join(loadConfig().dataDir, "models");
}

async function _doLoadStaticModel(model: string, cacheDir: string): Promise<LoadedStaticModel> {
  try {
    // Reject unsupported tokenizers before downloading a potentially very large matrix.
    const tokenizerPath = await ensureModelFile(model, TOKENIZER_FILE, cacheDir);
    const tokenizerText = await readFile(tokenizerPath, "utf8");
    let tokenizerRaw: unknown;
    try {
      tokenizerRaw = JSON.parse(tokenizerText);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`static-embedding: malformed tokenizer.json — ${msg}`, { cause: err });
    }
    const tokenizer = parseTokenizer(tokenizerRaw);
    const [safetensorsPath, configPath] = await Promise.all([
      ensureModelFile(model, SAFETENSORS_FILE, cacheDir),
      ensureModelFile(model, CONFIG_FILE, cacheDir),
    ]);
    const config: unknown = JSON.parse(await readFile(configPath, "utf8"));
    if (!config || typeof config !== "object" || !("normalize" in config) || typeof config.normalize !== "boolean")
      throw new Error("static-embedding: config.json must specify a boolean normalize");
    const loaded: LoadedStaticModel = {
      ...parseMatrices(await readFile(safetensorsPath)), tokenizer, normalize: config.normalize,
    };
    staticModelCache.set(model, loaded);
    return loaded;
  } catch (err: unknown) {
    // Record failure timestamp for cooldown-based retry.
    _failedStaticModels.set(model, Date.now());
    // Remove the in-flight promise so a later retry (after cooldown) can re-attempt.
    staticLoadPromises.delete(model);
    if (!staticLoadWarned) {
      staticLoadWarned = true;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[codesift] Static embedding model ${model} unavailable: ${msg}.`);
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`static-embedding: failed to load model ${model}: ${msg}`, { cause: err });
  }
}

async function loadStaticModel(model: string, cacheDir: string): Promise<LoadedStaticModel> {
  const cached = staticModelCache.get(model);
  if (cached) return cached;

  // Fast-fail within cooldown window — prevents hammering a known-bad model.
  const failedAt = _failedStaticModels.get(model);
  if (failedAt !== undefined && Date.now() - failedAt < STATIC_FAILURE_COOLDOWN_MS) {
    throw new Error(`static-embedding: model ${model} previously failed to load`);
  }

  // Memoize the in-flight promise to prevent concurrent stampede:
  // register synchronously before awaiting so concurrent callers share one load.
  const existing = staticLoadPromises.get(model);
  if (existing) return existing;

  const promise = _doLoadStaticModel(model, cacheDir);
  staticLoadPromises.set(model, promise);
  return promise;
}

export class StaticEmbeddingProvider implements EmbeddingProvider {
  readonly model: string;
  readonly #modelId: string;
  readonly #cacheDir: string;
  #realDims: number | null = null;

  constructor(model: string, cacheDir?: string) {
    if (!model || !model.trim())
      throw new Error("static-embedding: model id must not be empty");
    this.#modelId = model;
    this.model = staticEmbeddingModel(model);
    this.#cacheDir = cacheDir ?? defaultCacheDir();
  }

  /**
   * Before load: the known dimension from {@link KNOWN_STATIC_DIMS}. After the
   * first successful embed: the real loaded matrix column count. They normally
   * agree; the reconciliation keeps `dimensions` truthful when a model ships
   * with a different width than the static table records.
   */
  get dimensions(): number {
    if (this.#realDims !== null) return this.#realDims;
    // embed() hasn't run yet (all-cache-hit indexing path): report the real
    // column count from the module cache if the model is already loaded, so
    // persisted EmbeddingMeta records the true width instead of the static
    // fallback. Read-only — the authoritative #realDims is still set by embed()
    // from actual output, never pinned early from a read.
    const cached = staticModelCache.get(this.#modelId);
    return cached?.cols ?? lookupStaticDimensions(this.#modelId);
  }

  /**
   * `mode` is accepted to satisfy the EmbeddingProvider contract but IGNORED:
   * Model2Vec is a static lookup table, so query/document task prefixes (which
   * Nomic/E5 need) do not apply.
   */
  async embed(texts: string[], _mode: EmbeddingMode = "document"): Promise<number[][]> {
    if (texts.length === 0) return [];
    const loaded = await loadStaticModel(this.#modelId, this.#cacheDir);
    this.#realDims = loaded.cols;
    const results: number[][] = [];
    let deadline = performance.now() + EMBED_SLICE_MS;
    for (const text of texts) {
      const ids = tokenize(text, loaded.tokenizer, loaded.rows);
      results.push(embedOne(ids, loaded));
      if (results.length < texts.length && performance.now() >= deadline) {
        await setImmediate();
        deadline = performance.now() + EMBED_SLICE_MS;
      }
    }
    return results;
  }
}

/** Reset static-provider module caches — for testing only. */
export function _resetStaticProviderForTesting(): void {
  staticModelCache.clear();
  staticLoadPromises.clear();
  _failedStaticModels.clear();
  staticLoadWarned = false;
}
