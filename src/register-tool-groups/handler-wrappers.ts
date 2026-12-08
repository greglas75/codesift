import { runWithRequestContext, currentRequestContext } from "../server-helpers/request-context.js";
/**
 * Reusable, server-agnostic wrappers for MCP tool handlers. Pure module (no
 * server/registration imports) so it composes around any async handler and is
 * unit-testable in isolation.
 */

type AnyArgs = readonly unknown[];

/** Sentinel returned when a wrapped handler exceeds its time budget. */
export interface TimeoutResult {
  status: "timed_out";
  tool?: string;
}

/**
 * Resolve to a `TimeoutResult` if `handler` runs longer than `ms`; otherwise
 * pass its value/rejection straight through. A slow handler that settles after
 * the timeout is swallowed (no unhandled rejection); the timer is cleared on settle.
 */
export function withTimeout<A extends AnyArgs, R>(
  handler: (...args: A) => Promise<R>,
  ms: number,
  toolName?: string,
  allowPartial = false,
): (...args: A) => Promise<R | TimeoutResult> {
  return (...args: A): Promise<R | TimeoutResult> =>
    new Promise<R | TimeoutResult>((resolve, reject) => {
      let settled = false;
      // Answering the client is not the same as stopping the work. Before this
      // controller existed the handler ran on after `timed_out` was returned:
      // measured over one day against a 90-second budget, `scan_secrets`
      // reached 5.1 hours, `find_references` 5.0 and `search_patterns` 4.9 —
      // all of it for a caller that had already given up, and typically
      // alongside the narrower retry the agent issued next.
      const controller = new AbortController();
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        controller.abort();
        resolve(
          toolName !== undefined ? { status: "timed_out", tool: toolName } : { status: "timed_out" },
        );
      }, ms);
      // The signal reaches the code that can act on it (ripgrep, walks) through
      // the ambient request context, so no handler signature has to change.
      // Preserves an existing cwd when one is already in scope.
      const existing = currentRequestContext();
      // Compose with any signal already in scope rather than replacing it: a
      // nested withTimeout, or a future shutdown signal on the context, must
      // not be silently disarmed by the inner one. Either firing cancels.
      const outer = existing?.signal;
      const signal = outer ? AbortSignal.any([outer, controller.signal]) : controller.signal;
      // Reserve time for formatting and transport, with a proportional margin for small budgets.
      const outerAnalysis = existing?.analysisSignal;
      const analysisSignal = allowPartial
        ? AbortSignal.any([
            signal,
            AbortSignal.timeout(Math.floor(ms - Math.min(30_000, ms / 5))),
            ...(outerAnalysis ? [outerAnalysis] : []),
          ])
        : outerAnalysis;
      const run = (): Promise<R> =>
        runWithRequestContext(
          { ...(existing ?? { cwd: process.cwd() }), signal, ...(analysisSignal && { analysisSignal }) },
          () => handler(...args),
        );
      // Attach an onRejected handler so a late rejection after timeout is swallowed (never unhandled).
      run().then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        },
        (err: unknown) => {
          if (settled) return; // abandoned after timeout — swallow.
          settled = true;
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
}

/**
 * A memoizing handler plus the two controls its caller needs to keep the cache
 * honest: `has` (was this call served from cache?) and `evict` (drop the entry
 * for these args).
 */
export interface CachedHandler<A extends AnyArgs, R> {
  (...args: A): Promise<R>;
  /**
   * True iff a call with these args would be served WITHOUT invoking the
   * handler (a completed entry, or an in-flight promise it would join). Lets a
   * caller emit cache-hit telemetry / markers the handler itself can no longer
   * emit (it never runs on a hit). Always false when `keyFn` returns null.
   */
  has: (...args: A) => boolean;
  /**
   * Drop the entry for these args. Needed because an entry is inserted BEFORE
   * the handler settles: a handler that never settles would otherwise pin its
   * pending promise forever, and every later identical call would join it and
   * hang. The caller (which owns the timeout) evicts on timeout so the next call
   * re-invokes. No-op when `keyFn` returns null or nothing is cached.
   */
  evict: (...args: A) => void;
}

const CACHE_TTL_MS = 5 * 60_000;
const CACHE_SWEEP_INTERVAL_MS = 60_000;
type Expiry = { expiresAt: number };

// Use one timer for all caches, and don't keep request-scoped HTTP tool wrappers
// alive just to sweep them. Pending work isn't a completed response and has no TTL.
const expiringCaches = new Set<WeakRef<Map<string, Expiry>>>();
let sweepTimer: ReturnType<typeof setInterval> | undefined;

function pruneExpired(cache: Map<string, Expiry>, now: number): boolean {
  let hasLiveResponse = false;
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(key);
    else if (entry.expiresAt !== Infinity) hasLiveResponse = true;
  }
  return hasLiveResponse;
}

function sweepExpiredResponses(): void {
  const now = performance.now();
  for (const ref of expiringCaches) {
    const cache = ref.deref();
    if (!cache || !pruneExpired(cache, now)) expiringCaches.delete(ref);
  }
  if (expiringCaches.size === 0) {
    clearInterval(sweepTimer);
    sweepTimer = undefined;
  }
}

/**
 * TTL-bounded LRU cache keyed by `keyFn(...args)`. A HIT invokes the handler zero
 * extra times; concurrent same-key calls share ONE in-flight promise (single
 * execution); rejections are NOT cached (entry removed on failure) so failures
 * are retryable, not sticky.
 *
 * `keyFn` may return **null** to mean "this call is not cacheable" — the handler
 * is invoked directly and the result is never memoized. Used when the caller
 * cannot compute a trustworthy version component for the key: memoizing under a
 * key that can never change would pin the entry for the life of the process.
 *
 * `shouldCache` (optional) additionally evicts *resolved* results that must not
 * be memoized — e.g. an error response that a handler RESOLVES rather than
 * rejects (`{ isError: true }`). Without it such a transient failure would stick
 * in the cache until the key changes. In-flight coalescing is preserved:
 * concurrent same-key calls still share the one promise; eviction only runs
 * after it settles.
 */
export function withCache<A extends AnyArgs, R>(
  handler: (...args: A) => Promise<R>,
  keyFn: (...args: A) => string | null,
  maxEntries = 256,
  shouldCache?: (result: R) => boolean,
): CachedHandler<A, R> {
  const cache = new Map<string, Expiry & { pending: Promise<R> }>();
  const cacheRef = new WeakRef(cache);
  const getLiveEntry = (key: string) => {
    const entry = cache.get(key);
    if (entry && entry.expiresAt <= performance.now()) {
      cache.delete(key);
      return undefined;
    }
    return entry;
  };

  const call = (...args: A): Promise<R> => {
    const key = keyFn(...args);
    if (key === null) return handler(...args); // uncacheable call — never memoized
    const hit = getLiveEntry(key);
    if (hit !== undefined) {
      // Refresh recency (LRU): re-insert at the end of Map order.
      cache.delete(key);
      cache.set(key, hit);
      return hit.pending;
    }
    const pending = handler(...args);
    const entry = { pending, expiresAt: Infinity };
    cache.set(key, entry);
    // Drop failed entries on rejection, AND drop resolved-but-uncacheable
    // results (shouldCache=false). The awaiter still sees the outcome via the
    // returned `pending`; this side chain only manages retention.
    pending.then(
      (value) => {
        if (cache.get(key) !== entry) return;
        if (shouldCache && !shouldCache(value)) {
          cache.delete(key);
          return;
        }
        entry.expiresAt = performance.now() + CACHE_TTL_MS;
        expiringCaches.add(cacheRef);
        sweepTimer ??= setInterval(sweepExpiredResponses, CACHE_SWEEP_INTERVAL_MS).unref();
      },
      () => {
        if (cache.get(key) === entry) cache.delete(key);
      },
    );
    if (cache.size > maxEntries) pruneExpired(cache, performance.now());
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value; // evict oldest beyond cap
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return pending;
  };

  return Object.assign(call, {
    has: (...args: A): boolean => {
      const key = keyFn(...args);
      return key !== null && getLiveEntry(key) !== undefined;
    },
    evict: (...args: A): void => {
      const key = keyFn(...args);
      if (key !== null) cache.delete(key);
    },
  });
}

/** Deterministic JSON with recursively sorted object keys (for stable cache keys). */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val: unknown) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(
          Object.entries(val as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : val,
  );
}
