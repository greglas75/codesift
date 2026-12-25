import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { extractConversationSymbols } from "../parser/symbol-extractor.js";
import { loadIndex, loadIndexSummary, saveIncremental, removeFileFromIndex } from "../storage/index-store.js";
import { registerRepo } from "../storage/registry.js";
import { updateBM25ForFile } from "../search/bm25.js";
import { loadBM25Index, saveBM25Index } from "../search/bm25-store.js";
import { loadConfig } from "../config.js";
import { setConversationBM25Index } from "./conversation-cache.js";
import {
  conversationFileEntry, hasSizeFor, loadSessionStamps, saveSessionStamps, sessionChanged, statSession,
  type SessionStamp,
} from "./conversation-file-stamps.js";
import type { CodeIndex, CodeSymbol, FileEntry, RepoMeta } from "../types.js";

/**
 * Counts from the stored index when no session file changed, otherwise null.
 *
 * Compares the SET of `.jsonl` files and each one's mtime and size against what was recorded.
 * An appended turn moves the mtime; a rewrite that kept the mtime usually changes the size; a new session
 * adds a path; a deleted one removes it. Any of those, or a summary that cannot be read, means rescan — the
 * conservative direction, since the cost of rescanning is time and the cost of skipping wrongly is
 * a search that cannot see a conversation.
 *
 * `compacted_sessions` is not stored and cannot be recovered here, so a skip reports 0 for it rather
 * than a number it would have to invent; `unchanged: true` in the result says which kind of answer
 * this is.
 */
export async function conversationsUnchanged(
  rootPath: string,
  repoName: string,
  indexPath: string,
): Promise<{ sessions: number; turns: number } | null> {
  let summary: Awaited<ReturnType<typeof loadIndexSummary>>;
  try {
    summary = await loadIndexSummary(indexPath);
  } catch {
    return null;
  }
  if (!summary || summary.files.length === 0) return null;

  let entries: string[];
  try {
    entries = (await readdir(rootPath)).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return null;
  }
  if (entries.length !== summary.files.length) return null;

  const recorded = new Map<string, number>();
  for (const file of summary.files) {
    const mtime = file.mtime_ms ?? 0;
    // An index written before mtimes were recorded cannot be compared — rescan rather than guess.
    if (mtime === 0) return null;
    recorded.set(file.path, mtime);
  }

  const recordedStamps = await loadSessionStamps(indexPath, repoName);
  const stamps = new Map<string, SessionStamp>();
  let sizesMissing = false;
  for (const name of entries) {
    const expected = recorded.get(name);
    if (expected === undefined) return null;
    let now: SessionStamp;
    try {
      now = await statSession(rootPath, name);
    } catch {
      return null;
    }
    const stamp = recordedStamps.get(name);
    if (sessionChanged(expected, stamp, now)) return null;
    if (!hasSizeFor(stamp, now)) sizesMissing = true;
    stamps.set(name, now);
  }
  // An index written before sizes were recorded gets them here, so it is protected from now on
  // without being rebuilt.
  if (sizesMissing) await saveSessionStamps(indexPath, repoName, stamps);

  // Indexed SYMBOLS, which is turns plus one `conversation_summary` per compacted session. The split
  // is not stored per file, and loading every symbol to recover it would cost more than this whole
  // skip saves — so the number is named honestly on `unchanged` rather than silently differing from a
  // scanned pass by the compacted count.
  let symbols = 0;
  for (const file of summary.files) symbols += file.symbol_count;
  return { sessions: summary.files.length, turns: symbols };
}

/**
 * Largest share of a conversation directory that is still worth amending file by file.
 *
 * Measured 2026-09-27 on a 15,838-symbol / 788-session index, amending against one clean
 * `buildBM25Index` (4,211 ms):
 *
 *     5%   39 files    183 ms   amend wins  x22.96
 *    25%  197 files    200 ms   amend wins  x21.00
 *    50%  394 files  1,639 ms   amend wins   x2.57
 *    75%  591 files 14,037 ms   REBUILD wins x0.30
 *   100%  788 files 22,888 ms   REBUILD wins x0.18
 *
 * The crossover is between 50% and 75%, and the amend cost grows SUPERLINEARLY — each amended file is
 * a remove-then-add over the postings maps every other file shares, so the churn compounds. That is
 * why the bound is conservative rather than set at the crossover: past it the penalty is not a few
 * percent, it is 5x.
 *
 * `centrality` is NOT a reason for this bound, though an earlier version of this comment said it was:
 * a conversation index has **zero** centrality entries (measured on two of them), because there is no
 * import graph in a chat log. `compacted_sessions` is not a reason either any more — it is recomputed
 * from the merged symbols.
 */
const CONVERSATION_AMEND_MAX_SHARE = 0.5;

/**
 * Swap the changed sessions into the stored index, or null when that cannot be done safely.
 *
 * Returns null — meaning "fall back to a full pass" — whenever anything is not certainly known: no
 * stored index, an index written before mtimes were recorded, no persisted BM25 index to amend, or
 * too much of the directory changed for amending to be cheaper than rebuilding. Falling back is
 * always correct; amending on a wrong assumption produces an index that searches cleanly and is
 * missing turns.
 *
 * Embeddings deliberately stay on the full path. They are opt-in, they are the expensive part when
 * enabled, and an incremental embed needs its own per-symbol accounting rather than a file-level one.
 */
export async function incrementalConversationUpdate(
  rootPath: string,
  repoName: string,
  indexPath: string,
  options?: { embed?: boolean },
): Promise<{ sessions: number; turns: number; changed: number; compacted: number } | null> {
  if (options?.embed) return null;

  let stored: CodeIndex | null;
  try {
    stored = await loadIndex(indexPath);
  } catch {
    return null;
  }
  if (!stored || stored.files.length === 0 || stored.symbols.length === 0) return null;

  let entries: string[];
  try {
    entries = (await readdir(rootPath)).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return null;
  }

  const recorded = new Map<string, FileEntry>();
  for (const file of stored.files) {
    if ((file.mtime_ms ?? 0) === 0) return null;
    recorded.set(file.path, file);
  }

  const present = new Set(entries);
  const removed = [...recorded.keys()].filter((path) => !present.has(path));
  const recordedStamps = await loadSessionStamps(indexPath, repoName);
  const stamps = new Map<string, SessionStamp>();
  const changed: Array<{ path: string; mtimeMs: number }> = [];
  for (const name of entries) {
    let now: SessionStamp;
    try {
      now = await statSession(rootPath, name);
    } catch {
      return null;
    }
    stamps.set(name, now);
    if (sessionChanged(recorded.get(name)?.mtime_ms, recordedStamps.get(name), now)) {
      changed.push({ path: name, mtimeMs: now.mtimeMs });
    }
  }
  if (changed.length === 0 && removed.length === 0) return null; // the caller's skip already handled this

  // Past this share of the directory, amending stops being cheaper than one clean pass: every amended
  // file costs a remove-then-add over the shared postings maps, which churns the vocabulary, while a
  // full build ingests each symbol once. The bound is measured, not guessed — see
  // CONVERSATION_AMEND_MAX_SHARE.
  if (changed.length + removed.length > Math.max(1, Math.floor(entries.length * CONVERSATION_AMEND_MAX_SHARE))) {
    return null;
  }

  const bm25 = await loadBM25Index(indexPath, stored);
  if (!bm25) return null;

  const symbolsByFile = new Map<string, CodeSymbol[]>();
  for (const symbol of stored.symbols) {
    const list = symbolsByFile.get(symbol.file);
    if (list) list.push(symbol);
    else symbolsByFile.set(symbol.file, [symbol]);
  }

  const files = new Map(recorded);
  for (const path of removed) {
    updateBM25ForFile(bm25, path, []);
    symbolsByFile.delete(path);
    files.delete(path);
  }
  for (const { path, mtimeMs } of changed) {
    let source: string;
    try {
      source = await readFile(join(rootPath, path), "utf-8");
    } catch {
      return null;
    }
    const symbols = extractConversationSymbols(source, path, repoName);
    updateBM25ForFile(bm25, path, symbols);
    symbolsByFile.set(path, symbols);
    files.set(path, conversationFileEntry(path, symbols.length, mtimeMs));
  }

  const mergedSymbols: CodeSymbol[] = [];
  let compacted = 0;
  let turns = 0;
  for (const list of symbolsByFile.values()) {
    mergedSymbols.push(...list);
    // `turns_indexed` counts TURNS, and a compacted session also carries one `conversation_summary`
    // symbol. Reporting `mergedSymbols.length` over-counted by exactly the number of compacted
    // sessions — 15,894 against the full path's 15,887 on this machine, with compacted = 7.
    for (const symbol of list) {
      if (symbol.kind === "conversation_turn") turns++;
      else if (symbol.kind === "conversation_summary") compacted++;
    }
  }
  const mergedFiles = [...files.values()];

  // Write only the rows that moved. `saveIndex` rewrites every symbol of the repo: measured on a
  // 15,838-symbol conversation index, 1,494 ms against **0-1 ms** for `saveIncremental` on one file —
  // and the whole point of this path is that two sessions changed. Deletions go through
  // `removeFileFromIndex`, which also drops the `files[]` row; `saveIncremental` would leave it.
  for (const path of removed) await removeFileFromIndex(indexPath, path);
  for (const { path } of changed) {
    await saveIncremental(indexPath, path, symbolsByFile.get(path) ?? [], files.get(path));
  }

  // Both writers stamp `updated_at` themselves, so the value has to be read back rather than assumed:
  // the BM25 header must carry what the database now says, or every later search rejects the file and
  // rebuilds — the exact state this path exists to leave behind.
  //
  // The value alone does not say WHOSE write it is. Another process that indexed a session since
  // `stored` was loaded is in the database but not in `bm25`, and stamping its timestamp here would
  // make every search accept a BM25 file that cannot find that session. So the rows must be exactly
  // the ones this pass expects; otherwise a full pass rebuilds from disk. A write landing after this
  // read moves `updated_at` past the header, which only costs a rebuild.
  let written: Awaited<ReturnType<typeof loadIndexSummary>>;
  try {
    written = await loadIndexSummary(indexPath);
  } catch {
    return null; // cannot prove what the index says; a full pass will rewrite both consistently
  }
  if (!written || !hasExactlyTheseFiles(written.files, files)) return null;
  await saveSessionStamps(indexPath, repoName, stamps);
  const updatedAt = written.updated_at;
  const codeIndex: CodeIndex = {
    repo: repoName,
    root: rootPath,
    symbols: mergedSymbols,
    files: mergedFiles,
    created_at: stored.created_at,
    updated_at: updatedAt,
    symbol_count: mergedSymbols.length,
    file_count: mergedFiles.length,
  };
  await saveBM25Index(indexPath, bm25, codeIndex);
  setConversationBM25Index(repoName, bm25, codeIndex.updated_at);
  const meta: RepoMeta = {
    name: repoName,
    root: rootPath,
    index_path: indexPath,
    symbol_count: codeIndex.symbol_count,
    file_count: codeIndex.file_count,
    updated_at: codeIndex.updated_at,
  };
  await registerRepo(loadConfig().registryPath, meta);

  return {
    sessions: mergedFiles.length,
    turns,
    changed: changed.length + removed.length,
    compacted,
  };
}

function hasExactlyTheseFiles(stored: readonly FileEntry[], expected: ReadonlyMap<string, FileEntry>): boolean {
  return stored.length === expected.size && stored.every((row) => {
    const mine = expected.get(row.path);
    return mine !== undefined && mine.mtime_ms === row.mtime_ms && mine.symbol_count === row.symbol_count;
  });
}
