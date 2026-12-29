
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SetupOptions, SetupResult } from "./types.js";
import { isLoopbackHost, assertPlainHost } from "../../utils/loopback.js";
export { isLoopbackHost } from "../../utils/loopback.js";
import { canonicalPath, findWorkingTree } from "../../utils/worktree.js";
import { ensureDir, readJsonFile, resolvePackageFile, writeJsonFile } from "./fs.js";

export interface JsonPlatformConfig {
  configDirName: string;
  configFileName: string;
  /**
   * Variable this client expands into the URL, for clients whose MCP config is
   * GLOBAL ONLY.
   *
   * Such a client cannot otherwise use the shared daemon: one URL carries one
   * directory, so a single global entry cannot describe two projects, and the
   * client falls back to a stdio process per window (measured: 36 of them under
   * Codex). A variable moves the per-project half into the client, so one entry
   * serves every project.
   *
   * Set it ONLY for a client measured to expand it — an unexpanded placeholder
   * reaches the daemon as text and every project resolves to nothing.
   */
  workspaceVar?: string;
  /** `--project` writes `projects[<main checkout>].mcpServers`, the way Claude Code keys its projects. */
  projectEntries?: boolean;
}

const DEFAULT_DAEMON_PORT = 7077;

export function resolveMcpServerEntry(
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  // Windows: `which` (when Git Bash puts one on PATH) answers with an MSYS path such as
  // `/c/Users/x/AppData/Roaming/npm/codesift-mcp` that Node cannot spawn, and the real global
  // binary is a `.cmd` shim that a client spawning without a shell cannot run either. The node
  // running setup and this package's own server.js are both known exactly, so name them.
  if (platform === "win32") {
    try {
      return { command: process.execPath, args: [resolvePackageFile(join("dist", "server.js"))] };
    } catch { /* not built (running from source) — fall through to npx */ }
  }
  // NOTE: these two lookups used to `require("node:child_process")`. The package
  // is ESM, so the bare require threw ReferenceError, both try blocks fell
  // through, and setup ALWAYS wrote the `npx -y codesift-mcp` fallback — even
  // with codesift-mcp installed globally. Keep execSync a static import.
  try {
    const serverPath = execSync("which codesift-mcp", { encoding: "utf-8" }).trim();
    if (serverPath) {
      return { command: serverPath, args: [] };
    }
  } catch { /* not globally installed — fall back to npx */ }

  try {
    const npxPath = execSync("which npx", { encoding: "utf-8" }).trim();
    if (npxPath) {
      return { command: npxPath, args: ["-y", "codesift-mcp"] };
    }
  } catch { /* fallback */ }

  return { command: "npx", args: ["-y", "codesift-mcp"] };
}

const MCP_SERVER_ENTRY = resolveMcpServerEntry();

/**
 * Daemon URL, with the caller's project directory pinned into it.
 *
 * The daemon is one process for every client and launchd starts it in `/`, so
 * it cannot know where any given client works. Measured, not assumed: switching
 * a client to a plain daemon URL made every auto-resolved call fail with
 * `Repository "local/" not found`.
 *
 * The daemon can ask a client for its MCP roots, and does when the pinned directory
 * no longer exists (server-helpers/client-directory.ts). Pinning is still worth doing:
 * config is deterministic where a reported root is not, it saves the round-trip, and it
 * covers clients that lack roots (Codex and Antigravity report none).
 *
 * The client cannot tell the daemon where it is; its CONFIG can. Pinning the
 * directory here is what makes an HTTP entry usable at all, which is also why
 * an HTTP entry is inherently PER-PROJECT — one shared URL cannot describe two
 * projects.
 */

export function daemonHttpUrl(
  port?: number,
  cwd?: string | null,
  host?: string,
  scheme?: "http" | "https",
  /**
   * Which client this entry belongs to, e.g. `codex`.
   *
   * The daemon answers one process for every client on the machine, and clients disagree about what
   * a good tool list is: Codex freezes its list at session start (anything not offered up front is
   * unreachable for the session), while Claude Code refreshes on demand and measurably stops using
   * CodeSift when handed everything (3e1ec6c, adoption down >90%). The identity has to travel in the
   * URL for the same reason `cwd` does — stateless serving has no session, and the `initialized`
   * notification arrives on an instance that never saw `initialize`, so its clientInfo is empty.
   */
  client?: string,
): string {
  // Host is a parameter, not a constant. It was hardcoded to 127.0.0.1, which
  // silently made `setup --http` a local-only feature: a SHARED daemon — the
  // entire reason stateless serving exists — could not be configured without
  // hand-editing every client's JSON. Adding a machine to a shared instance has
  // to be one command, or nobody will do it twice.
  const rawHost = host ?? "127.0.0.1";
  assertPlainHost(rawHost);
  // Bracket IPv6 literals. Plain concatenation produced `http://::1:7077/mcp`,
  // which is not a parseable authority — a tailnet IPv6 daemon could not be
  // configured at all.
  const authorityHost = rawHost.includes(":") && !rawHost.startsWith("[")
    ? `[${rawHost}]`
    : rawHost;
  const url = new URL(
    `${scheme ?? "http"}://${authorityHost}:${port ?? DEFAULT_DAEMON_PORT}/mcp`,
  );
  // `null` means DELIBERATELY no cwd — a bare daemon URL. That is the shape a GLOBAL entry needs
  // for a client whose per-project configs merge into it: the global entry carries the transport,
  // each project's config carries its own ?cwd= and overrides. `undefined` still means "pin the
  // current directory", which is what every existing caller wants.
  if (client) url.searchParams.set("client", client);

  if (cwd === null) return url.toString();

  const value = cwd ?? process.cwd();
  if (isClientPlaceholder(value)) {
    // MUST stay literal. `searchParams.set` percent-encodes it to
    // `%24%7BworkspaceFolder%7D`, and the client substitutes by matching the
    // TEXT `${workspaceFolder}` in its config — so an encoded placeholder is
    // never expanded and every project would report the same dead directory.
    // Keep whatever is already on the URL (`client=`) and append the literal placeholder.
    return url.search ? `${url.toString()}&cwd=${value}` : `${url.toString()}?cwd=${value}`;
  }
  url.searchParams.set("cwd", value);
  return url.toString();
}

/**
 * A variable the CLIENT expands, not a path we resolve.
 *
 * This is what lets a client with only a GLOBAL MCP config use the shared daemon:
 * one entry, and each window fills in its own directory. Verified against Cursor
 * 1.0 with an MCP probe (2026-08-27) — it expands `${workspaceFolder}`, though to
 * a TILDE path rather than an absolute one, which is why the daemon expands `~`.
 * A window with no folder open leaves the placeholder verbatim; the daemon
 * rejects that shape rather than inventing a directory from it.
 */
export function isClientPlaceholder(value: string): boolean {
  return value.startsWith("${") && value.endsWith("}");
}

/**
 * Refuse to write a reusable bearer token onto a plaintext URL that leaves the machine.
 *
 * Requiring a token does not make a routable plaintext endpoint safe: the token is static and
 * replayable, and anything that captures it can call every tool — which exposes every indexed
 * repository and conversation on the daemon. Loopback is exempt (nothing leaves the host).
 *
 * `insecureTransport` is the deliberate escape for the deployment this feature was built for: a
 * tailnet or VPN where the transport is already encrypted below HTTP. It has to be stated, not
 * assumed, because the code cannot tell a tailnet address from a public one.
 */
export function assertTokenTransportIsSafe(options: SetupOptions): void {
  const host = options.host ?? "127.0.0.1";
  assertPlainHost(host);
  if (!options.token) return;
  if (isLoopbackHost(host)) return;
  if (options.scheme === "https") return;
  if (options.insecureTransport) return;
  throw new Error(
    `Refusing to write a bearer token for http://${host} — the token would travel in plaintext ` +
      `and anyone who captures it can read every indexed repo on that daemon. Use --scheme https, ` +
      `or pass --insecure-transport if the link is already encrypted (tailnet/VPN/SSH tunnel).`,
  );
}

export function buildJsonServerEntry(options?: SetupOptions): Record<string, unknown> {
  if (options?.http) {
    // A remote daemon requires a token (the server refuses a routable bind
    // without one), so it travels with the URL in the client entry.
    assertTokenTransportIsSafe(options);
    const entry: Record<string, unknown> = {
      type: "http",
      // The platform name is what the daemon reads back as `?client=`.
      url: daemonHttpUrl(options.port, options.cwd, options.host, options.scheme, options.client),
    };
    if (options.token) entry["headers"] = { Authorization: `Bearer ${options.token}` };
    return entry;
  }
  return { ...MCP_SERVER_ENTRY };
}

function serverEntryKind(entry: unknown): "http" | "stdio" {
  if (
    entry &&
    typeof entry === "object" &&
    ((entry as Record<string, unknown>)["type"] === "http" || "url" in (entry as object))
  ) {
    return "http";
  }
  return "stdio";
}

function serverEntriesEquivalent(existing: unknown, desired: Record<string, unknown>): boolean {
  if (!existing || typeof existing !== "object" || Array.isArray(existing)) return false;
  if (serverEntryKind(existing) !== serverEntryKind(desired)) return false;
  if (serverEntryKind(desired) === "http") {
    return (existing as Record<string, unknown>)["url"] === desired["url"];
  }
  // An old direct-node entry (`node /path/to/checkout/dist/server.js`, which pins a stale build) is
  // simply not this invocation, so the exact comparison rewrites it. It used to be refused up front
  // as "legacy", but on win32 the DESIRED entry has that very shape, and refusing it first would
  // rewrite the config on every run.
  const current = existing as Record<string, unknown>;
  return current["command"] === desired["command"] &&
    JSON.stringify(current["args"] ?? []) === JSON.stringify(desired["args"] ?? []);
}

/**
 * The directory a config that lives in the user's HOME may name.
 *
 * Never a linked worktree: the entry outlives it, and every call without `repo=` then fails until
 * someone edits the file by hand (five projects, 2026-12-08). Claude Code keys a project by its main
 * checkout even when started inside a worktree (measured on 2.1.358), so that is also the directory
 * the entry stands for. Codex is different — its project file lives and dies with the worktree — and
 * does not come through here.
 */
function homeConfigCwd(cwd: string): string {
  if (isClientPlaceholder(cwd)) return cwd;
  const tree = findWorkingTree(cwd);
  return tree?.linked && tree.mainRoot ? tree.mainRoot : cwd;
}

/** The key Claude Code files a directory under: the main checkout, or the directory outside git. */
export function claudeProjectKey(cwd: string): string {
  const tree = findWorkingTree(cwd);
  return tree?.mainRoot ?? tree?.root ?? canonicalPath(cwd);
}

/** `parent[key]` as an object, created when it is missing. */
function childObject(parent: Record<string, unknown>, key: string, path: string): Record<string, unknown> {
  if (!Object.hasOwn(parent, key)) parent[key] = {};
  const child = parent[key];
  if (typeof child !== "object" || child === null || Array.isArray(child)) {
    throw new Error(`Expected a JSON object for ${key} in ${path}. Fix the file and retry.`);
  }
  return child as Record<string, unknown>;
}

/**
 * `desired`, plus what an existing HTTP entry holds besides it: repairing a stale `?cwd=` must not
 * drop the bearer token. Headers stay only for the same server, or a token would go to another host.
 */
function mergeHttpEntry(existing: unknown, desired: Record<string, unknown>): Record<string, unknown> {
  if (serverEntryKind(existing) !== "http" || serverEntryKind(desired) !== "http") return desired;
  const { headers, ...kept } = existing as Record<string, unknown>;
  const originOf = (url: unknown): string | null => URL.canParse(String(url)) ? new URL(String(url)).origin : null;
  const sameServer = originOf(kept["url"]) === originOf(desired["url"]);
  const merged = { ...(sameServer ? headers as object | undefined : {}), ...(desired["headers"] as object | undefined) };
  return { ...kept, ...desired, ...(Object.keys(merged).length > 0 ? { headers: merged } : {}) };
}

export async function setupJsonPlatform(
  platform: string,
  config: JsonPlatformConfig,
  options?: SetupOptions,
): Promise<SetupResult> {
  const configDir = join(homedir(), config.configDirName);
  const configPath = join(configDir, config.configFileName);
  const effective = options?.http ? { ...options, client: options.client ?? platform } : options;
  let projectKey: string | undefined;
  if (effective?.http) {
    if (effective.cwd !== null) {
      const cwd = effective.cwd ?? process.cwd();
      if (config.projectEntries && effective.projectScope) projectKey = claudeProjectKey(cwd);
      effective.cwd = projectKey ?? homeConfigCwd(cwd);
    } else if (config.workspaceVar) {
      // A GLOBAL http entry on a client that expands a workspace variable should carry that variable
      // rather than nothing: a bare URL leaves the daemon resolving its own cwd (`/` under launchd).
      effective.cwd = config.workspaceVar;
    }
  }
  const entry = buildJsonServerEntry(effective);

  await ensureDir(configDir);
  const exists = existsSync(configPath);
  const settings = exists ? await readJsonFile(configPath) : {};
  const scope = projectKey === undefined ? settings
    : childObject(childObject(settings, "projects", configPath), projectKey, configPath);
  const servers = childObject(scope, "mcpServers", configPath);
  const existing = servers["codesift"];
  if (existing && serverEntriesEquivalent(existing, entry)) {
    return { platform, config_path: configPath, status: "already_configured" };
  }
  servers["codesift"] = mergeHttpEntry(existing, entry);
  await writeJsonFile(configPath, settings);
  return { platform, config_path: configPath, status: exists ? "updated" : "created" };
}
