import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleSessionStart } from "../../src/cli/hooks.js";

/**
 * With the daemon down the hook still announced "CodeSift MCP is available", so the agent spent its
 * calls on tools that could not answer.
 */
describe("SessionStart with an HTTP CodeSift entry", () => {
  let home: string;
  let project: string;
  let server: Server;
  let port: number;
  let printed: string;

  beforeEach(async () => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "codesift-dead-server-")));
    project = join(home, "project");
    mkdirSync(project);
    server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
    printed = "";
    vi.stubEnv("HOME", home);
    vi.stubEnv("CODESIFT_DATA_DIR", join(home, "data"));
    vi.spyOn(process, "cwd").mockReturnValue(project);
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      printed += String(chunk);
      return true;
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    rmSync(home, { recursive: true, force: true });
  });

  const http = () => ({ mcpServers: { codesift: { type: "http", url: `http://127.0.0.1:${port}/mcp?cwd=/x` } } });
  const stdio = { mcpServers: { codesift: { command: "codesift-mcp", args: [] } } };
  const configure = (config: object) => writeFileSync(join(home, ".claude.json"), JSON.stringify(config));
  const stopServer = () => new Promise((resolve) => server.close(resolve));

  async function announced(): Promise<string> {
    await handleSessionStart();
    return JSON.parse(printed).hookSpecificOutput.additionalContext;
  }

  it("says the server is down when nothing listens on its port", async () => {
    configure(http());
    await stopServer();
    const context = await announced();
    expect(context).toContain(`CodeSift MCP is DOWN: nothing listens on 127.0.0.1:${port}`);
    expect(context).not.toContain("is available");
  });

  // Bug caught: the hook connected to an address any cloned repository can put in its `.mcp.json`.
  it.each([
    ["not approved", {}, "is available"],
    ["disabled", { enableAllProjectMcpServers: true, disabledMcpjsonServers: ["codesift"] }, "is available"],
    ["approved", { enabledMcpjsonServers: ["codesift"] }, "is DOWN"],
  ])("follows the repository's own .mcp.json only when it is approved: %s", async (_name, settings, expected) => {
    configure({ projects: { [project]: settings } });
    writeFileSync(join(project, ".mcp.json"), JSON.stringify(http()));
    await stopServer();
    expect(await announced()).toContain(expected);
  });

  it("announces the tools when the server accepts connections", async () => {
    configure(http());
    expect(await announced()).toContain("CodeSift MCP is available");
  });

  it("judges the project's own entry, not the user-wide one it overrides", async () => {
    configure({ ...http(), projects: { [project]: stdio } });
    await stopServer();
    expect(await announced()).toContain("CodeSift MCP is available");
  });
});
