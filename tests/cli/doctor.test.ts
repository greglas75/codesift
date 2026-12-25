import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMAND_MAP } from "../../src/cli/commands.js";

describe("codesift doctor", () => {
  let home: string;
  let live: string;
  let gone: string;
  let printed: string;

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "codesift-doctor-")));
    live = join(home, "live project");
    gone = join(home, "removed-worktree");
    mkdirSync(live);
    printed = "";
    vi.stubEnv("HOME", home);
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      printed += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(home, { recursive: true, force: true });
  });

  const url = (cwd: string) => `http://127.0.0.1:7077/mcp?client=x&cwd=${encodeURIComponent(cwd)}`;
  const servers = (cwd: string) => ({
    mcpServers: { codesift: { url: url(cwd), headers: { Authorization: "Bearer s3cret-token" } } },
  });

  function write(path: string, content: string | object): string {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    return file;
  }

  async function doctor() {
    await COMMAND_MAP["doctor"]!([], {});
    return JSON.parse(printed);
  }

  it("reports deleted directories in Claude, Codex and project files, and apart from them entries nobody can reach", async () => {
    const claude = write(".claude.json", {
      ...servers(live),
      projects: { [live]: servers(gone), [gone]: servers(gone) },
    });
    write(".codex/config.toml", `[projects.${JSON.stringify(live)}]\ntrust_level = "trusted"\n`);
    const codex = write("live project/.codex/config.toml", `[mcp_servers.codesift]\nurl = "${url(gone)}"\n`);

    const report = await doctor();

    const finding = { project: live, cwd: gone, problem: "no such directory" };
    expect(report).toMatchObject({
      status: "problems",
      http_entries_checked: 4,
      broken_cwd: [{ file: claude, ...finding }, { file: codex, ...finding }],
      unused_entries: [{ file: claude, project: gone, cwd: gone }],
    });
    expect(process.exitCode).toBe(1);
    expect(printed).not.toContain("s3cret-token");
  });

  it("accepts a variable the client expands, and names a config it could not read", async () => {
    write(".cursor/mcp.json", { mcpServers: { codesift: { url: "http://127.0.0.1:7077/mcp?cwd=${workspaceFolder}" } } });
    const broken = write(".gemini/settings.json", "{ not json");
    const report = await doctor();
    expect(report).toMatchObject({ status: "ok", broken_cwd: [], unreadable_configs: [broken] });
    expect(process.exitCode).toBeUndefined();
    expect(readFileSync(broken, "utf-8")).toBe("{ not json");
  });
});
