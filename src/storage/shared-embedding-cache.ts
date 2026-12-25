import { createHash } from "node:crypto";
import { existsSync, mkdirSync, appendFileSync, statSync } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { homedir, totalmem } from "node:os";
import { join } from "node:path";
import { cleanupOrphanTempFiles } from "./_shared.js";

/**
 * Embeddings keyed by CONTENT, shared across every repository.
 *
 * A vector is a pure function of (model, dimensions, text). Nothing about it
 * belongs to a repository — yet embeddings were stored per repo, so the same
 * symbol text was sent to the model once per repo that contained it.
 *
 * That is not a marginal cost here. A linked worktree is a separate repo to
 * CodeSift, and its files are usually IDENTICAL to the checkout it came from:
 * `backlog-wave-1-integration` had 1,799 files and differed from main by zero.
 * With 40 worktrees registered, the same text was embedded up to 40 times.
 *
 * ---------------------------------------------------------------------------
 * v2: fixed-width binary records. Why the format changed (measured 2026-08-09)
 * ---------------------------------------------------------------------------
 *
 * v1 was ndjson, and it had three defects that together made it a wasted
 * optimization — it held **4.56%** of the symbol corpus (36,420 of 798,638
 * vectors) and had not grown since 2026-08-07 despite 35 live processes:
 *
 *  1. `appendSharedCache` accumulated the whole batch into ONE string
 *     (`payload += …`). At ~16,248 bytes per vector line that hits V8's hard
 *     `MAX_STRING_LENGTH` (536,870,888) at exactly **33,042 entries**, throwing
 *     `RangeError: Invalid string length` straight into a bare `catch {}`.
 *     7 of 37 symbol files exceed that ceiling and they hold **64%** of the
 *     corpus, so the repos that would benefit most were the only ones that
 *     silently wrote nothing.
 *  2. Every key was appended whether or not the file already had it: **11.3%**
 *     of lines were repeats.
 *  3. Text encoding. A 768-dim float32 vector is 3,072 bytes; as JSON decimals
 *     it took 16,248. A float32 round-trip of the stored values is bit-exact on
 *     1,300 sampled vectors, so this was pure waste, not precision.
 *
 * Fixing only (1) would have been worse than leaving it broken: the corpus at
 * v1's density projects to **12.1 GB**, against **2.28 GB** at fixed-width
 * float32. The V8 ceiling had been acting as an accidental circuit breaker.
 *
 * v2 record layout, little-endian throughout:
 *
 *     [16 B key][2 B dim][4 B crc32 of the vector bytes][dim*4 B float32 vector]
 *
 * The checksum is not ceremony. Corruption injection against the first draft of this reader
 * (2026-08-09) measured what a record without one costs: two flipped bytes inside a vector were
 * served as a valid embedding — 1000 of 1000 records "read successfully", one of them silently
 * wrong — and 99.417% of a 3,090-byte record was payload that nothing verified. A wrong vector is
 * worse than a missing one: it produces a plausible similarity score instead of a cache miss.
 *
 * It also buys RESYNC. That same pass showed one implausible dim byte at record 10 cost 99% of the
 * file, because the reader stopped rather than guess. With a checksum the reader can skip exactly
 * one record and carry on, and be right about having skipped it.
 *
 * The key is `contentKey`'s 32 hex chars as raw bytes. `dim` is per record
 * rather than in a header because two models with different dimensions can
 * legitimately share this file; a header would force one file per model and a
 * mismatch would be indistinguishable from corruption.
 *
 * Append-only is retained deliberately: concurrent writers are the norm (one
 * process per agent window) and a single `appendFileSync` under `O_APPEND` is
 * the only write that is safe without a lock. Writes are now CHUNKED to a fixed
 * byte budget, on record boundaries, so no buffer approaches any engine limit
 * and a partially-written chunk can never split a record.
 *
 * The file remains DERIVED and safe to delete at any time. That is what makes
 * changing its format cheap: worst case the next index recomputes. There is no
 * v1 migration for the same reason — the old file is simply ignored, and
 * whoever wants the disk back deletes it.
 */

/** Bump when the record layout changes in a way that invalidates old entries. */
const CACHE_VERSION = 2;

/** Bytes of key stored per record — `contentKey` is 32 hex chars = 16 bytes. */
const KEY_BYTES = 16;

/** key + dim + crc, before the vector payload. */
const HEADER_BYTES = KEY_BYTES + 2 + 4;

/**
 * CRC-32 of the vector bytes.
 *
 * Not cryptographic and not meant to be: the threat is a torn write or a flipped bit, not an
 * adversary. 4 bytes on a 3,090-byte record is 0.13% for the difference between "this vector is
 * wrong" and "this vector is wrong and nobody can tell".
 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = (CRC_TABLE[(c ^ (buf[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Largest single `appendFileSync` payload.
 *
 * Bounded so no buffer can approach an engine limit as the corpus grows — the
 * v1 bug was exactly an unbounded accumulator. 8 MiB is ~2,700 vectors at 768
 * dims: few enough syscalls to be irrelevant, small enough that the ceiling is
 * three orders of magnitude away.
 */
const MAX_APPEND_BYTES = 8 * 1024 * 1024;

/** Sanity bound on a decoded dimension, so a corrupt byte cannot request a huge allocation. */
const MAX_DIM = 8192;

/**
 * Ceiling on how much of the cache is held resident, in bytes of vector payload.
 *
 * This bound is not optional decoration. Until the writer was fixed, appends threw
 * `RangeError` above ~33k entries into a bare catch, so the file was accidentally frozen at 4.56%
 * of the corpus and nobody had to think about the read side. Fixing the writer — and adding chunk
 * texts to the same cache — let it grow for real, and `loadSharedCache` materialises EVERY record
 * into a `Map` that no budget governs: measured +1.17 GB RSS and a multi-second event-loop freeze
 * in a long-lived MCP server, on a machine that routinely runs 24–37 codesift processes at once.
 *
 * Stopping early is the correct degradation for this structure. The cache is a write-side
 * optimization whose only failure mode is a cache MISS, so a partially loaded one is still
 * completely correct — it just recomputes more. That is the same contract as an unreadable file.
 *
 * Default is deliberately modest and scales with the machine, matching the embedding/index budgets
 * (`CODESIFT_MAX_EMBEDDING_MEM_MB`, `CODESIFT_MAX_INDEX_CACHE_MB`). Override with
 * `CODESIFT_MAX_SHARED_CACHE_MB`; `0` disables the shared cache read entirely.
 */
function sharedCacheBudgetBytes(): number {
  const raw = process.env["CODESIFT_MAX_SHARED_CACHE_MB"];
  if (raw !== undefined) {
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n) && n >= 0) return n * 1024 * 1024;
  }
  const totalGb = totalmem() / 1024 ** 3;
  const mb = totalGb <= 16 ? 64 : totalGb <= 32 ? 128 : 256;
  return mb * 1024 * 1024;
}

/**
 * Basename of the cache file this build reads and writes.
 *
 * Exported so `prune` can reclaim SUPERSEDED versions without hard-coding a name
 * that would drift on the next format bump: it deletes every `shared-embeddings.*`
 * that is not this one. A format bump otherwise strands the old file forever —
 * nothing opens it and nothing deletes it, because it has no hash prefix for the
 * artifact sweep to match (1.05 GB measured after the v1→v2 bump).
 */
export function currentSharedCacheFilename(): string {
  return `shared-embeddings.v${CACHE_VERSION}.bin`;
}

function cachePath(): string {
  const dataDir = process.env["CODESIFT_DATA_DIR"] ?? join(homedir(), ".codesift");
  return join(dataDir, currentSharedCacheFilename());
}

/**
 * Key for a piece of text under a specific model.
 *
 * The model and dimensions are IN the key: vectors from different models are
 * not interchangeable, and serving one for the other would silently corrupt
 * every similarity score rather than fail. sha256 truncated to 128 bits —
 * collisions at that width are not a practical concern, and the shorter key
 * halves the file size.
 */
export function contentKey(model: string, dimensions: number, text: string): string {
  return createHash("sha256")
    .update(`${model}\0${dimensions}\0${text}`)
    .digest("hex")
    .slice(0, 32);
}

let memory: Map<string, Float32Array> | null = null;
let loadedFrom: string | null = null;
let warnedWriteFailure = false;

/**
 * Read the cache into memory once per process.
 *
 * Missing file, truncated tail, impossible dimension: all skipped. A cache that
 * cannot be read must degrade into "compute it again", never into an error — it
 * is an optimization, and a broken one has to stay invisible.
 *
 * A torn final record is the expected failure, not an exotic one: a writer
 * killed mid-append leaves one. Reading stops at the first record that does not
 * fit in the remaining bytes and keeps everything before it.
 */
export async function loadSharedCache(): Promise<Map<string, Float32Array>> {
  const path = cachePath();
  if (memory && loadedFrom === path) return memory;
  const map = new Map<string, Float32Array>();

  const budget = sharedCacheBudgetBytes();
  if (budget > 0 && existsSync(path)) {
    let handle: FileHandle | undefined;
    let corrupt = 0;
    let skippedTail = false;
    let resident = 0;
    let stoppedAtBudget = false;
    try {
      const size = statSync(path).size;
      // Async open/read: this runs inside the long-lived MCP server, where the
      // synchronous version blocked the event loop for seconds on a file that is
      // now hundreds of megabytes. Nothing here needs to be synchronous — the
      // function has always been async, it just was not using it.
      handle = await open(path, "r");
      // Read in slabs rather than one buffer: the file is expected to outgrow
      // any single comfortable allocation, which is how v1 died.
      const SLAB = 4 * 1024 * 1024;
      let carry = Buffer.alloc(0);
      let offset = 0;

      while (offset < size) {
        const want = Math.min(SLAB, size - offset);
        const buf = Buffer.allocUnsafe(want);
        const { bytesRead: got } = await handle.read(buf, 0, want, offset);
        if (got <= 0) break;
        offset += got;

        const data = carry.length > 0 ? Buffer.concat([carry, buf.subarray(0, got)]) : buf.subarray(0, got);
        let p = 0;
        for (;;) {
          if (p + HEADER_BYTES > data.length) break;
          const dim = data.readUInt16LE(p + KEY_BYTES);
          if (dim === 0 || dim > MAX_DIM) {
            // Cannot know where the next record starts, so this is where reading ends. Say how much
            // was kept: the first draft did this silently, and one bad byte at record 10 cost 99%
            // of the file with no way to notice.
            skippedTail = true;
            p = data.length;
            offset = size;
            break;
          }
          const total = HEADER_BYTES + dim * 4;
          if (p + total > data.length) break; // record spans the slab boundary

          const want = data.readUInt32LE(p + KEY_BYTES + 2);
          if (crc32(data, p + HEADER_BYTES, p + total) !== want) {
            // The length is intact, so the NEXT record's offset is still known: skip exactly this
            // one and keep going. Without the checksum this record would have been served as a
            // valid vector — a wrong embedding produces a plausible score, not a cache miss.
            corrupt++;
            p += total;
            continue;
          }

          if (resident + dim * 4 > budget) {
            // Stop, do not evict. Entries are equally valuable here — there is no recency to
            // exploit, since a key is looked up once per corpus pass — so the cheapest correct
            // policy is to keep the prefix already paid for and let the rest be recomputed.
            stoppedAtBudget = true;
            offset = size;
            break;
          }
          const key = data.subarray(p, p + KEY_BYTES).toString("hex");
          const vec = new Float32Array(dim);
          for (let i = 0; i < dim; i++) vec[i] = data.readFloatLE(p + HEADER_BYTES + i * 4);
          map.set(key, vec);
          resident += dim * 4;
          p += total;
        }
        carry = p < data.length ? Buffer.from(data.subarray(p)) : Buffer.alloc(0);
        // A leftover carry means a record spans the slab boundary — EXCEPT when the budget stop just
        // abandoned the rest of the slab on purpose. Conflating the two made every budget stop also
        // report "stopped early at an unreadable record", which names a corrupt file as the cause of
        // a deliberate limit. Observed on this install 2026-09-27: both messages printed for one
        // clean 12.97 GB file.
        if (carry.length > 0 && !stoppedAtBudget) skippedTail = true;
      }
    } catch {
      // Unreadable — behave as if empty.
    } finally {
      if (corrupt > 0 || skippedTail) {
        console.error(
          `[codesift] shared embedding cache: kept ${map.size} vectors, dropped ${corrupt} failing ` +
            `checksum${skippedTail ? " and stopped early at an unreadable record" : ""}. ` +
            `It is derived — delete ${path} to rebuild.`,
        );
      }
      if (stoppedAtBudget) {
        console.error(
          `[codesift] shared embedding cache: loaded ${map.size} vectors ` +
            `(${(resident / 1024 ** 2).toFixed(0)} MB), stopping at the ` +
            `${(budget / 1024 ** 2).toFixed(0)} MB budget. The rest will be recomputed rather than ` +
            `looked up. Raise CODESIFT_MAX_SHARED_CACHE_MB to trade memory for fewer model calls.`,
        );
      }
      if (handle !== undefined) {
        try {
          await handle.close();
        } catch {
          /* already gone */
        }
      }
    }
  }

  memory = map;
  loadedFrom = path;
  // Guarded at the CALL SITE as well as inside. This function is documented to never throw — "a cache
  // that cannot be read must degrade into 'compute it again', never into an error" — and compaction
  // was added after that promise, outside the try/finally above. Its own internals are guarded, so
  // this is belt-and-braces rather than a known throw; the cross-model review of this release flagged
  // the shape, and the contract is worth more than the one line it costs.
  if (budget > 0) {
    try {
      await compactIfUnreadableTailDominates(path, map, budget);
    } catch {
      // A cache that could not be compacted is a cache that is merely large.
    }
  }
  return map;
}

/**
 * How far past the read budget the file may grow before it is rewritten.
 *
 * Above the budget the reader stops, so every further byte is written and never read again. Two
 * budgets of slack keeps a single oversized append from triggering a rewrite, while bounding the
 * dead tail to roughly the size of the live part.
 */
const COMPACT_ABOVE_BUDGETS = 3;

/**
 * Why there is NO once-per-process guard here, and what that leaves unbounded.
 *
 * Two versions of one existed: a `compacted` boolean, then a `compactedAtSize` high-water mark added
 * after a reviewer pointed out the boolean was the wrong bound for a daemon that runs for days. Both
 * were DEAD CODE, and the second was wrong on top of being dead — it recorded the PRE-compaction size,
 * so a 4 GB file compacted to 256 MB would have needed 4 GB again rather than the 3x-budget threshold
 * its own comment promised.
 *
 * Dead because `loadSharedCache` memoises: the second call returns `memory` and never reaches
 * compaction. That memo IS the once-per-process bound, and a second variable claiming the same job is
 * how a safety property nobody actually has gets believed.
 *
 * What genuinely remains unbounded: a long-lived process compacts at most once, at the moment it first
 * reads the cache, and then appends for the rest of its life without ever looking again. The daemon
 * runs for days. Bounding that needs compaction reachable from the APPEND path — which is synchronous
 * and hot — so it is a design question, recorded in memory/backlog.md rather than papered over with a
 * guard that cannot fire. Each new process still compacts, which is what took 12.97 GB to 270 MB here.
 */


/**
 * Rewrite the file to hold only the records the reader can actually use.
 *
 * The read side stops at `sharedCacheBudgetBytes()` and the write side dedups against the map that
 * read produced — so a key beyond the budget is invisible to every process that opens the file, and
 * gets appended again on the next pass. That is a growth loop, not a slow leak, and it is what the
 * budget's own comment ("a partially loaded cache is still completely correct") did not account for.
 *
 * Measured on this machine 2026-09-27, before this existed:
 *
 *   file                 12.97 GB, 3,309,550 records
 *   read window             268 MB,    87,381 records  — 2.6% of the file
 *   never read            12.70 GB, 3,222,169 records  — 97.4%
 *   duplicates in the tail            1,957,738 records — 60.8% of it
 *   duplicates overall                                   59.2% of the file
 *
 * v1's unconditional append was called a defect at 11.3% repeats. This was five times worse, and
 * arrived by adding a bound to the reader without bounding the writer.
 *
 * Compacting to the resident map cannot lose a usable vector: the budget is derived from RAM (or a
 * pinned env var), so every process reads the SAME prefix, and anything outside it was already
 * unreachable. The rewrite is the conservative direction — it turns bytes nothing could read into
 * bytes nothing needs to store.
 *
 * MISMATCHED BUDGETS, and why this is not guarded: the budget is derived from RAM, so processes on
 * one machine agree and compacting to the prefix cannot remove anything a sibling could read. A
 * process with a PINNED `CODESIFT_MAX_SHARED_CACHE_MB` smaller than that default breaks the premise
 * and truncates the file to its own, smaller prefix. The cross-model review of this release called
 * that data loss; by this module's contract it is a larger cache MISS — the siblings recompute and
 * the file refills — so it is documented rather than blocked. A guard on "an explicit budget is set"
 * was written and reverted: it protects a narrow, within-contract degradation while disabling
 * compaction for anyone who pins the variable machine-wide, which is the normal way to pin it.
 *
 * WHAT IT CAN LOSE, and why that is acceptable: the replacement is built from a map captured before
 * the rename, so records another process appends inside that window are discarded when the rename
 * lands. No lock is taken. That is a genuine TOCTOU, and it is bounded by this module's contract —
 * a lost record is a cache MISS, recomputed on demand, never a wrong vector served. It fires at most
 * once per process and only above the slack, so on a machine running 24-37 codesift processes the
 * expected loss is a handful of recomputations, against the 12.70 GB the window buys back. A lock
 * on a best-effort cache would cost more than the misses do. Raised by two independent reviewers of
 * this release; recorded here so the third does not have to rediscover it.
 */
async function compactIfUnreadableTailDominates(
  path: string,
  map: Map<string, Float32Array>,
  budget: number,
): Promise<void> {
  // An empty map means the read found nothing — a missing file, an unreadable one, or a first run.
  // Rewriting from it would delete a cache this process simply failed to open.
  if (map.size === 0) return;
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    return;
  }
  if (size <= budget * COMPACT_ABOVE_BUDGETS) return;

  // Its temp sibling has no repository hash, so `artifactPattern()` cannot match it and `prune`
  // can never reclaim one — this writer has to sweep its own.
  await cleanupOrphanTempFiles(path);
  // Per-call nonce for consistency with the other two writers. Lower risk here — compaction is gated
  // to fire at most once per process — but three independent spellings of "temp then rename" is how
  // one of them ends up being the one without the guard.
  const temp = `${path}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    const handle = await open(temp, "w");
    try {
      // Batched like `appendSharedCache`, for the same reason: one buffer per record is millions of
      // syscalls, and one buffer for the whole map is the v1 allocation bug rebuilt.
      let batch: Buffer[] = [];
      let batchBytes = 0;
      for (const [key, vec] of map) {
        const rec = encodeRecord(key, vec);
        if (rec === null) continue;
        batch.push(rec);
        batchBytes += rec.length;
        if (batchBytes >= MAX_APPEND_BYTES) {
          await handle.write(Buffer.concat(batch));
          batch = [];
          batchBytes = 0;
        }
      }
      if (batch.length > 0) await handle.write(Buffer.concat(batch));
    } finally {
      await handle.close();
    }
    await rename(temp, path);
    console.error(
      `[codesift] shared embedding cache: rewrote ${(size / 1024 ** 3).toFixed(2)} GB as ` +
        `${map.size} vectors — everything past the ` +
        `${(budget / 1024 ** 2).toFixed(0)} MB read budget was unreachable and was being ` +
        `re-appended on every pass.`,
    );
  } catch {
    // A failed compaction leaves the original in place, which is correct and merely large. A fresh
    // process tries again, which is where a transient cause resolves.
    try {
      await unlink(temp);
    } catch {
      /* already gone */
    }
  }
}

function encodeRecord(key: string, vec: Float32Array): Buffer | null {
  if (key.length !== KEY_BYTES * 2 || !/^[0-9a-f]+$/.test(key) ||
      vec.length === 0 || vec.length > MAX_DIM) return null;
  const rec = Buffer.allocUnsafe(HEADER_BYTES + vec.length * 4);
  rec.write(key, 0, KEY_BYTES, "hex");
  rec.writeUInt16LE(vec.length, KEY_BYTES);
  for (let i = 0; i < vec.length; i++) rec.writeFloatLE(vec[i] as number, HEADER_BYTES + i * 4);
  rec.writeUInt32LE(crc32(rec, HEADER_BYTES, rec.length), KEY_BYTES + 2);
  return rec;
}

/**
 * Append new vectors. Both the file and the in-memory map are updated, so a
 * second repo indexed in the same process hits memory rather than disk.
 *
 * Entries already present are skipped: v1 appended unconditionally and 11.3% of
 * its lines were repeats of a key it already held. Dedup happens against the
 * in-memory map, so it is exact within a process and best-effort across them —
 * which is the same guarantee append-only gave before, at a fraction of the
 * bytes.
 */
export function appendSharedCache(entries: Array<{ key: string; vec: Float32Array }>): void {
  if (entries.length === 0) return;
  const path = cachePath();
  try {
    mkdirSync(join(path, ".."), { recursive: true });

    let batch: Buffer[] = [];
    let batchEntries: Array<{ key: string; vec: Float32Array }> = [];
    const pendingKeys = new Set<string>();
    let batchBytes = 0;
    const flush = (): void => {
      if (batch.length === 0) return;
      // One append per chunk, always ending on a record boundary, so a
      // concurrent writer can interleave BETWEEN records but never inside one.
      appendFileSync(path, Buffer.concat(batch));
      if (memory) {
        for (const { key, vec } of batchEntries) memory.set(key, vec);
      }
      batch = [];
      batchEntries = [];
      pendingKeys.clear();
      batchBytes = 0;
    };

    for (const { key, vec } of entries) {
      const normalizedKey = key.toLowerCase();
      if (memory?.has(normalizedKey) || pendingKeys.has(normalizedKey)) continue;
      const rec = encodeRecord(normalizedKey, vec);
      if (!rec) continue;
      if (batchBytes + rec.length > MAX_APPEND_BYTES) flush();
      batch.push(rec);
      batchEntries.push({ key: normalizedKey, vec });
      pendingKeys.add(normalizedKey);
      batchBytes += rec.length;
    }
    flush();
  } catch (err) {
    // A cache that cannot be written must not fail the indexing run — but v1's
    // silence is how a total write failure went unnoticed for days while the
    // cache held 4.56% of the corpus. Say it once per process.
    if (!warnedWriteFailure) {
      warnedWriteFailure = true;
      console.error(
        `[codesift] shared embedding cache is not being written (${(err as Error).message}). ` +
          `Indexing continues; embeddings will be recomputed per repo.`,
      );
    }
  }
}

/** Test-only: forget the in-memory copy so a fresh path is picked up. */
export function resetSharedCacheForTesting(): void {
  memory = null;
  loadedFrom = null;
  warnedWriteFailure = false;
}
