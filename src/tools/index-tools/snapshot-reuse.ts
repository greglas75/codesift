/**
 * Decides which walked files keep the symbols the existing index holds and which are parsed again.
 */
import { stat } from "node:fs/promises";
import { relative } from "node:path";
import { collectExtractorVersionMismatches, extractorKeyFor } from "../../storage/index-version.js";
import { EXTRACTOR_VERSIONS } from "../index-shared.js";
import type { FileHashSnapshot } from "../../storage/hash-snapshot.js";
import type { CodeIndex, CodeSymbol, FileEntry } from "../../types.js";
import { drainLegacyHashQueue, sha1OfFile } from "./snapshots.js";

/**
 * Files checked at once. Bounded because a changed mtime reads the whole file; the await between
 * batches is also what lets other requests run during the check of a large repo.
 */
const REUSE_CHECK_CONCURRENCY = 32;

/** Extractor keys that do not decide what a file's symbols are: workspaces are resolved on every run. */
const KEYS_WITHOUT_SYMBOLS = new Set(["monorepo"]);

export interface SnapshotReuse {
  filesToParse: string[];
  keptSymbols: CodeSymbol[];
  keptEntries: FileEntry[];
  /** sha1 of every reused file, by path relative to the root. */
  snapshotFiles: Record<string, string>;
  /** The existing index's symbols by file. */
  symbolsByFile: Map<string, CodeSymbol[]>;
}

type Decision =
  | { reuse: false }
  /** `sha` undefined: the snapshot has none, so it is hashed after the walk, guarded by `mtimeMs`. */
  | { reuse: true; entry: FileEntry; mtimeMs: number; sha: string | undefined };

const PARSE: Decision = { reuse: false };

/**
 * Whether symbols stored for a file of this language came from an older extractor.
 *
 * The run stamps the CURRENT versions on what it writes, so symbols reused by mtime across a version
 * bump would be recorded as output of an extractor that never saw the file.
 */
export function outdatedExtraction(existing: CodeIndex | null): (language: string) => boolean {
  if (!existing) return () => false;
  const outdated = new Set(
    collectExtractorVersionMismatches(existing, { ...EXTRACTOR_VERSIONS })
      .map((mismatch) => mismatch.language)
      .filter((key) => !KEYS_WITHOUT_SYMBOLS.has(key)),
  );
  if (outdated.size === 0) return () => false;
  // A framework key (react, hono, …) names no file language, so it can concern any file.
  const languages = new Set(existing.files.map((file) => extractorKeyFor(file.language)));
  if ([...outdated].some((key) => !languages.has(key))) return () => true;
  return (language) => outdated.has(extractorKeyFor(language));
}

async function decide(
  filePath: string,
  entry: FileEntry | undefined,
  snapSha: string | undefined,
  isOutdated: (language: string) => boolean,
): Promise<Decision> {
  // `stale`: a callee's signature changed, so the file is parsed again whatever its mtime says.
  if (!entry?.mtime_ms || entry.stale || isOutdated(entry.language)) return PARSE;
  let mtimeMs: number;
  try {
    mtimeMs = Math.round((await stat(filePath)).mtimeMs);
  } catch {
    return PARSE; // deleted since the walk — parseFiles reports it
  }
  if (mtimeMs === entry.mtime_ms) return { reuse: true, entry, mtimeMs, sha: snapSha };
  // A touch or a checkout bumps mtime without changing content.
  if (snapSha === undefined || (await sha1OfFile(filePath)) !== snapSha) return PARSE;
  // The entry takes the new mtime: with the old one every later run would hash this file again.
  return { reuse: true, entry: { ...entry, mtime_ms: mtimeMs }, mtimeMs, sha: snapSha };
}

export async function resolveSnapshotReuse(input: {
  files: string[];
  rootPath: string;
  existing: CodeIndex | null;
  oldSnapshot: FileHashSnapshot | null;
}): Promise<SnapshotReuse> {
  const { files, rootPath, existing, oldSnapshot } = input;
  const symbolsByFile = new Map<string, CodeSymbol[]>();
  const result: SnapshotReuse = {
    filesToParse: [], keptSymbols: [], keptEntries: [], snapshotFiles: {}, symbolsByFile,
  };
  if (!existing) {
    result.filesToParse = [...files];
    return result;
  }

  for (const sym of existing.symbols) {
    const list = symbolsByFile.get(sym.file);
    if (list) list.push(sym);
    else symbolsByFile.set(sym.file, [sym]);
  }
  const entryByPath = new Map(existing.files.map((entry) => [entry.path, entry]));
  const isOutdated = outdatedExtraction(existing);
  // Reused files without a sha (an index from before snapshots, or a discarded snapshot): hashed
  // together below, so the snapshot is complete again after one run.
  const legacyHashQueue: Array<{ relPath: string; filePath: string; mtimeMs: number }> = [];

  for (let i = 0; i < files.length; i += REUSE_CHECK_CONCURRENCY) {
    const batch = files.slice(i, i + REUSE_CHECK_CONCURRENCY)
      .map((filePath) => ({ filePath, relPath: relative(rootPath, filePath) }));
    const decisions = await Promise.all(batch.map(({ filePath, relPath }) =>
      decide(filePath, entryByPath.get(relPath), oldSnapshot?.files[relPath], isOutdated)));

    // Applied in walk order, so the stored order does not depend on which stat answered first.
    for (const [j, decision] of decisions.entries()) {
      const { filePath, relPath } = batch[j]!;
      if (!decision.reuse) {
        result.filesToParse.push(filePath);
        continue;
      }
      for (const sym of symbolsByFile.get(relPath) ?? []) result.keptSymbols.push(sym);
      result.keptEntries.push(decision.entry);
      if (decision.sha !== undefined) result.snapshotFiles[relPath] = decision.sha;
      else legacyHashQueue.push({ relPath, filePath, mtimeMs: decision.mtimeMs });
    }
  }

  // A file whose mtime moved while it was hashed is left out, so its sha never pairs with old symbols.
  if (legacyHashQueue.length > 0) {
    Object.assign(result.snapshotFiles, await drainLegacyHashQueue(legacyHashQueue));
  }
  return result;
}
