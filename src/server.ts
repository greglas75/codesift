#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport, serveStdio } from "@modelcontextprotocol/server/stdio";
import { millisSinceLastActivity, releaseCachedIndexes } from "./tools/index-tools/state.js";
import { loadConfig } from "./config.js";
import {
  registerTools,
  enableFrameworkToolBundle,
  frontLoadHiddenToolsForFrozenHost,
  shouldFrontLoadHiddenTools,
} from "./register-tools.js";
import { autoDiscoverConversations } from "./tools/conversation-tools.js";
import { autoIndexCurrentRepo } from "./tools/index-tools.js";
import { maybePrintFirstRunNotice } from "./storage/telemetry/config.js";
import { startTelemetryTimer } from "./storage/telemetry/uploader.js";
import { resolveInstructions } from "./instructions.js";
import { setupHooksForPlatform } from "./cli/setup.js";
import { detectPlatform, detectPlatformFromClientInfo, type HookPlatform } from "./cli/platform.js";
import { createRequire } from "node:module";
import { timingSafeEqual } from "node:crypto";
import { resolve as pathResolve, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { statSync } from "node:fs";
import { readVitals, classifyVitals, startVitals } from "./server-helpers/health-vitals.js";
import { nativeStatus } from "./native/index.js";
import { embeddingHealthAlert, embeddingHealthSnapshot } from "./storage/embedding-health.js";
import { fileURLToPath } from "node:url";
import { isLoopbackHost } from "./utils/loopback.js";
import { runWithRequestContext } from "./server-helpers/request-context.js";
import { envelopeClientName, observeInbound } from "./server-helpers/stdio-envelope.js";
import { enableShownSourceLedger } from "./server-helpers/shown-source.js";
import { installStdioDiagnostics } from "./server-helpers/stdio-diagnostics.js";

// Re-export for test compatibility
export { buildResponseHint, resetSessionState } from "./server-helpers.js";
export { resetSession } from "./storage/session-state.js";
import { cleanupSidecar, cleanupOrphanSidecars } from "./storage/session-state.js";

const require = createRequire(import.meta.url);
const PKG_VERSION: string = (require("../package.json") as { version: string }).version;

// Clean up orphan sidecar files from previous sessions
cleanupOrphanSidecars();

// Register sidecar cleanup on process exit
process.on("exit", () => {
  cleanupSidecar();
});

/**
 * Last-line-of-defense crash guards. Tree-sitter parsing or symbol extraction
 * can throw on pathological inputs; without these handlers a single bad file
 * during index_folder kills the entire MCP server, which clients see as
 * "Connection closed". We log the error and let the originating tool handler
 * surface it normally, instead of taking down the whole process.
 *
 * These guards do NOT protect against native crashes inside web-tree-sitter
 * WASM (segfaults bypass the JS error machinery). Those remain a known
 * residual risk; mitigations are the per-file parse timeout in
 * parser-manager.ts and the max_files cap in index-tools.ts, which together
 * keep us out of the regions where WASM crashes have been observed.
 */
process.on("uncaughtException", (err: Error) => {
  console.error(
    `[codesift] uncaughtException (suppressed to keep MCP alive): ${err.message}\n${err.stack ?? ""}`,
  );
});

process.on("unhandledRejection", (reason: unknown) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? reason.stack : undefined;
  console.error(
    `[codesift] unhandledRejection (suppressed to keep MCP alive): ${message}${stack ? "\n" + stack : ""}`,
  );
});

/**
 * Exit when the client (Claude/Codex) that spawned us goes away.
 *
 * A stdio MCP server has no reason to outlive its parent — the only client is
 * on the other end of the pipe. But background timers keep the event loop
 * alive (the chokidar index watcher, auto-index, conversation discovery), so
 * when the parent dies the process does NOT drain and exit on its own: it gets
 * reparented to launchd/init (ppid 1) and lingers forever, holding its
 * indexes + embeddings (often 1-4 GB) and, if the watcher is churning, burning
 * a core. Across ~10 concurrent Claude/Codex sessions that leaked 50+ orphans
 * eating tens of GB and multiple cores — "codesift is killing my machine".
 *
 * The fixes below all converge on the same action: as soon as the transport
 * closes OR stdin hits EOF OR we get a termination signal, exit hard. `exit`
 * fires the sidecar cleanup above; chokidar/fds are released by process teardown.
 * Idempotent so overlapping triggers (stdin close + transport close) don't double-log.
 */
let shuttingDown = false;
function shutdownOnParentGone(reason: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.error(`[codesift] parent gone (${reason}) — exiting`);
  process.exit(0);
}
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(sig, () => shutdownOnParentGone(sig));
}
// NOTE: stdin EOF handlers are attached ONLY in the stdio path (see runStdio),
// never globally — the HTTP daemon (`codesift serve`) is meant to outlive its
// launcher and must not exit just because its stdin was closed at spawn.

loadConfig();

/** Build a fully-configured codesift McpServer (tools registered, not connected). */
export function createCodesiftServer(): McpServer {
  const s = new McpServer(
    { name: "codesift-mcp", version: PKG_VERSION },
    { instructions: resolveInstructions() }
  );
  registerTools(s, { deferNonCore: true });
  return s;
}

const server = createCodesiftServer();



export interface HttpServerHandle {
  /** Actual listening port (resolved when port 0 was requested). */
  port: number;
  /** MCP endpoint URL. */
  url: string;
  /** Number of live MCP sessions (one McpServer each; all share process caches). */
  sessionCount: () => number;
  close: () => Promise<void>;
}


/**
 * Start the shared HTTP MCP daemon on loopback. Each MCP session gets its own
 * McpServer instance, but ALL sessions run in this one process and therefore
 * share the process-global embedding/index caches — that is the whole point:
 * embeddings load once for every editor window instead of once per window.
 *
 * Stateful Streamable-HTTP: `initialize` (no session header) mints a session id
 * returned in `mcp-session-id`; subsequent requests carry that header. Binds
 * 127.0.0.1 only; optional bearer token gates MCP requests (Task 10 hardens).
 */

/**
 * Identity of the code this process is RUNNING, captured once at load.
 *
 * `npm run build` opens with `rmSync('dist')` and the supervised daemon executes `dist/cli.js`, so
 * a routine build pulls the code out from under a machine-wide service. Node keeps serving from
 * the modules it already resolved, so nothing looks wrong — until the first LAZILY imported module
 * resolves against the new files and fails with a message that reads like a source bug:
 *
 *     The requested module './index-tools.js' does not provide an export named 'getIndexSummary'
 *
 * The export was present in both src and dist. Nothing was wrong with the code; the module graph
 * was half-old. Measured 2026-08-04: every tool call through the daemon failed that way while
 * `/health` answered 200 ok, so the one endpoint whose job is to say "am I usable" was the one
 * thing that could not see it.
 *
 * Probing an already-imported module cannot detect this — a successful import is cached and would
 * keep returning the old, working copy. The file's identity on disk can: a rebuild replaces it, so
 * a changed mtime/size/inode means "this process is running code that no longer exists".
 */
const SELF_PATH = fileURLToPath(import.meta.url);

function selfStamp(): string | null {
  try {
    const s = statSync(SELF_PATH);
    return `${s.mtimeMs}:${s.size}:${String(s.ino)}`;
  } catch {
    return null; // deleted out from under us — itself the condition worth reporting
  }
}

const SELF_STAMP_AT_START = selfStamp();

/**
 * True when the files this process started from have been replaced or removed.
 *
 * Deliberately not "has the version changed": a rebuild of the SAME version is exactly the case
 * that bit us, and a version comparison would have called it healthy.
 */
function codeReplacedUnderUs(): boolean {
  return selfStamp() !== SELF_STAMP_AT_START;
}

/**
 * Working directory declared in the connection URL: `/mcp?cwd=/abs/path`.
 *
 * Module scope now that serving is stateless: there is no session object to
 * hang it on, and every request carries it independently.
 *
 * Validated rather than trusted: an absolute path to a real directory or
 * nothing. Not a security boundary (the daemon is loopback-only and already
 * serves every indexed repo to any local caller) but it keeps a typo from
 * silently resolving every repo to garbage.
 *
 * Two shapes come from VS Code-derived clients writing `?cwd=${workspaceFolder}`,
 * which is what lets ONE GLOBAL entry serve every project on a client that has no
 * per-project MCP config. Both were measured against Cursor 1.0 (probe, 2026-08-27):
 *
 *   - `~/DEV/thing` — Cursor expands the variable to a TILDE path, not an absolute
 *     one. `pathResolve` expands `~` against the process cwd, which for a
 *     launchd-started daemon is `/`, producing `/~/DEV/thing`; that fails `statSync`
 *     and the directory silently vanished. Expanding it here is what makes the
 *     single-entry configuration work at all.
 *   - `${workspaceFolder}` verbatim — a window with NO folder open leaves the
 *     placeholder unexpanded. It must not become a directory name.
 *
 * A rejected value is announced once. The whole reason this cost a full
 * investigation is that an unusable cwd degraded into "no cwd" without a word,
 * and the symptom surfaced far away as `Repository "local/" not found`.
 */
const warnedCwdValues = new Set<string>();
const MAX_WARNED_CWD_VALUES = 32;

function warnUnusableCwd(value: string, why: string): void {
  // Bounded: the value comes from a URL, so an unbounded set is a memory leak a
  // client could drive. Past the cap we stay quiet rather than grow.
  if (warnedCwdValues.has(value) || warnedCwdValues.size >= MAX_WARNED_CWD_VALUES) return;
  warnedCwdValues.add(value);
  console.error(
    `[codesift] ignoring ?cwd=${value} — ${why}. Repo auto-resolution will fail for this ` +
      `client; pass an absolute path, or an explicit repo argument.`,
  );
}

/** Expand a leading `~`. `~user` is left alone — it cannot be resolved reliably. */
function expandTilde(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

/**
 * Which client this connection belongs to, from `?client=` in the URL.
 *
 * Written by `codesift setup <platform> --http`. It travels in the URL for the same reason `cwd`
 * does: stateless serving has no session, and the `initialized` notification arrives on an instance
 * that never handled `initialize`, so its clientInfo is empty — measured, not assumed.
 */
export function clientFromUrl(rawUrl: string): string | undefined {
  const q = rawUrl.indexOf("?");
  if (q < 0) return undefined;
  try {
    const value = new URLSearchParams(rawUrl.slice(q + 1)).get("client");
    // Bounded and alphanumeric: this selects a code path, so it is not a place for free text.
    if (!value || !/^[a-z][a-z0-9-]{0,31}$/i.test(value)) return undefined;
    return value.toLowerCase();
  } catch {
    return undefined;
  }
}

export function cwdFromUrl(rawUrl: string): string | undefined {
  const q = rawUrl.indexOf("?");
  if (q < 0) return undefined;
  let value: string | null;
  try {
    value = new URLSearchParams(rawUrl.slice(q + 1)).get("cwd");
  } catch {
    return undefined;
  }
  if (!value) return undefined;

  // An unexpanded client-side placeholder, not a path.
  if (value.includes("${")) {
    warnUnusableCwd(value, "the client did not expand this variable (window with no folder open?)");
    return undefined;
  }

  const expanded = expandTilde(value);
  if (!isAbsolute(expanded)) {
    // Resolving a relative path against the daemon's cwd (`/` under launchd) is
    // meaningless and would silently name the wrong directory.
    warnUnusableCwd(value, "not an absolute path");
    return undefined;
  }

  try {
    const resolved = pathResolve(expanded);
    if (statSync(resolved).isDirectory()) return resolved;
    warnUnusableCwd(value, "not a directory");
    return undefined;
  } catch {
    warnUnusableCwd(value, "no such directory");
    return undefined;
  }
}

/**
 * Constant-time bearer comparison.
 *
 * `!==` on strings short-circuits at the first differing byte, so response time leaks a
 * prefix-match length. That is a weak channel over a real network, but this token is static,
 * reusable, and grants every tool on the daemon — the same reasoning that made us refuse to put
 * it on a plaintext link applies to how it is checked. Length is compared first because
 * timingSafeEqual throws on a length mismatch (and a length leak is not the interesting one).
 */
function bearerMatches(header: string | string[] | undefined, token: string): boolean {
  if (typeof header !== "string") return false;
  const expected = Buffer.from(`Bearer ${token}`);
  const actual = Buffer.from(header);
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}


/**
 * Release materialised caches after a period with no tool calls.
 *
 * Cache eviction was budget-based only and ran on ACCESS, so a server that loaded an index and
 * then went quiet held all of it for as long as the client stayed connected. Measured on this
 * machine: 27 codesift processes holding 8.4 GB — 23 of them spawned by one client that keeps a
 * server per session — ages around 1h50m, individual resident sets up to 2.6 GB, while swap sat at
 * 17.6 of 18.4 GB. Nothing leaked; the caches were simply immortal, and the paging that caused is
 * what makes tool calls miss their 90s budget and look like "codesift is down".
 *
 * Reloading is cheap next to holding: a cold load is seconds. The timer is `unref`'d so it never
 * keeps a process alive on its own, and it does nothing while calls keep arriving.
 *
 * `CODESIFT_IDLE_RELEASE_MS=0` disables it.
 */
const DEFAULT_IDLE_RELEASE_MS = 10 * 60_000;

export function startIdleCacheRelease(): NodeJS.Timeout | null {
  const configured = Number(process.env["CODESIFT_IDLE_RELEASE_MS"] ?? DEFAULT_IDLE_RELEASE_MS);
  if (!Number.isFinite(configured) || configured <= 0) return null;

  const timer = setInterval(() => {
    if (millisSinceLastActivity() < configured) return;
    const freed = releaseCachedIndexes();
    if (freed.indexes || freed.bm25 || freed.embeddings) {
      console.error(
        `[codesift] idle ${Math.round(millisSinceLastActivity() / 1000)}s — released `
        + `${freed.indexes} index(es), ${freed.bm25} BM25, ${freed.embeddings} embedding cache(s). `
        + "They reload on the next call.",
      );
    }
  }, Math.min(configured, 60_000));
  timer.unref();
  return timer;
}

export async function startHttpServer(
  opts: { port?: number; host?: string; token?: string } = {},
): Promise<HttpServerHandle> {
  const http = await import("node:http");
  const { createMcpHandler } = await import("@modelcontextprotocol/server");
  const { toNodeHandler } = await import("@modelcontextprotocol/node");

  const host = opts.host ?? "127.0.0.1"; // loopback unless a token is configured
  const token = opts.token ?? process.env["CODESIFT_HTTP_TOKEN"];

  // A non-loopback bind is refused UNLESS a bearer token is configured.
  //
  // The refusal exists because the daemon answers tool calls that read every
  // indexed repository — source, and indexed conversation history — with no
  // authentication at all. Exposing that on an interface is publishing it.
  //
  // A token is an authentication model, so the reason to refuse goes away with
  // it. This is what lets one host serve several machines (a shared box, a CI
  // runner) instead of every workstation running its own copy — which is the
  // whole point of stateless serving. Without it the daemon could never be
  // anything but per-machine.
  //
  // Still not a licence to bind 0.0.0.0 casually: the caller chooses the
  // interface, and a private one (tailnet, VPN) plus a token is a very
  // different exposure from a public IP plus a token.
  if (!isLoopbackHost(host) && !token) {
    throw new Error(
      `codesift HTTP daemon refuses non-loopback bind "${host}" without a token — `
      + "it would serve every indexed repository unauthenticated. "
      + "Set CODESIFT_HTTP_TOKEN (or --token) to bind a routable interface.",
    );
  }

  /**
   * Stateless serving (MCP 2026-07-28, and the default for `legacy` clients).
   *
   * The previous implementation kept an `Mcp-Session-Id` → session map, which
   * made a daemon restart fatal to every connected client: each one held an id
   * the new process had never issued, so its next call came back
   * `no valid session` and stayed broken until someone reconnected it by hand.
   * That happened on every `service install --force`, i.e. every upgrade, and
   * it bit repeatedly while this was being built.
   *
   * With no protocol-level session there is nothing to invalidate. Verified
   * against a 2025-era client — the era Claude Code 2.1.220 still negotiates:
   * the server process was replaced mid-conversation and the same client kept
   * calling tools without re-initializing.
   *
   * The other half is that any request may land on any instance, which is what
   * makes more than one process — or a remote host — possible at all without a
   * shared session store.
   */
  const envPlatformForHttp = detectPlatform();
  /** Set by the HTTP handler just before delegating, read by the server factory. */
  let clientForNextServer: string | undefined;

  /**
   * One daemon, clients that want different lists.
   *
   * Codex freezes its tool list at session start, so a tool not offered up front is unreachable for
   * the whole session — measured 2026-08-29, a Codex client on the daemon saw 90 tools where the
   * same build over stdio gives it 181, and `find_dead_code` did not exist as far as it was
   * concerned. Claude Code is the opposite: it refreshes on demand and STOPS USING CodeSift when
   * handed everything (3e1ec6c, adoption down >90%).
   *
   * So the decision is made per REQUEST, from `?client=`, and the front-load is deliberately not
   * remembered at process scope — otherwise one Codex session would hand every Claude Code session
   * the full list too.
   */
  const handler = createMcpHandler(() => {
    const s = createCodesiftServer();
    // NOT from the async context: the handler builds this server outside the request's
    // AsyncLocalStorage scope — measured, `currentClient()` is undefined here even when the URL
    // carried one. The value is stashed by the HTTP handler immediately before it delegates, on the
    // same tick, which is the only moment both are in scope.
    const client = clientForNextServer;
    const platform = envPlatformForHttp !== "unknown"
      ? envPlatformForHttp
      : detectPlatformFromClientInfo(client ?? "");
    if (client && shouldFrontLoadHiddenTools(platform)) {
      frontLoadHiddenToolsForFrozenHost({ remember: false });
    }
    return s;
  }, { legacy: "stateless" });
  const nodeHandler = toNodeHandler(handler);

  let inFlight = 0;

  const httpServer = http.createServer((req, res) => {
    void (async () => {
      try {
        const url = req.url ?? "/";
        if (url === "/health" || url.startsWith("/health?")) {
          // 503, not 200-with-a-field. A supervisor and a shell one-liner both read the status
          // code, and this state means "every tool call from here will fail" — reporting it inside
          // a 200 body is how the previous version managed to look healthy while serving nothing.
          const stale = codeReplacedUnderUs();
          // Who holds the heap, not just how much of it. `?caches=0` opts out for a probe that only
          // wants liveness; the report walks the cached indexes to price them, which is cheap but not
          // free on a process holding several hundred thousand symbols.
          const { readCacheReport } = await import("./server-helpers/cache-report.js");
          // A parsed query parameter, not a substring match: `?notcaches=0` and `?x=caches=0y` both
          // satisfied `includes` and silently turned the report off. Harmless here — it gates an
          // optional diagnostic on a loopback endpoint — but a flag that can be set by accident is a
          // flag nobody can reason about. Raised as a NIT by the CQ audit of this release.
          const wantsCaches = new URL(url, "http://127.0.0.1").searchParams.get("caches") !== "0";
          const caches = wantsCaches ? await readCacheReport() : undefined;
          res.writeHead(stale ? 503 : 200, { "content-type": "application/json" });
          res.end(
            JSON.stringify(
              stale
                ? {
                    status: "stale",
                    sessions: inFlight,
                    version: PKG_VERSION,
                    reason:
                      "the files this daemon started from were replaced (rebuild); lazily imported modules will fail until it restarts",
                    remedy: "launchctl kickstart -k gui/$(id -u)/com.codesift.daemon",
                  }
                : (() => {
                    // Liveness was never the question — the daemon was alive through all three
                    // incidents. `busy` keeps the 200 on purpose: slow is not down, and a session
                    // told "down" stops using tools it could still have used.
                    const vitals = readVitals();
                    const { status, reasons } = classifyVitals(vitals);
                    // Embedding fails into stderr by design; this is where a broken provider shows. The
                    // alert stays inside this block: top-level `reasons` mean "not ok", and BM25 and every
                    // tool still work without vectors.
                    const embeddingState = embeddingHealthSnapshot();
                    const embeddingAlert = embeddingHealthAlert(embeddingState);
                    const embeddings = {
                      provider: loadConfig().embeddingProvider ?? null,
                      ...embeddingState,
                      ...(embeddingAlert ? { alert: embeddingAlert } : {}),
                    };
                    return {
                      status,
                      sessions: inFlight,
                      version: PKG_VERSION,
                      vitals,
                      // Which core is serving (ADR-006): the Rust one or the TypeScript fallback.
                      native: nativeStatus(),
                      embeddings,
                      ...(caches ? { caches } : {}),
                      ...(reasons.length > 0 ? { reasons } : {}),
                    };
                  })(),
            ),
          );
          return;
        }
        if (token) {
          const auth = req.headers["authorization"];
          if (!bearerMatches(auth, token)) {
            res.writeHead(401, { "content-type": "application/json" });
            res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" } }));
            return;
          }
        }

        // The caller's directory, pinned per request. Statelessness makes this
        // the natural carrier: there is no session to have learned it once.
        const cwd = cwdFromUrl(url);
        // Stashed for the server factory, which runs outside this request's async context —
        // measured: currentClient() is undefined there even when the URL carried one.
        clientForNextServer = clientFromUrl(url);
        inFlight++;
        try {
          await (cwd
            // Cast: Node types `method`/`url` as optional, the handler wants
            // them required. Both are always present on a served request.
            ? runWithRequestContext({ cwd }, () => nodeHandler(req as never, res))
            : nodeHandler(req as never, res));
        } finally {
          inFlight--;
        }
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              error: { code: -32603, message: `Internal error: ${(err as Error).message}` },
            }),
          );
        }
      }
    })();
  });

  startVitals();
  await new Promise<void>((resolve) => httpServer.listen(opts.port ?? 0, host, resolve));
  const addr = httpServer.address();
  const port = typeof addr === "object" && addr ? addr.port : (opts.port ?? 0);

  return {
    port,
    url: `http://${host}:${port}/mcp`,
    // No sessions to count any more; report work in flight so /health still
    // says something true about load.
    sessionCount: () => inFlight,
    close: async () => {
      await handler.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

/**
 * Quick framework detection from package.json — runs before first indexing.
 * Lets framework-specific tools (nest_*, etc.) appear in ListTools immediately
 * for projects detectable from dependencies, without waiting for a full index.
 */
async function autoEnableFrameworkToolsFromPackageJson(cwd: string): Promise<void> {
  try {
    const { existsSync, readFileSync } = await import("node:fs");
    const { join: joinPath } = await import("node:path");
    const pkgPath = joinPath(cwd, "package.json");
    if (!existsSync(pkgPath)) return;
    const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    if ("@nestjs/core" in deps || "@nestjs/common" in deps) {
      const enabled = enableFrameworkToolBundle("nestjs");
      if (enabled.length > 0) {
        console.error(`[codesift] detected NestJS in ${cwd} — auto-enabled ${enabled.length} tools: ${enabled.join(", ")}`);
      }
    }
  } catch {
    // Non-fatal — this is a startup optimization
  }
}

/**
 * Per-connection client handling for stdio: hook auto-install and the frozen-list front-load.
 *
 * `onClientIdentified` runs once, as soon as the client has named itself — in the `initialized`
 * notification on a 2025-era connection, or on the first enveloped message of a 2026-07-28 one
 * (which has no handshake; see stdio-envelope.ts). Either way it lands before the host's first
 * tools/list is answered, which is the only window where enabling a tool still reaches a host
 * that freezes its list.
 */
function createStdioClientHooks(): {
  envPlatform: HookPlatform;
  installHooks: (platform: HookPlatform, reason: string) => void;
  onClientIdentified: (clientName: string) => void;
} {
  const envPlatform = detectPlatform();
  let hooksInstalledFor: HookPlatform | null = null;
  const installHooks = (platform: HookPlatform, reason: string): void => {
    if (platform === "unknown" || hooksInstalledFor !== null) return;
    hooksInstalledFor = platform;
    setupHooksForPlatform(platform).catch((err: unknown) => {
      console.error(`[codesift] hook auto-install failed (${reason}:${platform}):`, err);
    });
  };

  let clientIdentified = false;
  const onClientIdentified = (clientName: string): void => {
    if (clientIdentified) return;
    clientIdentified = true;
    const clientPlatform = detectPlatformFromClientInfo(clientName);
    const platform = envPlatform !== "unknown" ? envPlatform : clientPlatform;

    // Front-load reveal-dependent tools for hosts that freeze their tool list
    // at session start. See FROZEN_LIST_FALLBACK_TOOL_NAMES.
    if (shouldFrontLoadHiddenTools(platform)) {
      const enabled = frontLoadHiddenToolsForFrozenHost();
      if (enabled.length > 0) {
        console.error(
          `[codesift] ${platform || "host"} does not refresh its tool list mid-session — ` +
            `made ${enabled.length} reveal-dependent tools visible up front: ${enabled.join(", ")}`,
        );
      }
    }

    if (hooksInstalledFor !== null || envPlatform !== "unknown") return;
    installHooks(clientPlatform === "unknown" ? "claude" : clientPlatform, clientName || "fallback");
  };

  return { envPlatform, installHooks, onClientIdentified };
}

/**
 * Serve MCP over stdio through `serveStdio`, not `server.connect`: it owns the era decision. A bare
 * connect() serves only the 2025-era handshake — a 2026-07-28 client's `server/discover` came back
 * `Method not found`, so the client never received the server instructions either.
 *
 * The factory may run twice (a modern probe instance discarded in favour of a legacy one); the
 * first call reuses the module-level server so the common path is unchanged, later calls build a
 * fresh one. Front-loaded tools are remembered at process scope, so a fresh instance picks them up
 * in registerTools.
 */
function startStdioTransport(startTs: number, onClientIdentified: (clientName: string) => void): void {
  const wire = observeInbound(
    new StdioServerTransport(),
    (message) => {
      const name = envelopeClientName(message);
      if (name !== undefined) onClientIdentified(name);
    },
    () => {
      console.error(`[codesift] transport closed at uptime=${Date.now() - startTs}ms`);
      // The client disconnected — do NOT keep running as an orphan. Background
      // timers (watcher/auto-index) would otherwise hold the event loop open and
      // the process would linger under launchd forever. See shutdownOnParentGone.
      shutdownOnParentGone("transport close");
    },
    {
      // serveStdio swallows a failed transport start and returns no promise to await, so without
      // this the process would log "started" and serve nothing. `await server.connect()` used to
      // reach main()'s fatal-exit path; this restores that contract.
      onStartFailed: (err) => {
        console.error("Fatal error starting CodeSift MCP server:", err);
        process.exit(1);
      },
    },
  );

  let usedModuleServer = false;
  serveStdio(() => {
    const instance = usedModuleServer ? createCodesiftServer() : server;
    usedModuleServer = true;
    instance.server.oninitialized = () => {
      onClientIdentified(instance.server.getClientVersion()?.name ?? "");
    };
    return instance;
  }, {
    transport: wire,
    // Diagnostic trace. Primary fix for "-32000: Connection closed" is event-loop yielding inside
    // heavy tools; this leaves a stderr line if any residual transport fault occurs.
    onerror: (err: Error) => {
      console.error(`[codesift] transport error at uptime=${Date.now() - startTs}ms:`, err.message);
    },
  });
}

async function main(): Promise<void> {
  const startTs = Date.now();

  // Shared HTTP daemon mode: one process serves all editor windows, embeddings
  // load once. `codesift serve` (Task 7) sets CODESIFT_TRANSPORT=http.
  if (process.env["CODESIFT_TRANSPORT"] === "http") {
    const port = Number(process.env["CODESIFT_HTTP_PORT"]) || 7077;
    // Shared daemon: index/embed in child processes, never on the thread serving every client —
    // switched on before listening, so no early request indexes in-process.
    const { enableOutOfProcessIndexing } = await import("./tools/index-tools/out-of-process.js");
    enableOutOfProcessIndexing();
    const handle = await startHttpServer({ port });
    console.error(`CodeSift MCP HTTP server on ${handle.url}`);
    autoEnableFrameworkToolsFromPackageJson(process.cwd()).catch(() => {});
    autoIndexCurrentRepo(process.cwd()).catch((err: unknown) => {
      console.error("[codesift] auto-index failed:", err);
    });
    autoDiscoverConversations(process.cwd()).catch((err: unknown) => {
      console.error("[codesift] conversation auto-discovery failed:", err);
    });
    return;
  }

  // stdio only: stdin EOF/close is the canonical "parent died" signal. Attached
  // here (not globally) so the HTTP daemon path is unaffected.
  process.stdin.on("end", () => shutdownOnParentGone("stdin end"));
  process.stdin.on("close", () => shutdownOnParentGone("stdin close"));

  startIdleCacheRelease();
  // Over stdio the process is one conversation, so "already shown" means shown to THIS agent.
  enableShownSourceLedger();
  const client = createStdioClientHooks();
  startStdioTransport(startTs, client.onClientIdentified);
  console.error("CodeSift MCP server started");

  // Telemetry: one-time consent notice (stderr) + background flush timer.
  // No-op when telemetry is off or no endpoint is configured (safe default).
  maybePrintFirstRunNotice();
  startTelemetryTimer();

  // Synchronous framework detection from package.json (runs before transport messages flow)
  autoEnableFrameworkToolsFromPackageJson(process.cwd()).catch(() => {});

  // Auto-index current repo on first use (background, non-blocking)
  autoIndexCurrentRepo(process.cwd()).catch((err: unknown) => {
    console.error("[codesift] auto-index failed:", err);
  });

  // Auto-discover conversations for current project (background, non-blocking)
  autoDiscoverConversations(process.cwd()).catch((err: unknown) => {
    console.error("[codesift] conversation auto-discovery failed:", err);
  });

  // Auto-install hooks for the detected platform (idempotent)
  if (client.envPlatform !== "unknown") {
    client.installHooks(client.envPlatform, "env");
  }
}

// Auto-run only when executed as the entrypoint (`node dist/server.js`), not when
// imported by tests/tooling — importing must not boot a transport.
const isEntrypoint = (() => {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    const { pathToFileURL } = require("node:url") as typeof import("node:url");
    const { realpathSync } = require("node:fs") as typeof import("node:fs");
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
})();

if (isEntrypoint) {
  if (process.env["CODESIFT_TRANSPORT"] !== "http") installStdioDiagnostics(loadConfig().dataDir);
  main().catch((err: unknown) => {
    console.error("Fatal error starting CodeSift MCP server:", err);
    process.exit(1);
  });
}
