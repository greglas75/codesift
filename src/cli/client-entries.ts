import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { codexProjectDirectories, codexServerUrl } from "./setup/codex.js";
import { claudeProjectKey } from "./setup/mcp.js";

/**
 * Where the MCP clients on this machine say the CodeSift server is.
 *
 * Read-only, and it returns URLs only: the same entries hold bearer tokens in their headers.
 */
export interface ClientEntry {
  file: string;
  /** The project the entry applies to; undefined for a user-wide entry. */
  project?: string;
  url: string;
}

export interface ClientEntries {
  entries: ClientEntry[];
  /** Config files that exist and could not be parsed. */
  unreadable: string[];
}

type JsonObject = Record<string, unknown>;

/** User-wide JSON configs, relative to the home directory. */
const HOME_JSON_CONFIGS = [
  ".claude.json",
  ".cursor/mcp.json",
  ".gemini/settings.json",
  ".gemini/antigravity/mcp_config.json",
  ".gemini/config/mcp_config.json",
  ".kimi-code/mcp.json",
];
const PROJECT_JSON_CONFIGS = [".mcp.json", ".cursor/mcp.json", ".gemini/settings.json"];
const CODEX_CONFIG = ".codex/config.toml";

function asObject(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : {};
}

/** The URL of a config scope's `codesift` server; undefined for a stdio entry or none. */
function serverUrl(scope: unknown): string | undefined {
  const entry = asObject(asObject(asObject(scope)["mcpServers"])["codesift"]);
  // Gemini writes `httpUrl` and Antigravity `serverUrl`; everyone else writes `url`.
  for (const key of ["url", "httpUrl", "serverUrl"]) {
    const value = entry[key];
    if (typeof value === "string") return value;
  }
  return undefined;
}

/** Every HTTP entry for CodeSift in the clients' user-wide configs and in the projects those name. */
export function readClientEntries(home: string = homedir()): ClientEntries {
  const entries: ClientEntry[] = [];
  const unreadable: string[] = [];
  const projects = new Set<string>();
  const add = (file: string, url: string | undefined, project?: string): void => {
    if (url !== undefined) entries.push({ file, url, ...(project === undefined ? {} : { project }) });
  };
  // The home directory can be a project too; its Cursor, Gemini and Codex files are then the user-wide ones.
  const seen = new Set<string>();
  const read = (file: string, use: (content: string) => void): void => {
    if (seen.has(file) || !existsSync(file)) return;
    seen.add(file);
    try {
      use(readFileSync(file, "utf-8"));
    } catch {
      unreadable.push(file);
    }
  };

  for (const relative of HOME_JSON_CONFIGS) {
    const file = join(home, relative);
    read(file, (content) => {
      const config = asObject(JSON.parse(content));
      add(file, serverUrl(config));
      for (const [project, scope] of Object.entries(asObject(config["projects"]))) {
        projects.add(project);
        add(file, serverUrl(scope), project);
      }
    });
  }
  const codexHome = join(home, CODEX_CONFIG);
  read(codexHome, (content) => {
    add(codexHome, codexServerUrl(content));
    for (const project of codexProjectDirectories(content)) projects.add(project);
  });

  for (const project of projects) {
    for (const relative of PROJECT_JSON_CONFIGS) {
      const file = join(project, relative);
      read(file, (content) => add(file, serverUrl(JSON.parse(content)), project));
    }
    const codex = join(project, CODEX_CONFIG);
    read(codex, (content) => add(codex, codexServerUrl(content), project));
  }
  return { entries, unreadable };
}

/**
 * The URL Claude Code uses for a session in `cwd`: its local-scope project entry, then `.mcp.json`,
 * then the user-wide entry. Undefined when the one that wins is a stdio server or there is none.
 */
export function claudeServerUrl(cwd: string, home: string = homedir()): string | undefined {
  const readJson = (file: string): JsonObject => {
    try {
      return asObject(JSON.parse(readFileSync(file, "utf-8")));
    } catch {
      return {};
    }
  };
  const user = readJson(join(home, ".claude.json"));
  const project = claudeProjectKey(cwd);
  const scopes = [asObject(user["projects"])[project], readJson(join(project, ".mcp.json")), user];
  const winner = scopes.find((scope) => asObject(asObject(scope)["mcpServers"])["codesift"] !== undefined);
  return serverUrl(winner);
}
