/**
 * Where the calling client works, for the shared HTTP daemon.
 *
 * The directory is declared in the connection URL (`/mcp?cwd=/abs/path`), because statelessness
 * leaves no session to hang it on. A declared directory can stop existing: `setup --http` run inside
 * a git worktree pinned that worktree, and the entry outlived it (57 such entries in one
 * `~/.claude.json`, 2026-12-25). When the declared directory is unusable, and only then, the client is asked for its MCP roots.
 *
 * The rule everything here follows: a daemon that is not sure where the client works answers with an
 * error, never from a repository it guessed. So a root is taken only when the client reports exactly
 * one and it is an existing directory, it is used for that one request, and the response says so.
 */
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { isAbsolute, join, resolve as pathResolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import {
  CLIENT_CAPABILITIES_META_KEY,
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { callNeedsClientDirectory } from "./repo-resolution.js";
import { runWithRequestContext, type RequestContext } from "./request-context.js";

// ---------------------------------------------------------------------------
// The URL
// ---------------------------------------------------------------------------

const warnedCwdValues = new Set<string>();
const MAX_WARNED_CWD_VALUES = 32;

/**
 * Announced once per value: an unusable cwd used to degrade into "no cwd" without a word, and the
 * symptom surfaced far away as `Repository "local/" not found`.
 */
function warnUnusableCwd(value: string, why: string): void {
  // Bounded: the value comes from a URL, so an unbounded set is a memory leak a
  // client could drive. Past the cap we stay quiet rather than grow.
  if (warnedCwdValues.has(value) || warnedCwdValues.size >= MAX_WARNED_CWD_VALUES) return;
  warnedCwdValues.add(value);
  console.error(
    `[codesift] ignoring ?cwd=${value.replace(/[\r\n]/g, " ")} — ${why}. Repo auto-resolution needs the client's MCP roots `
      + "or an explicit repo argument. `codesift doctor` lists entries like this.",
  );
}

/** Expand a leading `~`. `~user` is left alone — it cannot be resolved reliably. */
function expandTilde(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** `problem` is set when the URL names a directory that cannot be used. */
export interface DeclaredCwd {
  cwd: string;
  problem?: string;
}

/**
 * Judge one `?cwd=` value: an absolute path to a real directory, or the reason it is not.
 *
 * Two shapes come from VS Code-derived clients writing `?cwd=${workspaceFolder}`, which is what lets
 * ONE GLOBAL entry serve every project. Both were measured against Cursor 1.0 (2026-08-27):
 *
 *   - `~/DEV/thing` — Cursor expands the variable to a TILDE path. `pathResolve` would expand `~`
 *     against the process cwd (`/` under launchd), so it is expanded here.
 *   - `${workspaceFolder}` verbatim — a window with NO folder open leaves the placeholder in place.
 */
export function inspectCwdValue(value: string): DeclaredCwd {
  if (value.includes("${")) {
    return { cwd: value, problem: "the client did not expand this variable (window with no folder open?)" };
  }
  const expanded = expandTilde(value);
  // Resolving a relative path against the daemon's cwd would silently name the wrong directory.
  if (!isAbsolute(expanded)) return { cwd: value, problem: "not an absolute path" };
  const cwd = pathResolve(expanded);
  try {
    return statSync(cwd).isDirectory() ? { cwd } : { cwd, problem: "not a directory" };
  } catch {
    return { cwd, problem: "no such directory" };
  }
}

/** The directory declared in the URL, or undefined when it declares none. */
export function declaredCwdFromUrl(rawUrl: string): DeclaredCwd | undefined {
  const q = rawUrl.indexOf("?");
  if (q < 0) return undefined;
  const value = new URLSearchParams(rawUrl.slice(q + 1)).get("cwd");
  if (!value) return undefined;
  const declared = inspectCwdValue(value);
  if (declared.problem) warnUnusableCwd(value, declared.problem);
  return declared;
}

/** The declared directory when it is usable. */
export function cwdFromUrl(rawUrl: string): string | undefined {
  const declared = declaredCwdFromUrl(rawUrl);
  return declared && !declared.problem ? declared.cwd : undefined;
}

// ---------------------------------------------------------------------------
// The client's roots
// ---------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

const ROOTS_INPUT_KEY = "codesift_roots";
const ROOTS_ID_PREFIX = "codesift-roots-";
/** A client that supports roots answers at once; one that ignores the question must not hold the call. */
const ROOTS_TIMEOUT_MS = 3_000;

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

/** The one directory a roots answer names, or why it cannot be used. */
export function directoryFromRoots(answer: unknown): { cwd: string } | { problem: string } {
  const roots = asObject(answer)?.["roots"];
  if (!Array.isArray(roots)) return { problem: "the client did not report its workspace roots" };
  if (roots.length !== 1) return { problem: `the client reported ${roots.length} workspace roots, not one` };
  const uri = asObject(roots[0])?.["uri"];
  try {
    const cwd = fileURLToPath(String(uri));
    if (isDirectory(cwd)) return { cwd };
  } catch {
    // Not a file:// URI: reported below.
  }
  return { problem: "the workspace root the client reported is not an existing directory" };
}

function contextFromRoots(base: RequestContext, answer: unknown): RequestContext {
  const found = directoryFromRoots(answer);
  if ("problem" in found) return { ...base, cwdProblem: `${base.cwdProblem}; ${found.problem}` };
  const { cwdProblem, ...rest } = base;
  const note = `CodeSift used your client's workspace root ${found.cwd}, because the ?cwd=${base.cwd} in its `
    + `MCP server URL is unusable (${cwdProblem}). \`codesift doctor\` lists such entries.`;
  return { ...rest, cwd: found.cwd, cwdNote: note };
}

/** Questions sent on a 2025-era stream, waiting for their answer to arrive as a separate POST. */
const pendingRoots = new Map<string, (answer: unknown) => void>();

const sseMessage = (message: unknown): string => `event: message\ndata: ${JSON.stringify(message)}\n\n`;

/** Ask on the call's own SSE stream, which is the only server-to-client channel without a session. */
async function askRootsOnStream(res: ServerResponse): Promise<unknown> {
  const id = ROOTS_ID_PREFIX + randomUUID();
  let done: () => void = () => {};
  try {
    return await new Promise<unknown>((resolve) => {
      done = () => resolve(undefined);
      pendingRoots.set(id, resolve);
      res.once("close", done);
      setTimeout(done, ROOTS_TIMEOUT_MS).unref();
      res.write(sseMessage({ jsonrpc: "2.0", id, method: "roots/list" }));
    });
  } finally {
    res.off("close", done);
    pendingRoots.delete(id);
  }
}

/** Deliver a client's answer to `askRootsOnStream`. True when the message was such an answer. */
function deliverRootsAnswer(message: JsonObject): boolean {
  const id = message["id"];
  if (typeof id !== "string" || !id.startsWith(ROOTS_ID_PREFIX) || "method" in message) return false;
  pendingRoots.get(id)?.(message["result"]);
  return true; // a late answer has nobody waiting, and the MCP handler must not see it either
}

/** The request body, or null when it is larger than the MCP handler itself would accept. */
async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Leaving a plain `for await (… of req)` early destroys the socket, and the 413 with it.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > DEFAULT_MAX_REQUEST_BODY_SIZE) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  // A refused body leaves unread bytes on the socket, so an error never keeps the connection.
  res.writeHead(status, { "content-type": "application/json", ...(status >= 400 ? { connection: "close" } : {}) });
  res.end(JSON.stringify(body));
}

const rpcError = (code: number, message: string) => ({ jsonrpc: "2.0", id: null, error: { code, message } });

export interface McpDispatch {
  /** Answer the request with the MCP handler. */
  node: (parsedBody?: unknown) => Promise<void>;
  /** Same, but return the response instead of writing it. */
  fetch: (parsedBody: unknown, signal: AbortSignal) => Promise<Response>;
}

/**
 * Serve a request whose URL declares an unusable directory.
 *
 * Only a tool call that would resolve its repository from the directory costs a round-trip. The two
 * protocol eras ask differently (both verified against Claude Code 2.1.358):
 *
 *   - 2026-07-28: answer `input_required`; the client repeats the call with the roots attached.
 *   - 2025-era: `roots/list` on the call's SSE stream; the answer arrives as its own POST.
 *
 * Everything else runs in a context whose `currentCwd()` throws, so nothing is resolved by guess.
 */
export async function serveWithUnusableCwd(
  req: IncomingMessage,
  res: ServerResponse,
  declared: DeclaredCwd,
  dispatch: McpDispatch,
): Promise<void> {
  const unknown: RequestContext = { cwd: declared.cwd, cwdProblem: declared.problem ?? "unusable" };
  const serve = (ctx: RequestContext, body?: unknown) => runWithRequestContext(ctx, () => dispatch.node(body));
  if (req.method !== "POST") return serve(unknown);

  const text = await readBody(req);
  if (text === null) return sendJson(res, 413, rpcError(-32000, "Request body too large"));
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return sendJson(res, 400, rpcError(-32700, "Parse error: Invalid JSON"));
  }

  const message = asObject(body);
  if (message && deliverRootsAnswer(message)) {
    res.writeHead(202).end();
    return;
  }
  const params = asObject(message?.["params"]);
  const needsDirectory = message?.["method"] === "tools/call" && message["id"] !== undefined
    && callNeedsClientDirectory(String(params?.["name"]), asObject(params?.["arguments"]) ?? {});
  if (!needsDirectory) return serve(unknown, body);

  const meta = asObject(params?.["_meta"]);
  if (meta?.[PROTOCOL_VERSION_META_KEY] !== undefined) {
    if (!asObject(meta[CLIENT_CAPABILITIES_META_KEY])?.["roots"]) return serve(unknown, body);
    const answers = asObject(params?.["inputResponses"]);
    if (answers) return serve(contextFromRoots(unknown, answers[ROOTS_INPUT_KEY]), body);
    return sendJson(res, 200, {
      jsonrpc: "2.0",
      id: message["id"],
      result: { resultType: "input_required", inputRequests: { [ROOTS_INPUT_KEY]: { method: "roots/list" } } },
    });
  }

  if (!String(req.headers["accept"] ?? "").includes("text/event-stream")) return serve(unknown, body);
  const abort = new AbortController();
  res.once("close", () => abort.abort());
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  try {
    const ctx = contextFromRoots(unknown, await askRootsOnStream(res));
    if (!abort.signal.aborted) {
      const response = await runWithRequestContext(ctx, () => dispatch.fetch(body, abort.signal));
      await writeAsSse(response, res);
    }
  } catch (err) {
    // The head is already sent, so the caller's 500 path cannot answer; an open stream would hang the client.
    const message500 = `Internal error: ${err instanceof Error ? err.message : String(err)}`;
    if (!res.destroyed) res.write(sseMessage({ ...rpcError(-32603, message500), id: message["id"] }));
  } finally {
    res.end();
  }
}

async function writeAsSse(response: Response, res: ServerResponse): Promise<void> {
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    res.write(sseMessage(await response.json()));
    return;
  }
  // `pipeline`, not a write loop: it waits for a slow client instead of buffering the whole result here.
  if (response.body) await pipeline(response.body, res, { end: false });
}
