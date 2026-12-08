import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { expect, it, vi } from "vitest";
import { TOOL_DEFINITION_MAP } from "../../../src/register-tools/discovery.js";
import { registerToolDefinition, resetToolRegistrationContext } from "../../../src/register-tools/runtime.js";
import type { ToolResponse } from "../../../src/server-helpers.js";
import { indexFolder } from "../../../src/tools/index-tools.js";
import { detectProjectLanguagesSync } from "../../../src/utils/language-detect.js";

const { stalled, release } = vi.hoisted(() => {
  let release = () => {};
  const stalled = new Promise<void>((resolve) => { release = resolve; });
  return { stalled, release };
});

vi.mock(import("../../../src/tools/index-tools.js"), async (load) => {
  const original = await load();
  return {
    ...original,
    getCodeIndex: async () => {
      await stalled;
      return null;
    },
    streamRepoSymbols: async (repo, query, onBatch, options) => {
      if (query.kinds) return original.streamRepoSymbols(repo, query, onBatch, options);
      await original.streamRepoSymbols(repo, query, async (batch) => {
        await onBatch(batch.filter((symbol) => symbol.name === "firstMatch"));
        await stalled;
        return false;
      }, options);
    },
  };
});

vi.mock(import("../../../src/tools/secret-scan-shared.js"), async (load) => {
  const original = await load();
  return {
    ...original,
    scanFileForSecrets: async (...args: Parameters<typeof original.scanFileForSecrets>) => {
      if (args[1] === "z.ts") await stalled;
      return original.scanFileForSecrets(...args);
    },
  };
});

vi.mock(import("../../../src/tools/graph-native.js"), async (load) => ({
  ...await load(),
  nativeGraphFor: async () => null,
}));

type Handler = (args: Record<string, unknown>) => Promise<ToolResponse>;

function bindTools(repoRoot: string, timeoutMs: number) {
  const handlers = new Map<string, Handler>();
  const server = {
    registerTool(name: string, _config: unknown, handler: Handler) {
      handlers.set(name, handler);
      return { enabled: true };
    },
  } as unknown as Pick<McpServer, "registerTool">;
  const languages = detectProjectLanguagesSync(repoRoot);
  resetToolRegistrationContext(server, languages);
  for (const name of ["audit_scan", "search_patterns", "scan_secrets", "impact_analysis"]) {
    registerToolDefinition(server, { ...TOOL_DEFINITION_MAP.get(name)!, timeoutMs }, languages);
  }
  return (name: string, args: Record<string, unknown> = {}) => handlers.get(name)!({ repo: repoRoot, ...args });
}

it("returns the findings and git changes already available when a whole-repo analysis stalls", async () => {
  const root = await mkdtemp(join(tmpdir(), "codesift-deadline-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--allow-empty", "-qm", "base");
    await writeFile(join(root, "a.ts"), "export function firstMatch() { try { work(); } catch (error) {} }\n");
    await writeFile(join(root, "z.ts"), "export function later() {}\n");
    git("add", "a.ts", "z.ts");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "fixture");
    await indexFolder(root, { watch: false });

    const call = bindTools(root, 1_500);
    // Exercise the scanner's own stop budget as well as the shared MCP deadline.
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => realTimeout(ms === 60_000 ? 900 : ms));
    const replies = await Promise.all([
      call("search_patterns", { pattern: "empty-catch" }),
      call("scan_secrets"),
      call("audit_scan", { checks: "CQ8,CQ11" }),
      call("impact_analysis", { since: "HEAD~1" }),
    ]);
    const [patterns, secrets, audit, impact] = replies.map((reply) => reply.content[0]?.text ?? "");
    expect(patterns).toMatch(/INCOMPLETE[\s\S]*a\.ts:1 function firstMatch/);
    expect(secrets).toMatch(/INCOMPLETE[\s\S]*1\/2 files/);
    expect(audit).toMatch(/INCOMPLETE[\s\S]*CQ8[\s\S]*a\.ts:1[\s\S]*CQ11.*PASS/);
    expect(impact).toMatch(/INCOMPLETE[\s\S]*changed: a\.ts, z\.ts/);
  } finally {
    vi.restoreAllMocks();
    release();
    await rm(root, { recursive: true, force: true });
  }
});
