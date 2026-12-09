export const DEFAULT_KOTLIN_MAX_RESULTS = 100;
export const MAX_KOTLIN_RESULTS = 200;

export interface KotlinResultOptions {
  max_results?: number;
}

/** A per-array cap with a shared truncation flag for the whole response. */
export class KotlinResultLimit {
  readonly max: number;
  truncated = false;

  constructor(max = DEFAULT_KOTLIN_MAX_RESULTS) {
    if (!Number.isInteger(max) || max < 1 || max > MAX_KOTLIN_RESULTS) {
      throw new Error(`max_results must be an integer between 1 and ${MAX_KOTLIN_RESULTS}`);
    }
    this.max = max;
  }

  take<T>(items: T[]): T[] {
    if (items.length <= this.max) return items;
    this.truncated = true;
    return items.slice(0, this.max);
  }

  hasRoom(items: readonly unknown[]): boolean {
    if (items.length < this.max) return true;
    this.truncated = true;
    return false;
  }
}
