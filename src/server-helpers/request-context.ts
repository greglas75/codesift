import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request working directory.
 *
 * Repo auto-resolution reads the process CWD, which is correct for stdio: the
 * client spawns one server per window and the server inherits that window's
 * directory. The shared HTTP daemon breaks that assumption — it is one process
 * for every client on the machine, started by launchd with CWD `/`. Before this
 * existed, every daemon-served tool call that relied on auto-resolution
 * answered `Repository "local/" not found`, because `resolveRepoFromCwd("/")`
 * matches nothing and falls back to `local/` + basename("/") = "".
 *
 * So the CWD has to travel with the request rather than with the process. It
 * travels in the URL: `setup <client> --http` writes `?cwd=<abs path>` and the
 * daemon runs that session's requests inside this context. stdio callers get an
 * empty store and fall through to `process.cwd()`, exactly as before.
 *
 * A declared directory that no longer exists is not a directory: `cwdProblem` is set and
 * `currentCwd()` throws, because every fallback (the process's directory, a parent of the dead path)
 * names some OTHER repository. client-directory.ts then asks the client for its MCP roots.
 *
 * An HTTP entry is still inherently PER-PROJECT, since one URL carries one directory, unless the
 * client expands a workspace variable into it.
 *
 * AsyncLocalStorage rather than a parameter thread because the consumers sit
 * deep under `wrapTool` — repo resolution, hint generation — and every one of
 * them would otherwise need the value passed through handlers that have no
 * business knowing about transports.
 */

export interface RequestContext {
  /** Directory the calling client is working in, or the unusable value it declared (`cwdProblem`). */
  cwd: string;
  /** Why `cwd` cannot be used. While set, `currentCwd()` throws instead of guessing. */
  cwdProblem?: string;
  /** Said once to the caller: `cwd` did not come from the URL it configured. */
  cwdNote?: string;
  /**
   * Which client is asking, from `?client=` in the URL.
   *
   * Needed because clients disagree about what a good tool list is, and one daemon answers all of
   * them. Codex freezes its list at session start, so anything not offered up front is unreachable
   * for the whole session; Claude Code refreshes on demand and measurably STOPS USING CodeSift when
   * handed the full list (3e1ec6c, adoption down >90%). A single shared answer cannot satisfy both.
   *
   * It travels in the URL for the same reason `cwd` does: stateless serving has no session to have
   * learned it, and the `initialized` notification lands on an instance that never saw `initialize`
   * — measured, it arrives with an empty clientInfo.
   */
  client?: string;
  /**
   * Aborted when the client-facing timeout fires.
   *
   * `withTimeout` used to answer `timed_out` and leave the handler running:
   * measured over one day, `scan_secrets` reached 5.1 hours, `find_references`
   * 5.0 and `search_patterns` 4.9, against a 90-second budget. Nobody was
   * waiting for any of it — and an agent that gets `timed_out` usually retries
   * with a narrower scope, so the abandoned work runs ALONGSIDE its own
   * replacement. That is what put this machine's load average above 600.
   *
   * Carried here rather than threaded through every handler signature: the code
   * that can actually stop (ripgrep, directory walks) sits far below the tool
   * boundary, and ~150 handlers have no business growing a parameter for it.
   */
  signal?: AbortSignal;
  /** Soft stop for analyses that can report work completed before the hard timeout. */
  analysisSignal?: AbortSignal;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Run `fn` with `ctx` visible to `currentCwd()` for its whole async tree. */
export function runWithRequestContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

/**
 * The caller's working directory: the request's when one is in scope, the
 * process's otherwise. The fallback is what keeps stdio behaviour identical.
 *
 * Throws when the request declared a directory that cannot be used: any answer would describe files
 * the caller did not ask about.
 */
export function currentCwd(): string {
  const ctx = storage.getStore();
  if (ctx?.cwdProblem) {
    throw new Error(
      `CodeSift does not know your working directory: the MCP server URL says ?cwd=${ctx.cwd} (${ctx.cwdProblem}). `
      + "Pass `repo=` explicitly now; to fix the entry run `codesift setup <client> --http --project` in the "
      + "project directory (`codesift doctor` lists stale entries).",
    );
  }
  return ctx?.cwd ?? process.cwd();
}

const notesGiven = new Set<string>();
const MAX_NOTES_GIVEN = 256;

/** The request's `cwdNote`, the first time it is asked for; repeats teach agents to skip notes. */
export function takeCwdNote(): string | undefined {
  const note = storage.getStore()?.cwdNote;
  if (!note || notesGiven.has(note)) return undefined;
  // Bounded: at the cap the note repeats, which is the safe direction to fail.
  if (notesGiven.size < MAX_NOTES_GIVEN) notesGiven.add(note);
  return note;
}

/** Which client this request belongs to, when its URL said so. */
export function currentClient(): string | undefined {
  return storage.getStore()?.client;
}

/**
 * The ambient cancellation signal, if a request is in scope.
 *
 * Returns undefined outside a request (CLI, tests) so callers keep their
 * existing behaviour rather than inventing a signal that never fires.
 */
export function currentAbortSignal(): AbortSignal | undefined {
  return storage.getStore()?.signal;
}

export function currentAnalysisSignal(): AbortSignal | undefined {
  return storage.getStore()?.analysisSignal;
}

/** The active request context, if any — lets a wrapper extend it without losing fields. */
export function currentRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/** True when a request context is active — used to tell daemon from stdio. */
export function hasRequestContext(): boolean {
  return storage.getStore() !== undefined;
}
