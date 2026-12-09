import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 20;

/** Capture the Hub's file digest before leaving its origin. CDN ETags can be opaque. */
export async function fetchModelResponse(
  url: string,
  signal: AbortSignal,
): Promise<{ response: Response; digest: string | undefined }> {
  let target = new URL(url);
  const { origin } = target;
  let digest: string | undefined;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (target.protocol !== "https:") {
      throw new Error(`ensureModelFile: model download must use HTTPS — ${url}`);
    }
    const response = await fetch(target.href, { signal, redirect: "manual" });
    const redirect = REDIRECT_STATUSES.has(response.status);
    if (digest === undefined && target.origin === origin && (response.ok || redirect)) {
      const etag = response.headers.get("x-linked-etag") ?? (response.ok ? response.headers.get("etag") : null);
      digest = /^(?:W\/)?("?)([\da-f]{40}|[\da-f]{64})\1$/i.exec(etag ?? "")?.[2]?.toLowerCase();
    }

    if (!redirect) return { response, digest };

    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location || !URL.canParse(location, target)) {
      throw new Error(`ensureModelFile: invalid model redirect location — ${url}`);
    }
    target = new URL(location, target);
    if (target.origin !== origin && digest === undefined) {
      throw new Error(`ensureModelFile: missing verifiable Hugging Face ETag — ${url}`);
    }
  }
  throw new Error(`ensureModelFile: too many model redirects — ${url}`);
}

/** LFS ETags are raw SHA-256; regular Git files use the Git blob hash. */
export async function verifyModelDigest(path: string, byteLength: number, digest: string, url: string): Promise<void> {
  const isGitBlob = digest.length === 40;
  const hash = createHash(isGitBlob ? "sha1" : "sha256");
  if (isGitBlob) hash.update(`blob ${byteLength}\0`);
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest("hex") !== digest) {
    throw new Error(`ensureModelFile: checksum mismatch for ${url}`);
  }
}
