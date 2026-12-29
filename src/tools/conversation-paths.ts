import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { currentCwd, resolveFromCwd } from "../server-helpers/request-context.js";

function getCurrentHomeDir(): string {
  return process.env.HOME ?? process.env.USERPROFILE ?? homedir();
}

export function isConversationIndexRoot(root: string): boolean {
  return root.replaceAll("\\", "/").includes("/.claude/projects/");
}

export function encodeCwdToClaudePath(cwd: string): string {
  return cwd.replace(/\//g, "-");
}

export function getClaudeConversationProjectPath(
  cwd: string,
  homeDir = getCurrentHomeDir(),
): string {
  return join(homeDir, ".claude", "projects", encodeCwdToClaudePath(resolve(cwd)));
}

export function resolveConversationProjectPath(projectPath?: string): string {
  return projectPath ? resolveFromCwd(projectPath) : getClaudeConversationProjectPath(currentCwd());
}
