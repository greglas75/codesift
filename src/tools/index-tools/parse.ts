import { readFile, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { EmbeddingCheckpoint } from "../../storage/embedding-checkpoint.js";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";
import { recordEmbeddingRun } from "../../storage/embedding-health.js";
import {
  extractMarkdownSymbols,
  extractPrismaSymbols,
  extractAstroSymbols,
  extractConversationSymbols,
} from "../../parser/symbol-extractor.js";
import { runTreeSitterParse } from "../../parser/parser-pool.js";
import { extractSqlSymbols, stripJinjaTokens } from "../../parser/extractors/sql.js";
import { getLanguageForPath } from "../../parser/parser-manager.js";
import { indexEmbeddingsEnabled } from "../../config.js";
import { buildSymbolText, createEmbeddingProvider } from "../../search/semantic.js";
import {
  loadEmbeddings,
  saveEmbeddings,
  saveEmbeddingMeta,
  getEmbeddingPath,
  embeddingFileExists,
  getEmbeddingMetaPath,
  getPartialEmbeddingPath,
  residentEmbeddingBytes,
  loadEmbeddingMeta,
  batchEmbed,
  primeContentHashes,
  contentHashesFor,
  contentHashesForPath,
} from "../../storage/embedding-store.js";
import {
  saveChunkIndex,
  chunkDigest,
  loadReusableChunks,
  type ChunkFileInput,
  loadChunkVectorsForReuse,
  getChunkPath,
  getChunkEmbeddingPath,
  getPartialChunkEmbeddingPath,
} from "../../storage/chunk-store.js";
import { chunkBySymbols } from "../../search/chunker.js";
import { loadConfig } from "../../config.js";
import type { CodeSymbol, FileEntry, CodeChunk } from "../../types.js";
import { embeddingCaches, invalidateEmbeddingCache } from "./state.js";
import { getNativeCore } from "../../native/index.js";

const PARSE_CONCURRENCY = 8;
/**
 * Files in flight when the Rust extractor parses (ADR-006 stage 3). Its parses run on tokio's blocking
 * pool across every core, so eight at a time left most of them idle — measured as 6.3 s of the main
 * thread waiting during a 23 s index of a 35k-file repo. The WASM path keeps 8: it has two workers.
 */
const NATIVE_PARSE_CONCURRENCY = 32;

function parseConcurrency(): number {
  try {
    return getNativeCore("parser") ? NATIVE_PARSE_CONCURRENCY : PARSE_CONCURRENCY;
  } catch {
    return PARSE_CONCURRENCY;
  }
}
const CHUNK_EMBEDDING_BATCH_SIZE = 96;

export async function parseOneFile(
  filePath: string,
  repoRoot: string,
  repoName: string,
): Promise<{ symbols: CodeSymbol[]; entry: FileEntry; sha1: string } | null> {
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) return null;
    const source = await readFile(filePath, "utf-8");
    // CRITICAL-1 (TOCTOU parse↔hash): hash the EXACT source string we parse,
    // here — never via a post-parse re-read. A re-read can observe a different
    // on-disk version if the file is modified between parse and hash, pairing
    // OLD symbols with a NEW sha so future runs permanently reuse mismatched
    // symbols. The sha is NOT persisted inside FileEntry; callers thread it
    // into the hash snapshot (and it saves one extra full read per parsed file).
    const fileSha1 = createHash("sha1").update(source).digest("hex");
    const relPath = relative(repoRoot, filePath);
    const baseName = filePath.split("/").pop() ?? "";
    // Use full-path resolver so multi-dot suffixes like `.gradle.kts` beat
    // single-extension lookups (which would otherwise map to plain Kotlin).
    const language = getLanguageForPath(filePath)
      ?? (baseName.startsWith(".env") ? "config" : "unknown");

    let symbols: CodeSymbol[];
    let effectiveLanguage = language;

    if (language === "markdown") {
      symbols = extractMarkdownSymbols(source, relPath, repoName);
    } else if (language === "prisma") {
      symbols = extractPrismaSymbols(source, relPath, repoName);
    } else if (language === "astro") {
      symbols = extractAstroSymbols(source, relPath, repoName);
    } else if (language === "conversation") {
      symbols = extractConversationSymbols(source, relPath, repoName);
    } else if (language === "sql") {
      // SQL: regex extractor, no tree-sitter. Detect Jinja/dbt templates.
      const hasJinja = /\{\{|\{%|\{#/.test(source);
      if (hasJinja) {
        const stripped = stripJinjaTokens(source);
        symbols = extractSqlSymbols(stripped, relPath, repoName, source);
        effectiveLanguage = "sql-jinja";
      } else {
        symbols = extractSqlSymbols(source, relPath, repoName);
      }
    } else if (language === "config" || language === "text_stub") {
      // text_stub: Swift/Dart/Scala/etc. — indexed as FileEntry but no symbol
      // extraction until a tree-sitter grammar + extractor is added.
      // search_text (ripgrep path) and scan_secrets still work on these files.
      symbols = [];
    } else {
      // Tree-sitter languages (TS/JS/Python/Go/Rust/Java/Ruby/PHP/CSS/Kotlin):
      // dispatch to the worker pool. Synchronously-hung WASM parses kill the
      // worker (terminated on timeout) instead of the MCP server itself.
      // See src/parser/parser-pool.ts for details.
      try {
        symbols = await runTreeSitterParse({ filePath, source, language, relPath, repoName });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[codesift] worker parse failed for ${relPath}: ${message}`);
        return null;
      }
    }

    const entry: FileEntry = {
      path: relPath,
      language: effectiveLanguage,
      symbol_count: symbols.length,
      last_modified: Date.now(),
      mtime_ms: Math.round(fileStat.mtimeMs),
    };

    return { symbols, entry, sha1: fileSha1 };
  } catch (err: unknown) {
    // The path can become a directory between stat and readFile.
    if ((err as NodeJS.ErrnoException | null)?.code === "EISDIR") return null;
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[codesift] Failed to parse ${relative(repoRoot, filePath)}: ${message}`);
    return null;
  }
}

/**
 * Parse files in parallel batches.
 */
export async function parseFiles(
  files: string[],
  repoRoot: string,
  repoName: string,
): Promise<{
  symbols: CodeSymbol[];
  fileEntries: FileEntry[];
  shas: Record<string, string>;
  /**
   * Files that produced no result. Previously these were dropped in silence: `parseOneFile`
   * returns null on ANY throw and the loop below simply skipped falsy results, so a file that
   * failed to parse vanished from the index with nothing in the response to say so. The only
   * trace was a `console.warn`, which under MCP goes to the server's stderr — invisible to the
   * agent that asked. Observed here when a crashing parser worker made a file's symbols
   * disappear and the index reported success.
   */
  failed: string[];
}> {
  const allSymbols: CodeSymbol[] = [];
  const fileEntries: FileEntry[] = [];
  const failed: string[] = [];
  // CRITICAL-1: sha1 of the exact parsed source, keyed by relPath. Carried out
  // of parseOneFile so the snapshot never re-reads (and never races) the file.
  const shas: Record<string, string> = {};

  const concurrency = parseConcurrency();
  for (let i = 0; i < files.length; i += concurrency) {
    const batch = files.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map((filePath) => parseOneFile(filePath, repoRoot, repoName)),
    );

    for (let j = 0; j < results.length; j++) {
      const result = results[j];
      if (result) {
        allSymbols.push(...result.symbols);
        fileEntries.push(result.entry);
        shas[result.entry.path] = result.sha1;
      } else {
        // Pair the null back to its path — the result carries none, which is why the old loop
        // could not have reported this even if it had wanted to.
        failed.push(relative(repoRoot, batch[j] as string));
      }
    }
  }

  return { symbols: allSymbols, fileEntries, shas, failed };
}

// ---------------------------------------------------------------------------
// Dirty propagation — mark caller files stale when a callee signature changes
// ---------------------------------------------------------------------------

/**
 * Compute a hash of a symbol's public interface (name + kind + signature).
 * Body changes don't trigger propagation — only signature changes.
 */
function computeSignatureHash(sym: CodeSymbol): string {
  const key = `${sym.name}|${sym.kind}|${sym.signature ?? ""}`;
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/**
 * Detect signature changes and mark caller files as stale.
 * Returns the set of files marked stale.
 */
export function propagateDirtySignatures(
  oldSymbols: CodeSymbol[],
  newSymbols: CodeSymbol[],
  fileEntries: FileEntry[],
): Set<string> {
  // Build old signature hashes
  const oldHashes = new Map<string, string>();
  for (const sym of oldSymbols) {
    oldHashes.set(sym.id, computeSignatureHash(sym));
  }

  // Find symbols with changed signatures
  const changedSymbolFiles = new Set<string>();
  for (const sym of newSymbols) {
    const oldHash = oldHashes.get(sym.id);
    if (oldHash && oldHash !== computeSignatureHash(sym)) {
      changedSymbolFiles.add(sym.file);
    }
  }

  if (changedSymbolFiles.size === 0) return new Set();

  // Find files that import from changed files (1 level of callers)
  // Use a simple heuristic: check if any symbol source mentions a changed file's name
  const changedBasenames = new Set<string>();
  for (const f of changedSymbolFiles) {
    const base = f.split("/").pop()?.replace(/\.\w+$/, "");
    if (base) changedBasenames.add(base);
  }

  const staleFiles = new Set<string>();
  for (const sym of newSymbols) {
    if (changedSymbolFiles.has(sym.file)) continue; // Don't mark the changed file itself
    if (!sym.source) continue;
    for (const base of changedBasenames) {
      if (sym.source.includes(base)) {
        staleFiles.add(sym.file);
        break;
      }
    }
  }

  // Mark stale in file entries (clear mtime so next index re-parses them)
  for (const entry of fileEntries) {
    if (staleFiles.has(entry.path)) {
      entry.stale = true;
      delete entry.mtime_ms; // Force re-parse on next indexFolder
    }
  }

  return staleFiles;
}

/**
 * Embed symbols using the configured embedding provider.
 *
 * Non-fatal — BM25 search still works if embedding fails, so the indexing path
 * deliberately ignores the result. It is RETURNED rather than only logged
 * because a caller whose whole job is embedding (`embed-child`) must be able to
 * tell failure from success: it used to print its success marker unconditionally
 * after this returned, so a stack overflow that embedded nothing was reported to
 * the parent as a completed run.
 *
 * @returns true when embeddings were written (or there is no provider to write
 *   them with), false when the attempt failed and the reason was logged.
 */
export async function embedSymbols(
  symbols: CodeSymbol[],
  indexPath: string,
  repoName: string,
  config: ReturnType<typeof loadConfig>,
): Promise<boolean> {
  if (!config.embeddingProvider || !indexEmbeddingsEnabled()) return true;

  const embeddingPath = getEmbeddingPath(indexPath);
  const metaPath = getEmbeddingMetaPath(indexPath);
  const partialPath = getPartialEmbeddingPath(indexPath);
  let checkpoint: EmbeddingCheckpoint | null = null;
  try {
    const provider = createEmbeddingProvider(config.embeddingProvider, config);
    const symbolTexts = new Map(symbols.map((s) => [s.id, buildSymbolText(s)]));
    // Not the resident-cache budget: here a file it refuses means every symbol is embedded again.
    // Measured 2026-10-15: rdesigner's 498k vectors at 1024 dims are ~2.0 GB, over the 2,147 MB budget,
    // so each worktree that had cloned them re-embedded all of them — ~$1 per worktree on OpenRouter.
    // The budget never bounded this run's peak anyway: batchEmbed returns a vector for EVERY symbol,
    // loaded or freshly embedded, so a refused file ends at the same size after paying for it.
    const budget = Number.POSITIVE_INFINITY;

    // Vectors from another model are incomparable, and the content hash cannot tell: it covers the
    // TEXT, so an unchanged symbol embedded by the old model passed as current and was kept forever,
    // under a meta rewritten to name the new one. A seeded worktree makes that common — it clones
    // whatever its donor was embedded with. A vector file with NO meta is the same unknown (a crash
    // between the two writes, or a file from before meta existed), so it is not reused either.
    const storedModel = (await loadEmbeddingMeta(metaPath))?.model;
    const reuseMain = storedModel === undefined ? !embeddingFileExists(embeddingPath) : storedModel === provider.model;
    const existing = reuseMain ? await loadEmbeddings(embeddingPath, budget) : new Map<string, Float32Array>();
    // Seed the in-memory hash map from what was stored beside the vectors.
    // Without this the map starts empty on every process, every symbol looks
    // changed, and the whole corpus is re-embedded on each MCP server start.
    // Only from a file actually loaded in THIS call — the per-path map may hold an older load.
    const mainHashes = existing.size > 0 ? contentHashesForPath(embeddingPath) : null;

    // Resume from what a failed or killed run finished — if no other live process owns that file.
    const opened = await EmbeddingCheckpoint.open(partialPath, provider.model);
    if ("busy" in opened) {
      const who = opened.busy === process.pid
        ? "this process is already embedding it and holds"
        : opened.busy > 0 ? `another process (pid ${opened.busy}) holds` : "could not lock";
      console.error(`[codesift] ${repoName}: ${who} the embedding checkpoint — running without one`);
    } else {
      checkpoint = opened;
      const decision = await checkpoint.decide();
      if (decision.note) console.error(`[codesift] ${repoName}: ${decision.note}`);
      if (decision.resume) {
        // The partial gets what the main file left of the budget: two full budgets would be twice
        // the cap the budget exists to enforce.
        const resumed = await loadEmbeddings(partialPath, Math.max(0, budget - residentEmbeddingBytes(existing)));
        for (const [id, vec] of resumed) existing.set(id, vec);
        // NEWER than the main file, so primed first (priming never overwrites).
        primeContentHashes(repoName, contentHashesForPath(partialPath));
        if (resumed.size > 0) console.error(`[codesift] ${repoName}: resuming embedding with ${resumed.size} vectors already done`);
      }
      await checkpoint.prepareForAppend();
    }
    if (mainHashes) primeContentHashes(repoName, mainHashes);

    const embeddings = await batchEmbed(
      symbolTexts, existing,
      (texts) => provider.embed(texts, "document"),
      config.embeddingBatchSize, repoName,
      // Model identity keys the cross-repo cache; a worktree of an already
      // embedded checkout then costs lookups instead of model calls.
      { model: provider.model, dimensions: provider.dimensions },
      checkpoint ? (done) => checkpoint!.append(done) : undefined,
      config.embeddingConcurrency,
    );
    await saveEmbeddings(embeddingPath, embeddings, contentHashesFor(repoName));
    await saveEmbeddingMeta(metaPath, {
      model: provider.model,
      provider: config.embeddingProvider,
      dimensions: provider.dimensions,
      symbol_count: embeddings.size,
      updated_at: Date.now(),
    });
    // Folded into the main file — only now is it safe to drop.
    await checkpoint?.discard();
    embeddingCaches.set(repoName, embeddings);
    recordEmbeddingRun(repoName, true);
    return true;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const progress = checkpoint?.progress;
    const kept = progress && progress.written > 0
      ? ` — ${progress.written} vectors kept, the next run resumes from them`
      : "";
    const lost = progress?.error ? ` (checkpointing failed: ${progress.error})` : "";
    console.error(`[codesift] Embedding failed for ${repoName}: ${message}${kept}${lost}`);
    recordEmbeddingRun(repoName, false, message);
    return false;
  } finally {
    await checkpoint?.release();
  }
}

type ChunkSymbol = Pick<CodeSymbol, "name" | "start_line" | "end_line">;

function chunkInputKey(entry: FileEntry, fileStat: Stats, repoName: string, symbols: ChunkSymbol[]): string | undefined {
  // Match the indexed mtime, and include ctime/inode/size to reject replacements or edits
  // that preserved mtime. Symbol ranges are separate inputs even when file text is unchanged.
  if (entry.mtime_ms !== Math.round(fileStat.mtimeMs)) return undefined;
  return createHash("sha256").update(JSON.stringify([
    repoName, fileStat.dev, fileStat.ino, fileStat.size, fileStat.mtimeMs, fileStat.ctimeMs,
    symbols.map((s) => [s.start_line, s.end_line]),
  ])).digest("hex");
}

/** Read files in parallel batches, reusing complete chunks for unchanged inputs. */
export async function readAndChunkFiles(
  fileEntries: FileEntry[],
  rootPath: string,
  repoName: string,
  symbols?: CodeSymbol[],
  cache?: { path: string; inputs: Map<string, ChunkFileInput> },
): Promise<CodeChunk[]> {
  // A missing checkout is not an empty checkout: never publish a replacement for it.
  if (cache && !(await stat(rootPath)).isDirectory()) {
    throw new Error(`Chunk repository root is not a directory: ${rootPath}`);
  }
  const reusable = cache ? await loadReusableChunks(cache.path) : undefined;
  const symbolsByFile = new Map<string, ChunkSymbol[]>();
  for (const symbol of symbols ?? []) {
    const group = symbolsByFile.get(symbol.file);
    if (group) group.push(symbol);
    else symbolsByFile.set(symbol.file, [symbol]);
  }
  const allChunks: CodeChunk[] = [];
  let missingFiles = 0;
  for (let i = 0; i < fileEntries.length; i += PARSE_CONCURRENCY) {
    const batch = fileEntries.slice(i, i + PARSE_CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map(async (entry) => {
        const fullPath = join(rootPath, entry.path);
        const fileSymbols = symbolsByFile.get(entry.path) ?? [];
        try {
          const key = cache ? chunkInputKey(entry, await stat(fullPath), repoName, fileSymbols) : undefined;
          const hit = reusable?.get(entry.path);
          if (cache && key !== undefined && hit?.input.key === key) {
            cache.inputs.set(entry.path, hit.input);
            return hit.chunks;
          }
          const content = await readFile(fullPath, "utf-8");
          const chunks = chunkBySymbols(entry.path, content, repoName, fileSymbols);
          // Never label chunks with a file identity that changed during the read.
          if (cache && key !== undefined && key === chunkInputKey(entry, await stat(fullPath), repoName, fileSymbols)) {
            cache.inputs.set(entry.path, { key, digest: chunkDigest(chunks) });
          }
          return chunks;
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          console.warn(`[codesift] Failed to read ${entry.path} for chunking: ${message}`);
          // A cache-backed embedding run publishes one complete generation. Do not replace
          // the previous one with a partial (possibly empty) result after an I/O failure.
          if (cache) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
            // An indexed file may have been deleted since the walk. Dropping just its chunks
            // is correct, provided the checkout itself is still available.
            if (!(await stat(rootPath)).isDirectory()) throw err;
            missingFiles++;
          }
          return [];
        }
      }),
    );
    for (const chunks of batchResults) allChunks.push(...chunks);
  }
  if (cache && missingFiles > 0 && missingFiles === fileEntries.length) {
    throw new Error("All indexed chunk source files vanished; re-index before publishing chunks");
  }
  return allChunks;
}

/**
 * Embed file chunks using the configured embedding provider.
 * Non-fatal — symbol-level and BM25 search still work if this fails.
 */
export async function embedChunks(
  fileEntries: FileEntry[],
  rootPath: string,
  repoName: string,
  indexPath: string,
  config: ReturnType<typeof loadConfig>,
  symbols?: CodeSymbol[],
): Promise<boolean> {
  if (!config.embeddingProvider || !indexEmbeddingsEnabled()) return true;

  const chunkPath = getChunkPath(indexPath);
  const chunkEmbeddingPath = getChunkEmbeddingPath(indexPath);
  const partialPath = getPartialChunkEmbeddingPath(indexPath);
  const cacheKey = `${repoName}:chunks`;
  let checkpoint: EmbeddingCheckpoint | null = null;
  try {
    const provider = createEmbeddingProvider(config.embeddingProvider, config);

    // Same three protections the symbol pass has, which this pass lacked: a checkout with nothing of
    // its own starts from its nearest sibling's chunks, vectors are reused by content hash across
    // processes, and each finished batch is checkpointed. Without them every worktree of a large
    // repo re-embedded every chunk, and a restart threw the pass away. Best effort, like the rest.
    try {
      const { cloneChunksFromNearestDonor, donorDistanceText } = await import("./worktree-seed-embeddings.js");
      const cloned = await cloneChunksFromNearestDonor(rootPath, repoName, indexPath, provider.model, fileEntries.length);
      if (cloned.seeded) {
        console.error(
          `[codesift] ${repoName}: cloned chunk vectors from ${cloned.donor} ` +
          `(${donorDistanceText(cloned.distance)}) — embedding only the chunks that differ`,
        );
      } else if (cloned.donor) {
        console.error(`[codesift] ${repoName}: not cloning chunk vectors from ${cloned.donor}: ${cloned.reason}`);
      }
    } catch (err) {
      console.error(
        `[codesift] ${repoName}: chunk clone skipped (${err instanceof Error ? err.message : String(err)}) — embedding from scratch`,
      );
    }

    // Only vectors written by this model, with hashes beside them, can be reused: older generations
    // carry neither, and their chunks are re-embedded once.
    const { reusableChunkManifest } = await import("./worktree-seed-embeddings.js");
    const manifest = await reusableChunkManifest(indexPath, provider.model);
    const main = manifest
      ? await loadChunkVectorsForReuse(chunkEmbeddingPath, manifest)
      : { vectors: new Map<string, Float32Array>(), hashes: new Map<string, number>() };
    const existing = main.vectors;

    const opened = await EmbeddingCheckpoint.open(partialPath, provider.model);
    if ("busy" in opened) {
      const who = opened.busy === process.pid
        ? "this process is already embedding chunks and holds"
        : opened.busy > 0 ? `another process (pid ${opened.busy}) holds` : "could not lock";
      console.error(`[codesift] ${repoName}: ${who} the chunk checkpoint — running without one`);
    } else {
      checkpoint = opened;
      const decision = await checkpoint.decide();
      if (decision.note) console.error(`[codesift] ${repoName}: chunks: ${decision.note}`);
      if (decision.resume) {
        const resumed = await loadChunkVectorsForReuse(partialPath);
        for (const [id, vec] of resumed.vectors) existing.set(id, vec);
        // NEWER than the published generation, so primed first (priming never overwrites).
        primeContentHashes(cacheKey, resumed.hashes);
        if (resumed.vectors.size > 0) {
          console.error(`[codesift] ${repoName}: resuming chunk embedding with ${resumed.vectors.size} vectors already done`);
        }
      }
      await checkpoint.prepareForAppend();
    }
    primeContentHashes(cacheKey, main.hashes);

    const inputs = new Map<string, ChunkFileInput>();
    const allChunks = await readAndChunkFiles(fileEntries, rootPath, repoName, symbols, { path: chunkPath, inputs });

    // Publish even an empty generation: deleting the last chunkable file must remove its vectors.
    {
      const chunkTexts = new Map(allChunks.map((c) => [c.id, c.text]));
      const chunkEmbeddings = await batchEmbed(
        chunkTexts,
        existing,
        (texts) => provider.embed(texts, "document"),
        CHUNK_EMBEDDING_BATCH_SIZE,
        cacheKey,
        // Chunks were the ONLY embedding path that never passed model identity, so they sat
        // outside the cross-repo cache entirely: every worktree re-embedded chunk text that was
        // byte-identical to its parent checkout. Measured 2026-08-09 — chunk embeddings are
        // 8.25 GB across 30 files, the second largest thing in the data dir, and not one byte of
        // it was ever eligible for a lookup. The symbol path ~85 lines above always passed this.
        { model: provider.model, dimensions: provider.dimensions },
        checkpoint ? (done) => checkpoint!.append(done) : undefined,
        config.embeddingConcurrency,
      );
      // A semantic query may have populated the process-wide cache before this
      // re-index. Invalidate before the first publication so a failed second
      // write cannot leave the old generation resident.
      invalidateEmbeddingCache(cacheKey);
      await saveChunkIndex(chunkPath, allChunks, chunkEmbeddingPath, chunkEmbeddings, {
        hashes: contentHashesFor(cacheKey),
        model: provider.model,
      }, inputs);
      // Close the publication window: a query may have loaded the old manifest
      // after the first bump but before the atomic manifest swap.
      invalidateEmbeddingCache(cacheKey);
    }
    // Folded into the published generation — only now is it safe to drop.
    await checkpoint?.discard();
    return true;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const progress = checkpoint?.progress;
    const kept = progress && progress.written > 0
      ? ` — ${progress.written} vectors kept, the next run resumes from them`
      : "";
    const lost = progress?.error ? ` (checkpointing failed: ${progress.error})` : "";
    console.error(`[codesift] Chunk embedding failed for ${repoName}: ${message}${kept}${lost}`);
    return false;
  } finally {
    await checkpoint?.release();
  }
}

// ---------------------------------------------------------------------------
