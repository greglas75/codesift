/**
 * Byte-budget eviction shared by the in-process caches: the ones whose entries live in Rust memory, where
 * V8 cannot see the bytes (native call graph, native vector sets), and the heap ones (code indexes, code
 * BM25, conversation BM25). Each cache prices its own entries; the policy is this file.
 */

/**
 * Which cached entries to drop, oldest first, until the finished ones fit `budget`. `entries` is in
 * use order (oldest first); a build still in flight has no size yet and is neither counted nor
 * dropped, and neither the newest entry nor `keep` is dropped — evicting what a caller just asked for
 * would rebuild it on the next call. So the result can stay over budget when those alone exceed it.
 */
export function entriesOverBudget(
  entries: ReadonlyArray<{ key: string; bytes: number | undefined }>,
  budget: number,
  /** The key the caller is about to return — kept wherever it sits in the order. */
  keep?: string,
): string[] {
  let total = 0;
  for (const e of entries) total += e.bytes ?? 0;
  const out: string[] = [];
  for (const e of entries.slice(0, -1)) {
    if (total <= budget) break;
    if (e.bytes === undefined || e.key === keep) continue;
    out.push(e.key);
    total -= e.bytes;
  }
  return out;
}

/**
 * Apply {@link entriesOverBudget} to a Map kept in use order (a hit re-inserts its key). The newest entry
 * is the one being served and always stays, even alone over budget: dropping it would rebuild and discard
 * it on every call. Return undefined from bytesOf to exclude an entry from this budget.
 * Returns the dropped keys, for callers with state beside the map.
 */
export function evictOverBudget<V>(cache: Map<string, V>, bytesOf: (value: V) => number | undefined, budget: number): string[] {
  const dropped = entriesOverBudget([...cache].map(([key, value]) => ({ key, bytes: bytesOf(value) })), budget);
  for (const key of dropped) cache.delete(key);
  return dropped;
}
