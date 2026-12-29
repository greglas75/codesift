import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
    expect(report).toMatchObject({ status: "incomplete", broken_cwd: [], unreadable_configs: [broken] });
    expect(process.exitCode).toBe(1);
    expect(readFileSync(broken, "utf-8")).toBe("{ not json");
  });

  // Mode bits do not stop root, nor anyone on Windows.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("reports permission denied on a config or its parent instead of treating it as absent", async () => {
    const file = write(".claude.json", servers(live));
    const nested = write(".cursor/mcp.json", servers(live));
    // A regular file in place of a directory gives ENOTDIR, which really is absence.
    write(".gemini", {});
    try {
      chmodSync(file, 0o000);
      chmodSync(dirname(nested), 0o000);
      expect(await doctor()).toMatchObject({
        status: "incomplete",
        unreadable_configs: [file, nested],
      });
    } finally {
      chmodSync(dirname(nested), 0o700);
      chmodSync(file, 0o600);
    }
  });

  it.each([
    // Clients replace the literal text only, so every window would send this same dead value.
    ["a percent-encoded variable", "cwd=%24%7BworkspaceFolder%7D", 1],
    ["a literal variable in another field", "client=${workspaceFolder}&cwd=%24%7BworkspaceFolder%7D", 1],
    ["a literal variable in a later cwd", "cwd=%24%7BworkspaceFolder%7D&cwd=${workspaceFolder}", 1],
    ["a deleted directory behind a fragment", "cwd=/nonexistent/project#notes", 1],
    ["cwd= that is only in the fragment", "client=x#?cwd=/nonexistent/project", 0],
  ])("reads the URL as the daemon receives it: %s", async (_name, query, broken) => {
    write(".cursor/mcp.json", { mcpServers: { codesift: { url: `http://127.0.0.1:7077/mcp?${query}` } } });
    const report = await doctor();
    expect(report.broken_cwd).toHaveLength(broken);
    expect(JSON.stringify(report.broken_cwd)).not.toContain("#notes");
  });

  it("checks the home directory's own .mcp.json, and no file twice", async () => {
    write(".claude.json", { projects: { [home]: {} } });
    const cursor = write(".cursor/mcp.json", servers(gone));
    const mcp = write(".mcp.json", servers(gone));
    const report = await doctor();
    expect(report.broken_cwd.map((entry: { file: string }) => entry.file)).toEqual([cursor, mcp]);
  });
});
