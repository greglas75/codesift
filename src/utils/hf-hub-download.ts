// HuggingFace Hub model-file download + local cache utility.
// Atomic write: streams to <final>.tmp.<pid>.<seq>, then renames.
// Cache hit: returns immediately if the final path already exists.
// Concurrency: concurrent calls for the same finalPath share one download.

import { mkdir, rename, unlink } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { pumpToFile } from "./hf-download-stream.js";
import { fetchModelResponse, verifyModelDigest } from "./hf-download-integrity.js";

export const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024; // 500 MB
export const DOWNLOAD_TIMEOUT_MS = 30_000;

const DEFAULT_HF_BASE = "https://huggingface.co";

// CRITICAL-1 fix: monotonic counter for unique tmp paths within the process
let tmpSeq = 0;

// CRITICAL-1 fix: in-process dedup — second concurrent call for same file awaits first
const inflight = new Map<string, Promise<string>>();

function slugify(modelId: string): string {
  // Injective: percent-encode "%" and "/" so any two distinct modelIds produce distinct slugs.
  // "%" → "%25" first (must come before the "/" encoding), "/" → "%2F".
  // Result is FS-safe on all major platforms and human-readable.
  return modelId.replaceAll("%", "%25").replaceAll("/", "%2F");
}

function validateInput(modelId: string, filename: string): void {
  if (!modelId || !modelId.trim())
    throw new Error("ensureModelFile: modelId must not be empty");
  if (!filename || !filename.trim())
    throw new Error("ensureModelFile: filename must not be empty");
  if (modelId.includes("..") || modelId.startsWith("/"))
    throw new Error(`ensureModelFile: invalid modelId — path traversal rejected: "${modelId}"`);
  if (filename.includes("..") || filename.startsWith("/"))
    throw new Error(`ensureModelFile: invalid filename — path traversal rejected: "${filename}"`);
  // FIX-1: model files are root-level; "/" in filename would silently create un-mkdir'd subpaths
  if (filename.includes("/"))
    throw new Error(`ensureModelFile: invalid filename — must not contain path separators: "${filename}"`);
}

/**
 * The Hub to download from: huggingface.co, or the mirror named by HF_ENDPOINT (the
 * huggingface_hub convention). A mirror gets the same rules as the Hub — HTTPS only, and no
 * file without a digest from the configured origin that matches the bytes. That digest is the
 * mirror's own claim, so setting HF_ENDPOINT means trusting the mirror. No token is ever sent.
 * The rejected value is not echoed: it may carry credentials.
 */
function resolveHubBase(): string {
  const configured = process.env["HF_ENDPOINT"]?.trim();
  if (!configured) return DEFAULT_HF_BASE;
  const url = URL.canParse(configured) ? new URL(configured) : null;
  if (url?.protocol !== "https:" || url.username || url.password || /[?#]/.test(configured)) {
    throw new Error("ensureModelFile: HF_ENDPOINT must be an https URL without credentials, query or fragment");
  }
  return url.href.replace(/\/+$/, "");
}

/**
 * Cache directory for one model. Mirror downloads are kept apart: their digest is the mirror's
 * own claim, so they must not be served once HF_ENDPOINT is removed or changed.
 */
function modelCacheDir(cacheDir: string, modelId: string): string {
  const base = resolveHubBase();
  if (base === DEFAULT_HF_BASE) return join(cacheDir, slugify(modelId));
  const mirror = createHash("sha256").update(base).digest("hex").slice(0, 16);
  return join(cacheDir, `mirror-${mirror}`, slugify(modelId));
}

/** Returns true when `path` exists AND has size > 0. */
function isCacheValid(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    return statSync(path).size > 0;
  } catch {
    return false;
  }
}

async function downloadToCache(
  modelId: string,
  filename: string,
  cacheDir: string,
  opts?: { timeoutMs?: number; maxBytes?: number; inactivityMs?: number },
): Promise<string> {
  validateInput(modelId, filename);

  const modelDir = modelCacheDir(cacheDir, modelId);
  const finalPath = join(modelDir, filename);

  // FIX-4: cache hit only valid when file is non-empty
  if (isCacheValid(finalPath)) {
    return finalPath;
  }

  await mkdir(modelDir, { recursive: true });

  const url = `${resolveHubBase()}/${modelId}/resolve/main/${filename}`;
  const timeoutMs = opts?.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const maxBytes = opts?.maxBytes ?? MAX_DOWNLOAD_BYTES;
  const inactivityMs = opts?.inactivityMs;

  // Use a manual AbortController so we can cancel ONLY the connect phase (headers).
  // AbortSignal.timeout() would bound the entire response consumption including body
  // streaming, which breaks large-but-active downloads that take >timeoutMs total.
  // Instead: start the timer before fetch(), clear it after the final response headers arrive,
  // and rely on pumpToFile's per-chunk inactivity logic for the body phase.
  const ctrl = new AbortController();
  const connectTimer = setTimeout(
    () => ctrl.abort(new Error(`ensureModelFile: connect timeout after ${timeoutMs}ms — ${url}`)),
    timeoutMs,
  );

  const { response, digest } = await fetchModelResponse(url, ctrl.signal)
    .finally(() => clearTimeout(connectTimer));

  if (!response.ok) {
    throw new Error(
      `ensureModelFile: HTTP ${response.status} ${response.statusText} — failed to download ${url}`,
    );
  }

  // FIX-3: if fetch auto-decompressed the body, content-length reflects the compressed size.
  // In that case, skip both the pre-check and the completeness verification.
  const contentEncoding = response.headers.get("content-encoding");
  const isCompressed =
    contentEncoding !== null &&
    contentEncoding.toLowerCase() !== "identity";

  // Cap check via content-length header (before reading body)
  const contentLengthHeader = response.headers.get("content-length");
  let contentLength: number | null = null;
  if (!isCompressed && contentLengthHeader !== null) {
    const bytes = parseInt(contentLengthHeader, 10);
    if (!isNaN(bytes)) {
      if (bytes > maxBytes) {
        throw new Error(
          `ensureModelFile: content-length ${bytes} exceeds 500 MB cap (${maxBytes} bytes) for ${url}`,
        );
      }
      contentLength = bytes;
    }
  }

  const body = response.body;
  if (!body) throw new Error(`ensureModelFile: response body is null for ${url}`);
  if (digest === undefined) {
    await body.cancel();
    throw new Error(`ensureModelFile: missing verifiable Hugging Face ETag — ${url}`);
  }

  // CRITICAL-1 fix: unique tmp path using pid + monotonic sequence
  const tmpPath = `${finalPath}.tmp.${process.pid}.${++tmpSeq}`;

  try {
    const bytesWritten = await pumpToFile(body, tmpPath, {
      maxBytes,
      expectedLength: contentLength,
      url,
      ...(inactivityMs !== undefined && { inactivityMs }),
    });
    // Model/tokenizer files are never legitimately empty — treat 0-byte result as a
    // download failure so the caller re-downloads rather than caching a useless file.
    if (bytesWritten === 0) {
      throw new Error(`ensureModelFile: empty download (0 bytes) — ${url}`);
    }
    await verifyModelDigest(tmpPath, bytesWritten, digest, url);
    await rename(tmpPath, finalPath);
  } catch (err: unknown) {
    // Clean up partial / tmp file before rethrowing
    try { await unlink(tmpPath); } catch { /* already gone */ }
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof Error && err.message.includes("ensureModelFile:")) throw err;
    throw new Error(`ensureModelFile: download failed — ${msg}`, { cause: err });
  }

  return finalPath;
}

export async function ensureModelFile(
  modelId: string,
  filename: string,
  cacheDir: string,
  opts?: { timeoutMs?: number; maxBytes?: number; inactivityMs?: number },
): Promise<string> {
  // Fast-path validation (throws synchronously via rejected promise before map lookup)
  validateInput(modelId, filename);

  const modelDir = modelCacheDir(cacheDir, modelId);
  const finalPath = join(modelDir, filename);

  // FIX-4: cache hit only valid when file is non-empty
  if (isCacheValid(finalPath)) {
    return finalPath;
  }

  // CRITICAL-1 fix: deduplicate concurrent in-process downloads for the same file
  const existing = inflight.get(finalPath);
  if (existing) return existing;

  let promise: Promise<string>;
  promise = downloadToCache(modelId, filename, cacheDir, opts).finally(() => {
    if (inflight.get(finalPath) === promise) inflight.delete(finalPath);
  });

  inflight.set(finalPath, promise);
  return promise;
}
