import { parentPort } from "node:worker_threads";

export interface GrammarWarningMessage {
  grammarWarning: { repo: string; filePath: string };
}

const MAX_DETAILED_WARNINGS = 10_000;
const warnedFiles = new Set<string>();
let suppressedWarnings = 0;
let nextSummary = 1;

export function warnAboutGrammarErrors(repo: string, filePath: string): void {
  // Parser workers share the process log, so the parent owns the warning budget.
  if (parentPort) {
    parentPort.postMessage({ grammarWarning: { repo, filePath } } satisfies GrammarWarningMessage);
    return;
  }

  const key = `${repo}\0${filePath}`;
  if (warnedFiles.size < MAX_DETAILED_WARNINGS && !warnedFiles.has(key)) {
    warnedFiles.add(key);
    console.warn(`[ts-extractor] grammar errors detected in ${filePath}; some symbols may be incomplete`);
    return;
  }

  suppressedWarnings++;
  if (suppressedWarnings === nextSummary) {
    console.warn(`[ts-extractor] suppressed ${suppressedWarnings} additional grammar warnings in this process`);
    nextSummary *= 2;
  }
}
