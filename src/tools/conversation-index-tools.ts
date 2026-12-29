import { readdir, stat, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { extractConversationSymbols } from "../parser/symbol-extractor.js";
import { saveIndex, getIndexPath } from "../storage/index-store.js";
import { registerRepo, resolveConversationRepoName } from "../storage/registry.js";
import { buildBM25IndexYielding } from "../search/bm25.js";
import { saveBM25Index } from "../search/bm25-store.js";
import { loadConfig } from "../config.js";
import { embedSymbols } from "./index-tools.js";
import { setConversationBM25Index } from "./conversation-cache.js";
import { conversationFileEntry, saveSessionStamps, type SessionStamp } from "./conversation-file-stamps.js";
import { conversationsUnchanged, incrementalConversationUpdate } from "./conversation-incremental.js";
import {
  getClaudeConversationProjectPath,
  resolveConversationProjectPath,
} from "./conversation-paths.js";
import type { CodeIndex, CodeSymbol, FileEntry, RepoMeta } from "../types.js";

interface ConversationScan {
  symbols: CodeSymbol[];
  files: FileEntry[];
  stamps: Map<string, SessionStamp>;
  sessions: number;
  turns: number;
  compacted: number;
}

export interface IndexConversationsResult {
  /** Number of JSONL session files found and processed. */
  sessions_found: number;
  /** Total conversation_turn symbols indexed across all sessions. */
  turns_indexed: number;
  /** Number of noise records skipped (tool results, etc.). */
  skipped_noise_records: number;
  /** Number of sessions that contained compacted summaries. */
  compacted_sessions: number;
  /** Wall-clock time for the entire operation (ms). */
  elapsed_ms: number;
  /**
   * True when nothing was re-read because every `.jsonl` matched its recorded mtime.
   *
   * Additive and optional so a caller that does not know about it still reads the counts. It exists
   * because a skip cannot report `compacted_sessions` — that is not stored — and a silent 0 there
   * would be indistinguishable from "scanned, found none".
   */
  /** True when only the changed sessions were re-extracted rather than the whole directory. */
  incremental?: boolean;
  /** How many sessions were re-extracted or dropped on an incremental pass. */
  changed_sessions?: number;
  unchanged?: boolean;
}

/**
 * Index all JSONL conversation session files found in `projectPath`.
 *
 * - Filters to `.jsonl` files only
 * - Processes session files regardless of size
 * - Extracts conversation_turn symbols via `extractConversationSymbols`
 * - Saves to the CodeSift index store and registers in the registry
 * - Caches the BM25 index in module memory for search use
 */
export async function indexConversations(
  projectPath?: string,
  options?: { embed?: boolean },
): Promise<IndexConversationsResult> {
  const startTime = Date.now();
  const rootPath = resolveConversationProjectPath(projectPath);
  const config = loadConfig();

  const { name: repoName, registered } = await resolveConversationRepoName(config.registryPath, rootPath);
  const indexPath = getIndexPath(config.dataDir, rootPath);

  // Nothing detected change, so every call did everything: read every .jsonl, re-extract every turn,
  // rebuild the BM25 index. `autoDiscoverConversations` runs this on server start, and the largest
  // conversation directory here is 160,626 turns / 72 MB of source whose BM25 build alone measures
  // 35.8 s — paid on every spawn, for a directory that usually gained one session or nothing.
  //
  // It is also what made persisting the index pointless: `persistConversationIndex` stamps
  // `updated_at: Date.now()`, so an unconditional rescan invalidated its own cache every time.
  // `embed` is the ONE thing a skip cannot stand in for. Embedding is opt-in and only an explicit
  // `index_conversations` asks for it, so skipping on "the files did not change" silently drops the
  // work the caller invoked the tool to get — the directory being unchanged says nothing about
  // whether its vectors exist. Found by the cross-model review of this release; it is a regression
  // the fast paths introduced, not pre-existing behaviour.
  const wantsEmbed = options?.embed ?? true;
  // An index another directory pushed out of the registry is on disk but cannot be found by name, and
  // its symbols carry the old one: neither shortcut would repair that.
  const fullPass = wantsEmbed || !registered;
  const unchanged = fullPass ? null : await conversationsUnchanged(rootPath, repoName, indexPath);
  if (unchanged) {
    return {
      sessions_found: unchanged.sessions,
      turns_indexed: unchanged.turns,
      skipped_noise_records: 0,
      compacted_sessions: 0,
      elapsed_ms: Date.now() - startTime,
      unchanged: true,
    };
  }

  // Re-extract only the sessions that moved.
  //
  // The skip above covers a directory nothing touched, which is every project except the one being
  // worked in. The ACTIVE project's directory changes on every turn, so for it the skip can never
  // fire — and a full pass over the largest one here measures 156 s (211 sessions, 164,500 turns).
  // `autoDiscoverConversations` runs on every server spawn, so that was paid per session, on one
  // thread, in the process whose event loop is the bottleneck.
  //
  // A conversation log is append-only and sessions are independent files, which is the case
  // `updateBM25ForFile` already exists for: swap the changed file's symbols in place rather than
  // rebuilding the vocabulary for all 164,500 turns.
  // Same reason the skip is gated above: `incrementalConversationUpdate` already refuses when embedding
  // was asked for (its first guard), and this makes that refusal visible at the call site rather than
  // only inside the callee.
  const incremental = fullPass
    ? null
    : await incrementalConversationUpdate(rootPath, repoName, indexPath, options);
  if (incremental) {
    return {
      sessions_found: incremental.sessions,
      turns_indexed: incremental.turns,
      skipped_noise_records: 0,
      // Recomputed from the merged symbols rather than reported as 0. It is one pass over symbols this
      // function already holds, and a silent 0 is indistinguishable from "scanned, found none".
      compacted_sessions: incremental.compacted,
      elapsed_ms: Date.now() - startTime,
      incremental: true,
      changed_sessions: incremental.changed,
    };
  }

  const scan = await scanConversationFiles(rootPath, repoName);
  // Explicit call embeds by default; auto-discovery passes embed:false (see below).
  await persistConversationIndex(rootPath, repoName, indexPath, scan, { embed: wantsEmbed });

  return {
    sessions_found: scan.sessions,
    turns_indexed: scan.turns,
    skipped_noise_records: 0,
    compacted_sessions: scan.compacted,
    elapsed_ms: Date.now() - startTime,
  };
}

async function scanConversationFiles(rootPath: string, repoName: string): Promise<ConversationScan> {
  let entries: string[];
  try {
    entries = await readdir(rootPath);
  } catch {
    entries = [];
  }

  const scan: ConversationScan = { symbols: [], files: [], stamps: new Map(), sessions: 0, turns: 0, compacted: 0 };
  for (const fileName of entries.filter((name) => name.endsWith(".jsonl"))) {
    const filePath = join(rootPath, fileName);

    // Read and extract
    let source: string;
    let stamp: SessionStamp;
    try {
      const { mtimeMs, size } = await stat(filePath);
      stamp = { mtimeMs, size };
      source = await readFile(filePath, "utf-8");
    } catch {
      continue;
    }

    const relPath = relative(rootPath, filePath);
    const symbols = extractConversationSymbols(source, relPath, repoName);

    const turnSymbols = symbols.filter((s) => s.kind === "conversation_turn");
    const summarySymbols = symbols.filter((s) => s.kind === "conversation_summary");

    scan.sessions++;
    scan.turns += turnSymbols.length;
    if (summarySymbols.length > 0) scan.compacted++;
    scan.symbols.push(...symbols);

    scan.files.push(conversationFileEntry(relPath, symbols.length, stamp.mtimeMs));
    scan.stamps.set(relPath, stamp);
  }
  return scan;
}

async function persistConversationIndex(
  rootPath: string,
  repoName: string,
  indexPath: string,
  scan: ConversationScan,
  options?: { embed?: boolean },
): Promise<void> {
  const config = loadConfig();
  // TypeScript engine on purpose: this index is persisted below, and the incremental pass amends that
  // file. A native index has nothing to persist (ADR-006 stage 2), which would turn every later pass
  // into a full one.
  const bm25 = await buildBM25IndexYielding(scan.symbols, { engine: "ts" });
  setConversationBM25Index(repoName, bm25);
  const codeIndex: CodeIndex = {
    repo: repoName,
    root: rootPath,
    symbols: scan.symbols,
    files: scan.files,
    created_at: Date.now(),
    updated_at: Date.now(),
    symbol_count: scan.symbols.length,
    file_count: scan.files.length,
  };
  await saveIndex(indexPath, codeIndex);
  await saveSessionStamps(indexPath, repoName, scan.stamps);
  // Persist the BM25 index beside the code index, with the SAME `codeIndex` object that was just
  // written — `saveBM25Index` stamps its header from it, and `loadBM25Index` refuses a header that
  // disagrees. Writing it here rather than from the search path is what lets a search LOAD the index
  // (4.3x to 20x faster than rebuilding, measured on this machine's three largest conversation
  // directories) instead of tokenising the whole corpus again.
  await saveBM25Index(indexPath, bm25, codeIndex);

  // Embedding conversations is OPT-IN. This used to fire unconditionally and
  // unawaited on every server start (autoDiscoverConversations → here), so each
  // of N concurrent MCP servers began embedding the whole ~/.claude/projects
  // history (6+ GB of JSONL) in the background. The resulting Float32Arrays live
  // OUTSIDE the V8 heap, so --max-old-space-size cannot bound them: a single
  // process was measured at 53 GB RSS, and with one server per editor session
  // that alone exhausted a 128 GB machine.
  //
  // The BM25 index built above is what search_conversations actually needs for
  // lexical hits, and it is cheap. Semantic conversation search now requires an
  // explicit index_conversations call rather than happening behind your back.
  if (options?.embed) {
    embedSymbols(scan.symbols, indexPath, repoName, config).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[codesift] Conversation embedding failed for ${repoName}: ${msg}`);
    });
  }

  const meta: RepoMeta = {
    name: repoName,
    root: rootPath,
    index_path: indexPath,
    symbol_count: scan.symbols.length,
    file_count: scan.files.length,
    updated_at: Date.now(),
  };
  await registerRepo(config.registryPath, meta);
}

/**
 * Retired compatibility shim. Older versions installed a session-end hook into
 * `<projectRoot>/.claude/settings.local.json` that spawned
 * `codesift index-conversations --quiet`. That hook was prone to orphaned
 * background processes, so conversation indexing is now manual.
 */
export async function installSessionEndHook(projectRoot: string): Promise<void> {
  void projectRoot;
}

/**
 * Auto-discover and index conversation files for the current project at startup.
 *
 * Looks up `~/.claude/projects/<encoded-cwd>` for JSONL session files,
 * indexes the directory, then invokes the retired session-end hook shim.
 * Silently does nothing when no conversation
 * directory exists for the project.
 */
export async function autoDiscoverConversations(cwd: string): Promise<void> {
  const conversationsDir = getClaudeConversationProjectPath(cwd);

  try {
    const dirStat = await stat(conversationsDir);
    if (!dirStat.isDirectory()) return;
  } catch {
    return; // Directory doesn't exist — no conversations for this project
  }

  // Index conversations from the discovered directory.
  // Startup path: BM25 only. Embedding 6+ GB of chat history in the background
  // on every server spawn is what blew the machine's RAM.
  await indexConversations(conversationsDir, { embed: false });

  // Install session-end hook
  await installSessionEndHook(cwd);
}
