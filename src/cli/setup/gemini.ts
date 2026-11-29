import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { SetupOptions, SetupResult } from "./types.js";
import { ensureDir, parseJsonObject, SECRET_FILE_MODE, writeJsonFile } from "./fs.js";
import { hasCodesiftHook, loadHooksSection, readHooksConfig, saveHooksSection, type HookEntry } from "./hooks.js";
import { setupJsonPlatform } from "./mcp.js";

const GEMINI_CONFIG = { configDirName: ".gemini", configFileName: "settings.json" };

/**
 * Antigravity deliberately carries NO `workspaceVar` — it must stay on stdio.
 *
 * Probed against `antigravity-client v1.0.0` (2026-08-27), and every part of this
 * was measured, because each one on its own would have justified converting it:
 *
 *   - It expands NO variable syntax. `${workspaceFolder}`, `${workspaceRoot}`,
 *     `${cwd}`, `${env:PWD}`, `$PWD`, `${PWD}` and `${projectRoot}` all arrived
 *     at the server verbatim. A global HTTP entry would therefore send an
 *     unexpandable placeholder from every project.
 *   - It declares `roots` with `listChanged: true` and then answers `roots/list`
 *     with `[]`, even with a project open. Declaring the capability is not
 *     evidence of using it — and the daemon serves statelessly anyway, so it
 *     could not ask.
 *   - Its stdio child gets the PROJECT directory as its cwd, so repo
 *     auto-resolution already works. Cursor's, by contrast, gets `$HOME`.
 *
 * Net: converting Antigravity to the daemon would REPLACE a working directory
 * with none. That is a regression dressed as a consolidation, so it is written
 * down here rather than left to be rediscovered.
 */
const ANTIGRAVITY_CONFIG = {
  configDirName: ".gemini/antigravity",
  configFileName: "mcp_config.json",
};

const GEMINI_HOOKS: Record<string, HookEntry> = {
  BeforeTool: {
    matcher: "read_file",
    hooks: [{ type: "command", command: "codesift precheck-read --stdin" }],
  },
  AfterTool: {
    matcher: "write_file|replace",
    hooks: [{ type: "command", command: "codesift postindex-file --stdin" }],
  },
  PreCompress: {
    matcher: "",
    hooks: [{ type: "command", command: "codesift precompact-snapshot --stdin" }],
  },
};

export function setupGemini(options?: SetupOptions): Promise<SetupResult> {
  return setupJsonPlatform("gemini", GEMINI_CONFIG, options);
}

export function setupAntigravity(options?: SetupOptions): Promise<SetupResult> {
  return setupJsonPlatform("antigravity", ANTIGRAVITY_CONFIG, options);
}

const ANTIGRAVITY_PRECHECK_COMMAND = "codesift precheck-write --stdin";
const ANTIGRAVITY_PRECHECK_WRITE: HookEntry = {
  matcher: "write_file",
  hooks: [{ type: "command", command: ANTIGRAVITY_PRECHECK_COMMAND, timeout: 10 }],
};

export function antigravityHooksPath(): string {
  return join(homedir(), ".gemini", "config", "hooks.json");
}

async function loadAntigravityHooks(path: string) {
  const original = await readHooksConfig(path);
  const root = parseJsonObject(original ?? "", path);
  const group = root["codesift"] ?? {};
  if (typeof group !== "object" || Array.isArray(group)) {
    throw new Error("Expected an object for the codesift hook group in " + path);
  }
  const codesift = group as Record<string, unknown>;
  const preToolUse = codesift["PreToolUse"] ?? [];
  if (!Array.isArray(preToolUse)) {
    throw new Error("Expected a PreToolUse list in the codesift hook group in " + path);
  }
  return { original, root, codesift, preToolUse };
}

export async function setupAntigravityHooks(): Promise<boolean | { warning: string }> {
  const path = antigravityHooksPath();
  const config = await loadAntigravityHooks(path).catch((err: unknown) => ({
    warning: "hooks.json unreadable, Antigravity hook not installed: " +
      (err instanceof Error ? err.message : String(err)),
  }));
  if ("warning" in config) return config;

  const { original, root, codesift, preToolUse } = config;
  const configured = preToolUse.some((entry: HookEntry | null) =>
    entry?.matcher === ANTIGRAVITY_PRECHECK_WRITE.matcher && Array.isArray(entry.hooks) &&
    entry.hooks.some((hook: unknown) => {
      const action = hook as { type?: unknown; command?: unknown } | null;
      return action?.type === "command" && action.command === ANTIGRAVITY_PRECHECK_COMMAND;
    }),
  );
  if (configured) {
    return false;
  }

  await ensureDir(dirname(path));
  if (original !== null) {
    await writeFile(`${path}.bak-${Date.now()}`, original, { mode: SECRET_FILE_MODE, flag: "wx" });
  }
  codesift["PreToolUse"] = [...preToolUse, ANTIGRAVITY_PRECHECK_WRITE];
  root["codesift"] = codesift;
  await writeJsonFile(path, root);
  return true;
}

export async function setupGeminiHooks(): Promise<void> {
  const configDir = join(homedir(), ".gemini");
  const settingsPath = join(configDir, "settings.json");
  await ensureDir(configDir);
  const { root, hooks, original } = await loadHooksSection(settingsPath);

  for (const [eventName, hookEntry] of Object.entries(GEMINI_HOOKS)) {
    if (!Array.isArray(hooks[eventName])) {
      hooks[eventName] = [];
    }
    if (!hasCodesiftHook(hooks[eventName])) {
      hooks[eventName].push(hookEntry);
    }
  }

  await saveHooksSection(settingsPath, root, original);
}
