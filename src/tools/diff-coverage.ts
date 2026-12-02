export interface ChangedPath {
  file: string;
  /** Native Git name-status code, e.g. A, M, D, R100. */
  change: string;
  previous_file?: string;
  uncovered_reason?: string;
}

export interface DiffCoverage {
  status: "empty" | "covered" | "degraded" | "not_analyzed";
  covered: ChangedPath[];
  uncovered: ChangedPath[];
}

export function summarizeDiffCoverage(paths: readonly ChangedPath[]): DiffCoverage {
  const covered = paths.filter((path) => !path.uncovered_reason);
  const uncovered = paths.filter((path) => path.uncovered_reason);
  const status = paths.length === 0 ? "empty"
    : uncovered.length === 0 ? "covered"
    : covered.length === 0 ? "not_analyzed" : "degraded";
  return { status, covered, uncovered };
}
