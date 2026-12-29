import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { join } from "node:path";
import { chmod, mkdtemp, readdir, realpath, rm, readFile, stat, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { parseArgs } from "../../src/cli/args.js";
import { handleSetup } from "../../src/cli/commands-admin.js";

// Mock homedir to use a temp directory
let tempHome: string;

vi.mock("node:os", async () => {
  const actual = await vi.importActual<typeof import("node:os")>("node:os");
  return {
    ...actual,
    homedir: () => tempHome,
  };
});

// Import after mock so the module picks up our homedir
const { setup, setupAll, formatSetupResult, formatSetupLines, SUPPORTED_PLATFORMS, setupClaudeHooks, setupCodexHooks, setupGeminiHooks, setupHooksForPlatform, installRules } =
  await import("../../src/cli/setup.js");

function expectStdioCodesiftEntry(entry: unknown): void {
  expect(entry).toEqual({
    command: expect.stringMatching(/(?:codesift-mcp|npx)$/),
    args: expect.any(Array),
  });
  const record = entry as { command: string; args: string[] };
  expect(record.command.includes("dist/server.js")).toBe(false);
  expect(record.args.some((arg) => arg.includes("dist/server.js"))).toBe(false);
}

// ---------------------------------------------------------------------------
// Test helper: run setup and collect output lines
// ---------------------------------------------------------------------------

async function setupWithLines(
  platform: string,
  options?: Parameters<typeof setup>[1],
): Promise<{ lines: string[] }> {
  const lines = await formatSetupLines(platform, options);
  return { lines };
}

describe("setup", () => {
  let originalGitConfigGlobal: string | undefined;

  beforeEach(async () => {
    tempHome = await mkdtemp(join(tmpdir(), "codesift-setup-"));
    // Isolate `git config --global` from the real ~/.gitconfig.
    // installGitHooks() spawns `git config --global core.hooksPath ...` via
    // execSync; that subprocess does not see our `node:os` mock, so without
    // GIT_CONFIG_GLOBAL it would write into the developer's real ~/.gitconfig
    // and (since hooksDir is computed from the mocked homedir) leave a stale
    // tmp path behind after the test cleans up tempHome.
    originalGitConfigGlobal = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = join(tempHome, ".gitconfig");
  });

  afterEach(async () => {
    if (originalGitConfigGlobal === undefined) {
      delete process.env.GIT_CONFIG_GLOBAL;
    } else {
      process.env.GIT_CONFIG_GLOBAL = originalGitConfigGlobal;
    }
    await rm(tempHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // -------------------------------------------------------------------------
  // Validation
  // -------------------------------------------------------------------------

  it("rejects unknown platform", async () => {
    await expect(setup("vscode")).rejects.toThrow(/Unknown platform.*vscode/);
  });

  it("exports supported platforms", () => {
    expect(SUPPORTED_PLATFORMS).toContain("codex");
    expect(SUPPORTED_PLATFORMS).toContain("claude");
    expect(SUPPORTED_PLATFORMS).toContain("cursor");
    expect(SUPPORTED_PLATFORMS).toContain("gemini");
    expect(SUPPORTED_PLATFORMS).toContain("antigravity");
  });

  // -------------------------------------------------------------------------
  // Codex
  // -------------------------------------------------------------------------

  describe("codex", () => {
    const runCodexSetup = async (...flags: string[]) => {
      try {
        vi.stubEnv("CODEX_HOME", join(tempHome, ".codex"));
        const { positional, flags: parsedFlags } = parseArgs(["codex", "--no-rules", "--no-git-hooks", ...flags]);
        await handleSetup(positional, parsedFlags);
      } finally {
        vi.unstubAllEnvs();
      }
    };

    it.each([
      ["plain setup", []],
      ["setup with --force", ["--force"]],
    ] as const)("%s leaves an HTTP entry intact and still installs the write hook", async (_name, flags) => {
      const configDir = join(tempHome, ".codex");
      const configPath = join(configDir, "config.toml");
      const original = [
        "[mcp_servers.codesift]",
        'url = "http://127.0.0.1:7077/mcp?client=codex"',
        "startup_timeout_sec = 120",
        "required = true",
        'default_tools_approval_mode = "approve"',
        "",
      ].join("\n");
      await mkdir(configDir, { recursive: true });
      await writeFile(configPath, original);

      await runCodexSetup(...flags);

      expect(await readFile(configPath, "utf-8")).toBe(original);
      const hooks = JSON.parse(await readFile(join(configDir, "hooks.json"), "utf-8"));
      expect(hooks.hooks.PreToolUse).toContainEqual({
        matcher: "apply_patch",
        hooks: [{ type: "command", command: "codesift precheck-write --stdin", timeout: 10 }],
      });
    });

    it.each([
      ["single-quoted URL with an existing query and fragment", "url", "'", "https://daemon.example.test:8443/custom/mcp?cwd=%2Fwork%20tree#endpoint", "&"],
      ["double-quoted URL with an apostrophe and ampersand in its path", '"url"', '"', "https://daemon.example.test/tenant's/mcp&client=path#endpoint", "?"],
    ])("adds the missing client ID without replacing a legacy HTTP endpoint or its settings (%s)", async (_name, key, quote, oldUrl, separator) => {
      const configDir = join(tempHome, ".codex");
      const configPath = join(configDir, "config.toml");
      const original = [
        "[mcp_servers.codesift]",
        `  ${key} = ${quote}${oldUrl}${quote} # shared daemon`,
        "startup_timeout_sec = 45",
        "required = true",
        'default_tools_approval_mode = "approve"',
        "[mcp_servers.codesift.http_headers]",
        '"X-Workspace" = "example"',
        "",
      ].join("\n");
      await mkdir(configDir, { recursive: true });
      await writeFile(configPath, original);

      await runCodexSetup();

      expect(await readFile(configPath, "utf-8"))
        .toBe(original.replace("#endpoint", `${separator}client=codex#endpoint`));
    });

    it("creates config.toml when none exists", async () => {
      const result = await setup("codex");

      expect(result.status).toBe("created");
      expect(result.platform).toBe("codex");
      expect(result.config_path).toBe(join(tempHome, ".codex", "config.toml"));

      const content = await readFile(result.config_path, "utf-8");
      expect(content).toContain("[mcp_servers.codesift]");
      expect(content).toMatch(/command = ".*(?:codesift-mcp|npx)"/);
      expect(content).toContain("args = [");
      expect(content).not.toContain("dist/server.js");
      expect(content).toContain("tool_timeout_sec = 120");
      expect(content).toContain("required = true");
    });

    it("appends to existing config.toml", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "config.toml"),
        '[model]\nprovider = "openai"\n',
        "utf-8",
      );

      const result = await setup("codex");
      expect(result.status).toBe("updated");

      const content = await readFile(result.config_path, "utf-8");
      expect(content).toContain('[model]\nprovider = "openai"');
      expect(content).toContain("[mcp_servers.codesift]");
    });

    it("normalizes approval mode when already configured", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "config.toml"),
        '[mcp_servers.codesift]\ncommand = "npx"\n',
        "utf-8",
      );

      const result = await setup("codex");
      expect(result.status).toBe("updated");

      const content = await readFile(result.config_path, "utf-8");
      expect(content).toContain("[mcp_servers.codesift]");
      expect(content).toMatch(/command = ".*(?:codesift-mcp|npx)"/);
      expect(content).toContain('default_tools_approval_mode = "approve"');
      expect(content).toContain("required = true");
    });

    it("skips when already configured with default tool approval", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "config.toml"),
        '[mcp_servers.codesift]\ncommand = "/usr/local/bin/codesift-mcp"\nargs = []\nstartup_timeout_sec = 120\nrequired = true\ndefault_tools_approval_mode = "approve"\n',
        "utf-8",
      );

      const result = await setup("codex");
      expect(result.status).toBe("already_configured");

      const content = await readFile(result.config_path, "utf-8");
      expect(content).toBe('[mcp_servers.codesift]\ncommand = "/usr/local/bin/codesift-mcp"\nargs = []\nstartup_timeout_sec = 120\nrequired = true\ndefault_tools_approval_mode = "approve"\n');
    });

    it("forces an existing CodeSift server to be required", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "config.toml"),
        '[mcp_servers.codesift]\ncommand = "/usr/local/bin/codesift-mcp"\nargs = []\nrequired = false\ndefault_tools_approval_mode = "approve"\n',
        "utf-8",
      );

      const result = await setup("codex");
      expect(result.status).toBe("updated");

      const content = await readFile(result.config_path, "utf-8");
      expect(content).toContain("required = true");
      expect(content).not.toContain("required = false");
    });

    // Every caretaker take that died at start on the sessions host (2026-10-13..19) was "codesift:
    // timed out handshaking with MCP server after 30s" — Codex's default, with required = true.
    it("gives an existing CodeSift server a startup timeout longer than Codex's 30 s default", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "config.toml"),
        '[mcp_servers.codesift]\nurl = "http://127.0.0.1:7077/mcp?client=codex"\nrequired = true\ndefault_tools_approval_mode = "approve"\n[projects."/x"]\ntrust_level = "trusted"\n',
        "utf-8",
      );

      const result = await setup("codex");
      expect(result.status).toBe("updated");

      const content = await readFile(result.config_path, "utf-8");
      // Inside the codesift table, not appended to whichever table happens to come last.
      expect(content).toMatch(/\[mcp_servers\.codesift\](?:(?!\n\[)[\s\S])*\nstartup_timeout_sec = 120\n\[projects/);
    });

    it("keeps a startup timeout the owner set explicitly", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      const original = '[mcp_servers.codesift]\ncommand = "/usr/local/bin/codesift-mcp"\nargs = []\nstartup_timeout_sec = 45\nrequired = true\ndefault_tools_approval_mode = "approve"\n';
      await writeFile(join(configDir, "config.toml"), original, "utf-8");

      const result = await setup("codex");

      expect(result.status).toBe("already_configured");
      expect(await readFile(result.config_path, "utf-8")).toBe(original);
    });

    it("migrates legacy npx/dist-server codex entries to the stable wrapper shape", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "config.toml"),
        '[mcp_servers.codesift]\ncommand = "node"\nargs = ["/Users/greglas/DEV/codesift-mcp/dist/server.js"]\ndefault_tools_approval_mode = "auto"\n',
        "utf-8",
      );

      const result = await setup("codex");
      expect(result.status).toBe("updated");

      const content = await readFile(result.config_path, "utf-8");
      expect(content).toMatch(/command = ".*(?:codesift-mcp|npx)"/);
      expect(content).not.toContain("/DEV/codesift-mcp/dist/server.js");
    });

    it("strips per-tool approval_mode overrides on mcp_servers.codesift when already configured", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      const polluted = [
        '[mcp_servers.codesift]',
        'command = "codesift-mcp"',
        '',
        '[mcp_servers.codesift.tools.search_text]',
        'approval_mode = "approve"',
        '',
        '[mcp_servers.codesift.tools.index_folder]',
        'approval_mode = "approve"',
        '',
        '[mcp_servers.chrome-devtools.tools.fill]',
        'approval_mode = "approve"',
        '',
      ].join("\n");
      await writeFile(join(configDir, "config.toml"), polluted, "utf-8");

      const result = await setup("codex");
      expect(result.status).toBe("updated");
      expect(result.note).toMatch(/removed 2 per-tool approval/);

      const content = await readFile(result.config_path, "utf-8");
      expect(content).not.toMatch(/mcp_servers\.codesift\.tools\./);
      expect(content).toContain('default_tools_approval_mode = "approve"');
      // Non-codesift overrides preserved
      expect(content).toContain("[mcp_servers.chrome-devtools.tools.fill]");
      // Main block preserved
      expect(content).toContain("[mcp_servers.codesift]");
    });

    it("strips overrides AND appends main block when codesift block missing", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      const polluted = [
        '[model]',
        'provider = "openai"',
        '',
        '[mcp_servers.codesift.tools.plan_turn]',
        'approval_mode = "approve"',
        '',
      ].join("\n");
      await writeFile(join(configDir, "config.toml"), polluted, "utf-8");

      const result = await setup("codex");
      expect(result.status).toBe("updated");
      expect(result.note).toMatch(/removed 1 per-tool approval/);

      const content = await readFile(result.config_path, "utf-8");
      expect(content).not.toMatch(/mcp_servers\.codesift\.tools\./);
      expect(content).toContain("[mcp_servers.codesift]");
      expect(content).toContain('[model]');
    });
  });

  // -------------------------------------------------------------------------
  // Claude Code
  // -------------------------------------------------------------------------

  describe("claude", () => {
    it.each([
      { value: [] }, { value: null }, { value: false }, { value: 0 }, { value: "custom" },
    ])("rejects non-object mcpServers ($value) without rewriting the file", async ({ value }) => {
      const file = join(tempHome, ".claude.json");
      const original = JSON.stringify({ theme: "dark", mcpServers: value }) + "\n";
      await writeFile(file, original);

      await expect(setup("claude")).rejects.toThrow(/mcpServers/);
      expect(await readFile(file, "utf-8")).toBe(original);
    });

    it("creates ~/.claude.json when none exists", async () => {
      const result = await setup("claude");

      expect(result.status).toBe("created");
      expect(result.config_path).toBe(join(tempHome, ".claude.json"));

      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expectStdioCodesiftEntry(content.mcpServers.codesift);
    });

    it("adds to existing ~/.claude.json preserving other keys", async () => {
      await writeFile(
        join(tempHome, ".claude.json"),
        JSON.stringify({ theme: "dark", mcpServers: { other: { command: "foo" } } }),
        "utf-8",
      );

      const result = await setup("claude");
      expect(result.status).toBe("updated");

      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(content.theme).toBe("dark");
      expect(content.mcpServers.other.command).toBe("foo");
      expectStdioCodesiftEntry(content.mcpServers.codesift);
    });

    it("adds mcpServers key when missing from existing file", async () => {
      await writeFile(
        join(tempHome, ".claude.json"),
        JSON.stringify({ theme: "dark" }),
        "utf-8",
      );

      const result = await setup("claude");
      expect(result.status).toBe("updated");

      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(content.mcpServers.codesift.command).toMatch(/(?:codesift-mcp|npx)$/);
    });

    it("skips when already configured", async () => {
      await setup("claude");
      const result = await setup("claude");
      expect(result.status).toBe("already_configured");
    });

    it("throws on invalid JSON", async () => {
      await writeFile(join(tempHome, ".claude.json"), "not json{{{", "utf-8");

      await expect(setup("claude")).rejects.toThrow(/Failed to parse/);
    });

    it("treats empty ~/.claude.json as empty object", async () => {
      await writeFile(join(tempHome, ".claude.json"), "", "utf-8");

      const result = await setup("claude");
      expect(result.status).toBe("updated");

      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(content.mcpServers.codesift.command).toMatch(/(?:codesift-mcp|npx)$/);
    });

    it("removes the dead mcpServers.codesift entry from settings.json and keeps everything else", async () => {
      const claudeDir = join(tempHome, ".claude");
      await mkdir(claudeDir, { recursive: true });
      await writeFile(
        join(claudeDir, "settings.json"),
        JSON.stringify({ theme: "dark", mcpServers: { codesift: { command: "x" }, other: { command: "y" } } }),
        "utf-8",
      );

      await setup("claude");

      const settings = JSON.parse(await readFile(join(claudeDir, "settings.json"), "utf-8"));
      expect(settings.theme).toBe("dark");
      expect(settings.mcpServers).toEqual({ other: { command: "y" } });
    });

    it("keeps an existing entry's env when the invocation already matches", async () => {
      await setup("claude");
      const path = join(tempHome, ".claude.json");
      const written = JSON.parse(await readFile(path, "utf-8"));
      written.mcpServers.codesift.env = { CODESIFT_EMBEDDING_PROVIDER: "ollama" };
      await writeFile(path, JSON.stringify(written), "utf-8");

      const result = await setup("claude");

      expect(result.status).toBe("already_configured");
      const after = JSON.parse(await readFile(path, "utf-8"));
      expect(after.mcpServers.codesift.env).toEqual({ CODESIFT_EMBEDDING_PROVIDER: "ollama" });
    });
  });

  // -------------------------------------------------------------------------
  // Cursor
  // -------------------------------------------------------------------------

  describe("--http (shared daemon client)", () => {
    it("writes an HTTP client entry (type/url, no stdio command) for claude", async () => {
      const result = await setup("claude", { http: true, cwd: "/proj/alpha" });
      expect(result.status).toBe("created");
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(content.mcpServers.codesift).toEqual({
        type: "http",
        url: "http://127.0.0.1:7077/mcp?client=claude&cwd=%2Fproj%2Falpha",
      });
      expect(content.mcpServers.codesift.command).toBeUndefined();
    });

    it("pins the project directory into the URL", async () => {
      // The daemon is one process for every client, started in `/`, so the config
      // is the only thing that can say where this client works. Without it, every
      // auto-resolved call returns `Repository "local/" not found`.
      //
      const result = await setup("claude", { http: true, cwd: "/proj/beta" });
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      const url = new URL(content.mcpServers.codesift.url);
      expect(url.searchParams.get("cwd")).toBe("/proj/beta");
    });

    describe("inside a linked git worktree", () => {
      let main: string;
      let worktree: string;

      beforeEach(async () => {
        main = join(await realpath(tempHome), "repo");
        worktree = join(await realpath(tempHome), "repo-worktrees", "task");
        const gitDir = join(main, ".git", "worktrees", "task");
        await mkdir(gitDir, { recursive: true });
        await mkdir(worktree, { recursive: true });
        await writeFile(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
      });

      it("pins the main checkout, which outlives the worktree", async () => {
        const result = await setup("claude", { http: true, cwd: worktree });
        const content = JSON.parse(await readFile(result.config_path, "utf-8"));
        expect(new URL(content.mcpServers.codesift.url).searchParams.get("cwd")).toBe(main);
      });

      it("writes --project under the main checkout, not over the user-wide entry", async () => {
        const path = join(tempHome, ".claude.json");
        const global = { command: "codesift-mcp", args: [] };
        await writeFile(path, JSON.stringify({
          mcpServers: { codesift: global },
          projects: { [main]: { allowedTools: ["x"] } },
        }));
        await setup("claude", { http: true, projectScope: true, cwd: worktree });
        const content = JSON.parse(await readFile(path, "utf-8"));
        expect(content.mcpServers.codesift).toEqual(global);
        expect(Object.keys(content.projects)).toEqual([main]);
        expect(content.projects[main].allowedTools).toEqual(["x"]);
        expect(new URL(content.projects[main].mcpServers.codesift.url).searchParams.get("cwd")).toBe(main);
      });

      it("keeps the worktree itself in Codex's project file, which is deleted with it", async () => {
        const result = await setup("codex", { http: true, projectScope: true, cwd: worktree });
        expect(result.config_path).toBe(join(worktree, ".codex", "config.toml"));
        expect(await readFile(result.config_path, "utf-8")).toContain(encodeURIComponent(worktree));
      });
    });

    it("defaults the pinned directory to the CWD", async () => {
      const result = await setup("claude", { http: true });
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      const url = new URL(content.mcpServers.codesift.url);
      expect(url.searchParams.get("cwd")).toBe(process.cwd());
    });

    it("gives a global-config client a workspace VARIABLE instead of a dead bare URL", async () => {
      // Cursor keeps MCP config in ONE global file. A bare daemon URL would leave
      // every window resolving the daemon's own cwd (`/` under launchd), so the
      // client that most needs the daemon could not use it. Probed against Cursor
      // 1.0 (2026-08-27): it expands `${workspaceFolder}`.
      const result = await setup("cursor", { http: true, cwd: null });
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(content.mcpServers.codesift.url).toBe(
        "http://127.0.0.1:7077/mcp?client=cursor&cwd=${workspaceFolder}",
      );
    });

    it("leaves the placeholder UNENCODED — an encoded one is never expanded", async () => {
      // `searchParams.set` would write `%24%7BworkspaceFolder%7D`. The client
      // substitutes by matching the literal text in its config, so an encoded
      // placeholder silently survives into the request and every project points
      // at the same non-directory.
      const result = await setup("cursor", { http: true, cwd: null });
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(content.mcpServers.codesift.url).toContain("${workspaceFolder}");
      expect(content.mcpServers.codesift.url).not.toContain("%24%7B");
    });

    it("still pins a real directory when one is asked for", async () => {
      // --project overrides the variable: an explicit directory wins.
      const result = await setup("cursor", { http: true, cwd: "/proj/delta" });
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(new URL(content.mcpServers.codesift.url).searchParams.get("cwd")).toBe("/proj/delta");
    });

    it("does not hand the variable to a client that was never measured to expand it", async () => {
      // An unexpanded placeholder reaches the daemon as text and resolves to
      // nothing, so this opts in per client rather than by default.
      const result = await setup("gemini", { http: true, cwd: null });
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      // `client=` is still written: it is what lets the daemon give THIS client its own tool list.
      expect(content.mcpServers.codesift.url).toBe("http://127.0.0.1:7077/mcp?client=gemini");
    });

    it("honors a custom --port in the URL", async () => {
      const result = await setup("claude", { http: true, port: 9001, cwd: "/proj/gamma" });
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      const url = new URL(content.mcpServers.codesift.url);
      expect(url.port).toBe("9001");
      expect(url.searchParams.get("cwd")).toBe("/proj/gamma");
    });


    it("points at a REMOTE daemon when a host is given", async () => {
      // The host was hardcoded to 127.0.0.1, which quietly made `--http` a
      // local-only feature: a shared daemon — the whole reason stateless
      // serving exists — could not be configured without hand-editing every
      // client's JSON. Adding a machine has to be one command.
      // `insecureTransport` is now required to put a bearer token on a plaintext link to
      // another machine — the tailnet case this feature was built for, stated rather than
      // assumed, because the code cannot tell a tailnet address from a public one.
      const result = await setup("claude", {
        http: true, host: "100.69.215.9", port: 7077, token: "secret", cwd: "/proj",
        insecureTransport: true,
      });
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      const url = new URL(content.mcpServers.codesift.url);
      expect(url.hostname).toBe("100.69.215.9");
      expect(url.port).toBe("7077");
      expect(url.searchParams.get("cwd")).toBe("/proj");
      // The server refuses a routable bind without a token, so the client must
      // send one or every call comes back 401.
      expect(content.mcpServers.codesift.headers).toEqual({ Authorization: "Bearer secret" });
    });

    it("keeps the token and other fields when it repairs the directory of an HTTP entry", async () => {
      const file = join(tempHome, ".claude.json");
      const entry = {
        type: "http", url: "http://127.0.0.1:7077/mcp?client=claude&cwd=%2Fgone", timeout: 9,
        headers: { Authorization: "Bearer secret" },
      };
      await writeFile(file, JSON.stringify({ mcpServers: { codesift: entry } }));
      const repaired = async (options: object) => {
        await setup("claude", { http: true, cwd: "/proj", ...options });
        return JSON.parse(await readFile(file, "utf-8")).mcpServers.codesift;
      };
      expect(await repaired({})).toEqual({ ...entry, url: "http://127.0.0.1:7077/mcp?client=claude&cwd=%2Fproj" });
      // Another server must not receive this one's token.
      expect((await repaired({ host: "100.69.215.9" })).headers).toBeUndefined();
    });

    it("refuses to write a bearer token onto a plaintext remote URL", async () => {
      // Without the acknowledgement above, this is a replayable credential on the wire.
      await expect(
        setup("claude", { http: true, host: "100.69.215.9", token: "secret", cwd: "/proj" }),
      ).rejects.toThrow(/plaintext/i);
    });

    it("stays on loopback and sends no auth header when no host is given", async () => {
      const result = await setup("claude", { http: true, cwd: "/proj" });
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(new URL(content.mcpServers.codesift.url).hostname).toBe("127.0.0.1");
      expect(content.mcpServers.codesift.headers).toBeUndefined();
    });
    it("stdio remains the default without the flag", async () => {
      const result = await setup("claude");
      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(content.mcpServers.codesift.command).toMatch(/(?:codesift-mcp|npx)$/);
      expect(content.mcpServers.codesift.type).toBeUndefined();
    });

    it("is idempotent (second --http run → already_configured)", async () => {
      await setup("claude", { http: true });
      const again = await setup("claude", { http: true });
      expect(again.status).toBe("already_configured");
    });

    it("switches an existing stdio entry to http (update)", async () => {
      await setup("claude"); // stdio
      const switched = await setup("claude", { http: true });
      expect(switched.status).toBe("updated");
      const content = JSON.parse(await readFile(switched.config_path, "utf-8"));
      expect(content.mcpServers.codesift.type).toBe("http");
    });

    it("codex --http writes a url-based mcp_servers block", async () => {
      const result = await setup("codex", { http: true });
      const content = await readFile(result.config_path, "utf-8");
      expect(content).toContain("[mcp_servers.codesift]");
      // `client=codex` comes first: it is what tells the daemon this host freezes its tool list,
      // so the whole reveal-dependent surface must be offered up front rather than on request.
      expect(content).toMatch(/url = "http:\/\/127\.0\.0\.1:7077\/mcp\?client=codex/);
      expect(content).not.toContain("command =");
    });
  });

  describe("cursor", () => {
    it("creates mcp.json when none exists", async () => {
      const result = await setup("cursor");

      expect(result.status).toBe("created");
      expect(result.config_path).toBe(join(tempHome, ".cursor", "mcp.json"));

      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expectStdioCodesiftEntry(content.mcpServers.codesift);
    });

    it("skips when already configured", async () => {
      await setup("cursor");
      const result = await setup("cursor");
      expect(result.status).toBe("already_configured");
    });
  });

  // -------------------------------------------------------------------------
  // Gemini CLI
  // -------------------------------------------------------------------------

  describe("gemini", () => {
    it("creates settings.json when none exists", async () => {
      const result = await setup("gemini");

      expect(result.status).toBe("created");
      expect(result.platform).toBe("gemini");
      expect(result.config_path).toBe(join(tempHome, ".gemini", "settings.json"));

      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expectStdioCodesiftEntry(content.mcpServers.codesift);
    });

    it("adds to existing settings.json preserving other keys", async () => {
      const configDir = join(tempHome, ".gemini");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "settings.json"),
        JSON.stringify({ theme: "dark", mcpServers: { other: { command: "foo" } } }),
        "utf-8",
      );

      const result = await setup("gemini");
      expect(result.status).toBe("updated");

      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(content.theme).toBe("dark");
      expect(content.mcpServers.other.command).toBe("foo");
      expectStdioCodesiftEntry(content.mcpServers.codesift);
    });

    it("skips when already configured", async () => {
      await setup("gemini");
      const result = await setup("gemini");
      expect(result.status).toBe("already_configured");
    });
  });

  // -------------------------------------------------------------------------
  // Antigravity
  // -------------------------------------------------------------------------

  describe("antigravity", () => {
    const hooksDir = () => join(tempHome, ".gemini", "config");
    const hooksPath = () => join(hooksDir(), "hooks.json");
    const expectedGroup = {
      PreToolUse: [{
        matcher: "write_file",
        hooks: [{ type: "command", command: "codesift precheck-write --stdin", timeout: 10 }],
      }],
    };

    it("writes the search-first hook in a named global group when setup enables hooks", async () => {
      const { lines } = await setupWithLines("antigravity", { hooks: true });

      expect(JSON.parse(await readFile(hooksPath(), "utf-8"))).toEqual({ codesift: expectedGroup });
      expect(lines).toContain("✓ hooks configured " + hooksPath());
    });

    it("backs up the existing hooks and keeps their group order and owner-only mode", async () => {
      const orca = {
        PreInvocation: [{ type: "command", command: "orca-status", timeout: 10 }],
        PreToolUse: [{
          matcher: "*",
          hooks: [
            { type: "command", command: "orca-tool-status", timeout: 10 },
            { type: "command", command: "codesift precheck-read --stdin", timeout: 10 },
          ],
        }],
      };
      const other = { PreInvocation: [{ type: "command", command: "track-invocation", timeout: 10 }] };
      const original = JSON.stringify({ "orca-status": orca, "other-hook": other });
      await mkdir(hooksDir(), { recursive: true });
      await writeFile(hooksPath(), original);
      await chmod(hooksPath(), 0o600);

      await setup("antigravity", { hooks: true, gitHooks: false });

      const hooks = JSON.parse(await readFile(hooksPath(), "utf-8"));
      expect(hooks).toEqual({ "orca-status": orca, "other-hook": other, codesift: expectedGroup });
      expect(Object.keys(hooks)).toEqual(["orca-status", "other-hook", "codesift"]);
      expect((await stat(hooksPath())).mode & 0o777).toBe(0o600);
      const names = await readdir(hooksDir());
      expect(names.sort()).toEqual(["hooks.json", expect.stringMatching(/^hooks\.json\.bak-\d+/)]);
      expect(await readFile(join(hooksDir(), names[1]!), "utf-8")).toBe(original);
    });

    it("reports that the hook is already configured and leaves its bytes untouched on rerun", async () => {
      await setupWithLines("antigravity", { hooks: true });
      const original = JSON.stringify(JSON.parse(await readFile(hooksPath(), "utf-8")));
      await writeFile(hooksPath(), original);

      const { lines } = await setupWithLines("antigravity", { hooks: true });

      expect(lines).toContain("✓ hooks already configured " + hooksPath());
      expect(await readFile(hooksPath(), "utf-8")).toBe(original);
      expect(await readdir(hooksDir())).toEqual(["hooks.json"]);
    });

    it.each([
      ["a Node invocation", "codesift", "write_file", "node /x/dist/cli.js precheck-write --stdin"],
      ["a broader matcher in another group", "custom", "write_file|edit_file", "codesift precheck-write --stdin"],
    ])("does not duplicate an existing write precheck with %s", async (_name, group, matcher, command) => {
      const original = JSON.stringify({
        [group]: { PreToolUse: [{ matcher, hooks: [{ type: "command", command, timeout: 10 }] }] },
      });
      await mkdir(hooksDir(), { recursive: true });
      await writeFile(hooksPath(), original);

      const { lines } = await setupWithLines("antigravity", { hooks: true });

      expect(lines).toContain("✓ hooks already configured " + hooksPath());
      expect(await readFile(hooksPath(), "utf-8")).toBe(original);
      expect(await readdir(hooksDir())).toEqual(["hooks.json"]);
    });

    it("does not write a hook file when setup disables hooks", async () => {
      await setupWithLines("antigravity", { hooks: false });
      expect(existsSync(hooksPath())).toBe(false);
    });

    it.each([
      ["empty", "", "exists but is empty"],
      ["whitespace-only", " \n\t", "exists but is empty"],
      ["invalid JSON", '{"codesift":', "Failed to parse"],
    ])("warns and leaves %s Antigravity hooks untouched", async (_name, original, reason) => {
      await mkdir(hooksDir(), { recursive: true });
      await writeFile(hooksPath(), original);

      const { lines } = await setupWithLines("antigravity", { hooks: true });

      const warning = lines.find((line) => line.includes("hooks.json unreadable, Antigravity hook not installed: "));
      expect(warning).toContain(reason);
      expect(lines).not.toContain("✓ hooks configured " + hooksPath());
      expect(await readFile(hooksPath(), "utf-8")).toBe(original);
      expect(await readdir(hooksDir())).toEqual(["hooks.json"]);
    });

    it("continues setup all through Kimi when Antigravity hooks are unreadable", async () => {
      await mkdir(hooksDir(), { recursive: true });
      await writeFile(hooksPath(), "");
      const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
      try {
        vi.stubEnv("CODEX_HOME", join(tempHome, ".codex"));
        const { positional, flags } = parseArgs(["all", "--no-rules", "--no-git-hooks"]);

        await handleSetup(positional, flags);

        expect(output.mock.calls.flat().join("")).toContain("hooks.json unreadable, Antigravity hook not installed: ");
        const kimi = JSON.parse(await readFile(join(tempHome, ".kimi-code", "mcp.json"), "utf-8"));
        expectStdioCodesiftEntry(kimi.mcpServers.codesift);
      } finally {
        output.mockRestore();
        vi.unstubAllEnvs();
      }
    });

    it("creates mcp_config.json when none exists", async () => {
      const result = await setup("antigravity");

      expect(result.status).toBe("created");
      expect(result.platform).toBe("antigravity");
      expect(result.config_path).toBe(join(tempHome, ".gemini", "antigravity", "mcp_config.json"));

      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expectStdioCodesiftEntry(content.mcpServers.codesift);
    });

    it("adds to existing mcp_config.json preserving other keys", async () => {
      const configDir = join(tempHome, ".gemini", "antigravity");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "mcp_config.json"),
        JSON.stringify({ theme: "dark", mcpServers: { other: { command: "foo" } } }),
        "utf-8",
      );

      const result = await setup("antigravity");
      expect(result.status).toBe("updated");

      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expect(content.theme).toBe("dark");
      expect(content.mcpServers.other.command).toBe("foo");
      expectStdioCodesiftEntry(content.mcpServers.codesift);
    });

    it("skips when already configured", async () => {
      await setup("antigravity");
      const result = await setup("antigravity");
      expect(result.status).toBe("already_configured");
    });

    it("treats empty mcp_config.json as empty object", async () => {
      const configDir = join(tempHome, ".gemini", "antigravity");
      await mkdir(configDir, { recursive: true });
      await writeFile(join(configDir, "mcp_config.json"), "", "utf-8");

      const result = await setup("antigravity");
      expect(result.status).toBe("updated");

      const content = JSON.parse(await readFile(result.config_path, "utf-8"));
      expectStdioCodesiftEntry(content.mcpServers.codesift);
    });
  });

  // -------------------------------------------------------------------------
  // setupAll
  // -------------------------------------------------------------------------

  describe("setupAll", () => {
    it("configures all platforms", async () => {
      const results = await setupAll();

      expect(results).toHaveLength(SUPPORTED_PLATFORMS.length);
      for (const result of results) {
        expect(result.status).toBe("created");
      }
      const platforms = results.map((r) => r.platform);
      expect(platforms).toContain("codex");
      expect(platforms).toContain("claude");
      expect(platforms).toContain("cursor");
      expect(platforms).toContain("gemini");
      expect(platforms).toContain("antigravity");
    });

    it("is idempotent — second run returns already_configured for all", async () => {
      await setupAll();
      const results = await setupAll();

      for (const result of results) {
        expect(result.status).toBe("already_configured");
      }
    });
  });

  // -------------------------------------------------------------------------
  // formatSetupResult
  // -------------------------------------------------------------------------

  describe("formatSetupResult", () => {
    it("formats created status", () => {
      const msg = formatSetupResult({
        platform: "codex",
        config_path: "/home/.codex/config.toml",
        status: "created",
      });
      expect(msg).toContain("Created");
      expect(msg).toContain("config.toml");
    });

    it("formats updated status", () => {
      const msg = formatSetupResult({
        platform: "claude",
        config_path: "/home/.claude/settings.json",
        status: "updated",
      });
      expect(msg).toContain("Added");
      expect(msg).toContain("settings.json");
    });

    it("formats already_configured status", () => {
      const msg = formatSetupResult({
        platform: "cursor",
        config_path: "/home/.cursor/mcp.json",
        status: "already_configured",
      });
      expect(msg).toContain("already configured");
    });

    it("includes rules file path when rules were installed (action: created)", () => {
      const msg = formatSetupResult(
        {
          platform: "claude",
          config_path: "/home/.claude/settings.json",
          status: "created",
        },
        { path: "/home/.claude/rules/codesift.md", action: "created" },
      );
      expect(msg).toContain("/home/.claude/rules/codesift.md");
      expect(msg).toContain("created");
    });

    it("includes rules file path when rules were updated (action: updated)", () => {
      const msg = formatSetupResult(
        {
          platform: "claude",
          config_path: "/home/.claude/settings.json",
          status: "updated",
        },
        { path: "/home/.claude/rules/codesift.md", action: "updated" },
      );
      expect(msg).toContain("/home/.claude/rules/codesift.md");
      expect(msg).toContain("updated");
    });

    it("omits rules line when rules result action is skipped", () => {
      const msg = formatSetupResult(
        {
          platform: "claude",
          config_path: "/home/.claude/settings.json",
          status: "created",
        },
        { path: "/home/.claude/rules/codesift.md", action: "skipped" },
      );
      expect(msg).not.toContain("/home/.claude/rules/codesift.md");
    });

    it("omits rules line when no rules result passed", () => {
      const msg = formatSetupResult({
        platform: "codex",
        config_path: "/home/.codex/config.toml",
        status: "created",
      });
      // No rules path in output
      expect(msg).not.toContain("rules");
    });
  });

  // -------------------------------------------------------------------------
  // setup output lines — claude with config + rules + hooks
  // -------------------------------------------------------------------------

  describe("setup output lines", () => {
    it("setup('claude', { rules: true, hooks: true }) produces config + rules + hooks lines", async () => {
      const { lines } = await setupWithLines("claude", { rules: true, hooks: true });

      // config line
      expect(lines.some((l) => l.includes("settings.json"))).toBe(true);
      // rules line
      expect(lines.some((l) => l.includes("codesift.md"))).toBe(true);
      // hooks line
      expect(lines.some((l) => l.toLowerCase().includes("hook"))).toBe(true);
    });

    it("setup('codex') produces only config line (no rules, no hooks)", async () => {
      const { lines } = await setupWithLines("codex");

      expect(lines.some((l) => l.includes("config.toml"))).toBe(true);
      expect(lines.some((l) => l.includes("codesift.md"))).toBe(false);
      expect(lines.some((l) => l.toLowerCase().includes("hook"))).toBe(false);
    });

    it("reports only the MCP config for Cursor with hooks enabled", async () => {
      const { lines } = await setupWithLines("cursor", { hooks: true });

      expect(lines).toEqual([expect.stringContaining("mcp.json")]);
    });
  });

  // -------------------------------------------------------------------------
  // Idempotency
  // -------------------------------------------------------------------------

  it("is idempotent — running twice returns already_configured", async () => {
    const first = await setup("codex");
    expect(first.status).toBe("created");

    const second = await setup("codex");
    expect(second.status).toBe("already_configured");
  });

  // -------------------------------------------------------------------------
  // Hook installation via setup("claude", { hooks: true })
  // -------------------------------------------------------------------------

  describe("hook installation", () => {
    it("setup('claude', { hooks: true }) writes PreToolUse + PostToolUse entries", async () => {
      const result = await setup("claude", { hooks: true });
      expect(result.status).toBe("created");

      const settingsPath = join(tempHome, ".claude", "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf-8"));

      const preToolUse = settings.hooks?.PreToolUse as Array<{ matcher: string }> | undefined;
      expect(preToolUse).toBeDefined();
      expect(preToolUse!.some((h) => h.matcher === "Read")).toBe(true);

      const postToolUse = settings.hooks?.PostToolUse as Array<{ matcher: string }> | undefined;
      expect(postToolUse).toBeDefined();
      expect(postToolUse!.some((h) => h.matcher === "Write|Edit")).toBe(true);
    });

    it("hook installation is idempotent (no duplicates on second run)", async () => {
      await setup("claude", { hooks: true });
      await setup("claude", { hooks: true });

      const settingsPath = join(tempHome, ".claude", "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf-8"));

      const preToolUse = settings.hooks?.PreToolUse as Array<{ matcher: string }> | undefined;
      const preReadCount = preToolUse!.filter((h) => h.matcher === "Read").length;
      expect(preReadCount).toBe(1);

      const postToolUse = settings.hooks?.PostToolUse as Array<{ matcher: string }> | undefined;
      const postWriteCount = postToolUse!.filter((h) => h.matcher === "Write|Edit").length;
      expect(postWriteCount).toBe(1);
    });

    it("every input-dependent Claude hook command carries --stdin (incl. session-start)", async () => {
      await setup("claude", { hooks: true });
      const settingsPath = join(tempHome, ".claude", "settings.json");
      const settings = JSON.parse(await readFile(settingsPath, "utf-8"));

      const cmds: string[] = [];
      for (const entries of Object.values(settings.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>)) {
        for (const e of entries) for (const hk of e.hooks) cmds.push(hk.command);
      }
      const codesiftCmds = cmds.filter((c) => c.includes("codesift"));
      expect(codesiftCmds.length).toBeGreaterThan(0);
      for (const c of codesiftCmds) {
        // index-conversations uses --quiet (Stop hook). Everything else —
        // including session-start (needs session_id for wiki telemetry) — reads stdin.
        if (c.includes("index-conversations")) continue;
        expect(c, `hook "${c}" must read stdin`).toContain("--stdin");
      }
    });

    it("upgrades a pre-0.8.12 install that wrote stdin hooks without --stdin (in place, no dup)", async () => {
      const claudeDir = join(tempHome, ".claude");
      await mkdir(claudeDir, { recursive: true });
      const settingsPath = join(claudeDir, "settings.json");
      // Simulate the broken legacy install: postindex-file + precheck-read with no flag.
      await writeFile(
        settingsPath,
        JSON.stringify({
          hooks: {
            PreToolUse: [{ matcher: "Read", hooks: [{ type: "command", command: "codesift precheck-read" }] }],
            PostToolUse: [{ matcher: "Write|Edit", hooks: [{ type: "command", command: "codesift postindex-file" }] }],
          },
        }),
        "utf-8",
      );

      await setupClaudeHooks();
      const settings = JSON.parse(await readFile(settingsPath, "utf-8"));

      const post = settings.hooks.PostToolUse as Array<{ matcher: string; hooks: Array<{ command: string }> }>;
      const writeEntries = post.filter((h) => h.matcher === "Write|Edit");
      expect(writeEntries).toHaveLength(1); // upgraded in place, not duplicated
      expect(writeEntries[0]!.hooks[0]!.command).toBe("codesift postindex-file --stdin");

      const pre = settings.hooks.PreToolUse as Array<{ matcher: string; hooks: Array<{ command: string }> }>;
      const readEntry = pre.find((h) => h.matcher === "Read")!;
      expect(readEntry.hooks[0]!.command).toBe("codesift precheck-read --stdin");
    });

    it("retires session-gate + sentinel-writer from an existing install (0.8.14)", async () => {
      const claudeDir = join(tempHome, ".claude");
      await mkdir(claudeDir, { recursive: true });
      const settingsPath = join(claudeDir, "settings.json");
      // A 0.8.12/0.8.13 install carried the retired hooks.
      await writeFile(
        settingsPath,
        JSON.stringify({
          hooks: {
            PreToolUse: [
              { matcher: "", hooks: [{ type: "command", command: "codesift session-gate --stdin" }] },
              { matcher: "Read", hooks: [{ type: "command", command: "codesift precheck-read --stdin" }] },
            ],
            PostToolUse: [
              { matcher: "Write|Edit", hooks: [{ type: "command", command: "codesift postindex-file --stdin" }] },
              { matcher: "mcp__codesift__.*", hooks: [{ type: "command", command: "codesift sentinel-writer --stdin" }] },
            ],
          },
        }),
        "utf-8",
      );

      await setupClaudeHooks();
      const settings = JSON.parse(await readFile(settingsPath, "utf-8"));

      const allCmds = JSON.stringify(settings.hooks);
      expect(allCmds).not.toContain("session-gate");
      expect(allCmds).not.toContain("sentinel-writer");
      // Survivors stay intact.
      expect(allCmds).toContain("codesift precheck-read --stdin");
      expect(allCmds).toContain("codesift postindex-file --stdin");
      // The PostToolUse mcp matcher block (only held sentinel-writer) is gone.
      const post = settings.hooks.PostToolUse as Array<{ matcher: string }>;
      expect(post.some((h) => h.matcher === "mcp__codesift__.*")).toBe(false);
    });

    it("keeps foreign settings and leaves an already-configured file untouched", async () => {
      // Hooks are auto-installed on EVERY MCP server start; with ~20 sessions a rewrite per
      // start raced other writers and corrupted settings.json. A no-op start must not write.
      const claudeDir = join(tempHome, ".claude");
      await mkdir(claudeDir, { recursive: true });
      const settingsPath = join(claudeDir, "settings.json");
      await writeFile(settingsPath, JSON.stringify({ theme: "light", enabledPlugins: { "x@y": true } }), "utf-8");

      await setupClaudeHooks();
      const configured = JSON.parse(await readFile(settingsPath, "utf-8"));
      expect(configured.theme).toBe("light");
      expect(configured.enabledPlugins).toEqual({ "x@y": true });
      expect(JSON.stringify(configured.hooks)).toContain("codesift precheck-read --stdin");

      // Compact formatting a CodeSift write would never produce: any rewrite shows up.
      const compact = JSON.stringify(configured);
      await writeFile(settingsPath, compact, "utf-8");
      await setupClaudeHooks();
      expect(await readFile(settingsPath, "utf-8")).toBe(compact);
    });

    it("refuses an existing but empty settings.json instead of rebuilding it", async () => {
      // An empty file here is almost always one caught mid-write by another process;
      // treating it as {} is what replaced a full config with a hooks-only one.
      const claudeDir = join(tempHome, ".claude");
      await mkdir(claudeDir, { recursive: true });
      const settingsPath = join(claudeDir, "settings.json");
      await writeFile(settingsPath, "", "utf-8");

      await expect(setupClaudeHooks()).rejects.toThrow(/exists but is empty/);
      expect(await readFile(settingsPath, "utf-8")).toBe("");
    });

    it("setup('claude') without hooks flag does NOT write hook entries", async () => {
      await setup("claude");

      // The MCP entry goes to ~/.claude.json, so without --hooks nothing writes settings.json.
      expect(existsSync(join(tempHome, ".claude", "settings.json"))).toBe(false);
      const config = JSON.parse(await readFile(join(tempHome, ".claude.json"), "utf-8"));
      expect(config.hooks).toBeUndefined();
    });

    it("merges hooks into existing settings.json without overwriting other hooks", async () => {
      const claudeDir = join(tempHome, ".claude");
      await mkdir(claudeDir, { recursive: true });
      const settingsPath = join(claudeDir, "settings.json");

      // Write existing Stop hook
      await writeFile(
        settingsPath,
        JSON.stringify({
          hooks: {
            Stop: [{ matcher: "", hooks: [{ type: "command", command: "existing-stop-hook" }] }],
          },
        }),
        "utf-8",
      );

      await setup("claude", { hooks: true });

      const settings = JSON.parse(await readFile(settingsPath, "utf-8"));

      // Existing Stop hook must be preserved
      const stopHooks = settings.hooks?.Stop as Array<unknown> | undefined;
      expect(stopHooks).toBeDefined();
      expect(stopHooks!.length).toBe(1);

      // New hooks must be added
      expect(settings.hooks?.PreToolUse).toBeDefined();
      expect(settings.hooks?.PostToolUse).toBeDefined();
    });

    it("migrates codesift hooks out of legacy ~/.claude/settings.local.json", async () => {
      const claudeDir = join(tempHome, ".claude");
      await mkdir(claudeDir, { recursive: true });
      const legacyPath = join(claudeDir, "settings.local.json");

      // Legacy file as written by setup ≤0.8.9: codesift hooks + one user hook
      await writeFile(
        legacyPath,
        JSON.stringify({
          permissions: { allow: ["Bash(ls:*)"] },
          hooks: {
            SessionStart: [
              { matcher: "", hooks: [{ type: "command", command: "codesift session-start" }] },
            ],
            PostToolUse: [
              { matcher: "Write|Edit", hooks: [{ type: "command", command: "codesift postindex-file" }] },
              { matcher: "Skill", hooks: [{ type: "command", command: "my-own-logger.sh" }] },
            ],
          },
        }),
        "utf-8",
      );

      await setup("claude", { hooks: true });

      // Canonical hooks land in settings.json
      const settings = JSON.parse(
        await readFile(join(claudeDir, "settings.json"), "utf-8"),
      );
      expect(settings.hooks?.SessionStart).toBeDefined();

      // Legacy file: codesift entries removed, user hook + other keys preserved
      const legacy = JSON.parse(await readFile(legacyPath, "utf-8"));
      expect(legacy.permissions).toEqual({ allow: ["Bash(ls:*)"] });
      expect(legacy.hooks.SessionStart).toBeUndefined();
      expect(legacy.hooks.PostToolUse).toHaveLength(1);
      expect(legacy.hooks.PostToolUse[0].hooks[0].command).toBe("my-own-logger.sh");
    });
  });

  // -------------------------------------------------------------------------
  // installRules
  // -------------------------------------------------------------------------

  describe("installRules", () => {
    it("setup('claude', { rules: true }) creates .claude/rules/codesift.md", async () => {
      await setup("claude", { rules: true });

      const rulesPath = join(tempHome, ".claude", "rules", "codesift.md");
      expect(existsSync(rulesPath)).toBe(true);

      const content = await readFile(rulesPath, "utf-8");
      expect(content).toMatch(/^<!-- codesift-rules v/);
      expect(content).toContain("Tool Mapping");
    });

    it("setup('cursor', { rules: true }) creates .cursor/rules/codesift.mdc", async () => {
      await setup("cursor", { rules: true });

      const rulesPath = join(tempHome, ".cursor", "rules", "codesift.mdc");
      expect(existsSync(rulesPath)).toBe(true);

      const content = await readFile(rulesPath, "utf-8");
      expect(content).toMatch(/<!-- codesift-rules v/);
      expect(content).toContain("Tool Mapping");
    });

    it("re-run with same version and unmodified content → skipped", async () => {
      await setup("claude", { rules: true });
      const result = await installRules("claude", tempHome, { rules: true });

      expect(result.action).toBe("skipped");
    });

    it("user-modified rules file → skipped with warning (no overwrite)", async () => {
      await setup("claude", { rules: true });

      // Simulate user modification
      const rulesPath = join(tempHome, ".claude", "rules", "codesift.md");
      const original = await readFile(rulesPath, "utf-8");
      await writeFile(rulesPath, original + "\n## My Custom Section\n", "utf-8");

      const result = await installRules("claude", tempHome, { rules: true });

      expect(result.action).toBe("skipped");
      expect(result.warning).toBeDefined();
      expect(result.warning).toMatch(/modified/i);

      // File should NOT be overwritten
      const content = await readFile(rulesPath, "utf-8");
      expect(content).toContain("My Custom Section");
    });

    it("force: true on modified file → force-updated", async () => {
      await setup("claude", { rules: true });

      // Simulate user modification
      const rulesPath = join(tempHome, ".claude", "rules", "codesift.md");
      const original = await readFile(rulesPath, "utf-8");
      await writeFile(rulesPath, original + "\n## My Custom Section\n", "utf-8");

      const result = await installRules("claude", tempHome, { rules: true, force: true });

      expect(result.action).toBe("force-updated");

      // File should be overwritten — no custom section
      const content = await readFile(rulesPath, "utf-8");
      expect(content).not.toContain("My Custom Section");
    });

    it("setup('claude', { rules: false }) → no rules file created", async () => {
      await setup("claude", { rules: false });

      const rulesPath = join(tempHome, ".claude", "rules", "codesift.md");
      expect(existsSync(rulesPath)).toBe(false);
    });

    it("auto-creates .claude/rules/ directory if absent", async () => {
      const rulesDir = join(tempHome, ".claude", "rules");
      expect(existsSync(rulesDir)).toBe(false);

      await installRules("claude", tempHome, { rules: true });

      expect(existsSync(rulesDir)).toBe(true);
      expect(existsSync(join(rulesDir, "codesift.md"))).toBe(true);
    });

    // -----------------------------------------------------------------------
    // Codex — append-mode rules into AGENTS.md in cwd
    // -----------------------------------------------------------------------

    describe("codex append-mode rules", () => {
      let tempCwd: string;

      beforeEach(async () => {
        tempCwd = await mkdtemp(join(tmpdir(), "codesift-codex-cwd-"));
        vi.spyOn(process, "cwd").mockReturnValue(tempCwd);
      });

      afterEach(async () => {
        vi.restoreAllMocks();
        await rm(tempCwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      });

      it("creates AGENTS.md with delimited block when file does not exist", async () => {
        const result = await installRules("codex", tempHome, { rules: true });

        expect(result.action).toBe("created");
        const agentsPath = join(tempCwd, "AGENTS.md");
        expect(existsSync(agentsPath)).toBe(true);

        const content = await readFile(agentsPath, "utf-8");
        expect(content).toContain("<!-- codesift-rules-start -->");
        expect(content).toContain("<!-- codesift-rules-end -->");
        expect(result.path).toBe(agentsPath);
      });

      it("re-run codex: block replaced in-place, not duplicated", async () => {
        await installRules("codex", tempHome, { rules: true });
        const second = await installRules("codex", tempHome, { rules: true });

        const agentsPath = join(tempCwd, "AGENTS.md");
        const content = await readFile(agentsPath, "utf-8");

        const startCount = (content.match(/<!-- codesift-rules-start -->/g) ?? []).length;
        const endCount = (content.match(/<!-- codesift-rules-end -->/g) ?? []).length;
        expect(startCount).toBe(1);
        expect(endCount).toBe(1);
        expect(second.action).toBe("skipped");
      });

      it("appends block to AGENTS.md that already has user content", async () => {
        const agentsPath = join(tempCwd, "AGENTS.md");
        await writeFile(agentsPath, "# My Project\n\nSome instructions.\n", "utf-8");

        await installRules("codex", tempHome, { rules: true });

        const content = await readFile(agentsPath, "utf-8");
        expect(content).toContain("# My Project");
        expect(content).toContain("<!-- codesift-rules-start -->");
        expect(content).toContain("<!-- codesift-rules-end -->");
      });

      it("preserves existing user content before block on re-run", async () => {
        const agentsPath = join(tempCwd, "AGENTS.md");
        await writeFile(agentsPath, "# My Project\n\nSome instructions.\n", "utf-8");

        await installRules("codex", tempHome, { rules: true });
        await installRules("codex", tempHome, { rules: true });

        const content = await readFile(agentsPath, "utf-8");
        expect(content).toContain("# My Project");

        // Only one block pair
        const startCount = (content.match(/<!-- codesift-rules-start -->/g) ?? []).length;
        expect(startCount).toBe(1);
      });

      it("setup('codex', { rules: true }) uses installRules codex path", async () => {
        const result = await setup("codex", { rules: true });
        expect(result.platform).toBe("codex");

        const agentsPath = join(tempCwd, "AGENTS.md");
        expect(existsSync(agentsPath)).toBe(true);
      });
    });

    // -----------------------------------------------------------------------
    // Gemini — append-mode rules into GEMINI.md in cwd
    // -----------------------------------------------------------------------

    describe("gemini append-mode rules", () => {
      let tempCwd: string;

      beforeEach(async () => {
        tempCwd = await mkdtemp(join(tmpdir(), "codesift-gemini-cwd-"));
        vi.spyOn(process, "cwd").mockReturnValue(tempCwd);
      });

      afterEach(async () => {
        vi.restoreAllMocks();
        await rm(tempCwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      });

      it("creates GEMINI.md with delimited block when file does not exist", async () => {
        const result = await installRules("gemini", tempHome, { rules: true });

        expect(result.action).toBe("created");
        const geminiPath = join(tempCwd, "GEMINI.md");
        expect(existsSync(geminiPath)).toBe(true);

        const content = await readFile(geminiPath, "utf-8");
        expect(content).toContain("<!-- codesift-rules-start -->");
        expect(content).toContain("<!-- codesift-rules-end -->");
        expect(result.path).toBe(geminiPath);
      });

      it("re-run gemini: block replaced in-place, not duplicated", async () => {
        await installRules("gemini", tempHome, { rules: true });
        const second = await installRules("gemini", tempHome, { rules: true });

        const geminiPath = join(tempCwd, "GEMINI.md");
        const content = await readFile(geminiPath, "utf-8");

        const startCount = (content.match(/<!-- codesift-rules-start -->/g) ?? []).length;
        const endCount = (content.match(/<!-- codesift-rules-end -->/g) ?? []).length;
        expect(startCount).toBe(1);
        expect(endCount).toBe(1);
        expect(second.action).toBe("skipped");
      });

      it("setup('gemini', { rules: true }) uses installRules gemini path", async () => {
        const result = await setup("gemini", { rules: true });
        expect(result.platform).toBe("gemini");

        const geminiPath = join(tempCwd, "GEMINI.md");
        expect(existsSync(geminiPath)).toBe(true);
      });
    });

    it("version change with unmodified template hash → updated", async () => {
      await setup("claude", { rules: true });

      const rulesPath = join(tempHome, ".claude", "rules", "codesift.md");
      const content = await readFile(rulesPath, "utf-8");
      // Simulate an older version header but keep the same body hash
      const modified = content.replace(/v[\d.]+/, "v0.0.1");
      await writeFile(rulesPath, modified, "utf-8");

      const result = await installRules("claude", tempHome, { rules: true });
      expect(result.action).toBe("updated");
    });
  });

  // -------------------------------------------------------------------------
  // Codex hooks
  // -------------------------------------------------------------------------

  describe("setupCodexHooks", () => {
    const precheckEntry = {
      matcher: "apply_patch",
      hooks: [{ type: "command", command: "codesift precheck-write --stdin", timeout: 10 }],
    };
    const hooksFile = () => join(tempHome, ".codex", "hooks.json");
    const readHooks = async () => JSON.parse(await readFile(hooksFile(), "utf-8")).hooks;

    it("creates hooks.json with only the apply_patch search-first gate when none exists", async () => {
      await setupCodexHooks();

      // Bug caught: Codex creates files through apply_patch, so without this entry the gate never sees them.
      expect(await readHooks()).toEqual({ PreToolUse: [precheckEntry] });
    });

    it("is idempotent — no duplicates and no rewrite on the second run", async () => {
      await setupCodexHooks();
      const first = await readFile(hooksFile(), "utf-8");
      await setupCodexHooks();

      expect(await readFile(hooksFile(), "utf-8")).toBe(first);
    });

    it("preserves existing non-CodeSift hooks and appends the gate after them", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "hooks.json"),
        JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "my-hook" }] }] } }),
        "utf-8",
      );

      await setupCodexHooks();

      const hooks = await readHooks();
      expect(hooks.PreToolUse).toHaveLength(2);
      expect(hooks.PreToolUse[0].hooks[0].command).toBe("my-hook");
      expect(hooks.PreToolUse[1]).toEqual(precheckEntry);
      expect(hooks.Stop).toBeUndefined();
    });

    it("adds the gate even when the user already has an apply_patch hook of their own", async () => {
      // Bug caught: deduping on the matcher alone would skip ours whenever someone else owns "apply_patch".
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "hooks.json"),
        JSON.stringify({ hooks: { PreToolUse: [{ matcher: "apply_patch", hooks: [{ type: "command", command: "my-patch-hook" }] }] } }),
        "utf-8",
      );

      await setupCodexHooks();

      const commands = (await readHooks()).PreToolUse.map((e: { hooks: Array<{ command: string }> }) => e.hooks[0]?.command);
      expect(commands).toEqual(["my-patch-hook", "codesift precheck-write --stdin"]);
    });

    it("keeps the gate in place when it sits before another hook (Codex trusts a hook by its position)", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      const input = JSON.stringify({ hooks: { PreToolUse: [precheckEntry, { matcher: "Bash", hooks: [{ type: "command", command: "my-hook" }] }] } });
      await writeFile(join(configDir, "hooks.json"), input, "utf-8");

      await setupCodexHooks();

      expect((await readHooks()).PreToolUse).toEqual([precheckEntry, { matcher: "Bash", hooks: [{ type: "command", command: "my-hook" }] }]);
    });

    it("leaves the gate's index alone when legacy entries sit after it, and shifts it once when they sit before it", async () => {
      // Codex trusts a hook as `hooks.json:pre_tool_use:<index>`. Entries after the gate may go without moving it;
      // an entry before it cannot go without moving it — documented in setupCodexHooks, so the owner re-trusts once.
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      const mine = { matcher: "Bash", hooks: [{ type: "command", command: "my-hook" }] };
      const legacy = { matcher: "Bash", hooks: [{ type: "command", command: "codesift precheck-bash --stdin" }] };
      await writeFile(join(configDir, "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [mine, precheckEntry, legacy] } }), "utf-8");

      await setupCodexHooks();
      expect((await readHooks()).PreToolUse).toEqual([mine, precheckEntry]);

      await writeFile(join(configDir, "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [legacy, mine, precheckEntry] } }), "utf-8");
      await setupCodexHooks();
      expect((await readHooks()).PreToolUse).toEqual([mine, precheckEntry]);
    });

    it("removes legacy CodeSift shell hooks but installs the gate", async () => {
      const configDir = join(tempHome, ".codex");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "hooks.json"),
        JSON.stringify({
          hooks: {
            PreToolUse: [
              { matcher: "Bash", hooks: [{ type: "command", command: "codesift precheck-bash --stdin" }] },
              { matcher: "Bash", hooks: [{ type: "command", command: "my-hook" }] },
            ],
            Stop: [{ matcher: "", hooks: [{ type: "command", command: "codesift index-conversations --quiet" }] }],
          },
        }),
        "utf-8",
      );

      await setupCodexHooks();

      const hooks = await readHooks();
      expect(hooks.PreToolUse.map((e: { hooks: Array<{ command: string }> }) => e.hooks[0]?.command)).toEqual([
        "my-hook",
        "codesift precheck-write --stdin",
      ]);
      expect(hooks.Stop).toBeUndefined();
    });
  });

  // -------------------------------------------------------------------------
  // Gemini hooks
  // -------------------------------------------------------------------------

  describe("setupGeminiHooks", () => {
    it("adds all 4 hooks to settings.json when none exists", async () => {
      await setupGeminiHooks();

      const settingsPath = join(tempHome, ".gemini", "settings.json");
      expect(existsSync(settingsPath)).toBe(true);

      const content = JSON.parse(await readFile(settingsPath, "utf-8"));
      expect(content.hooks.BeforeTool).toHaveLength(1);
      expect(content.hooks.BeforeTool[0].matcher).toBe("read_file");
      expect(content.hooks.AfterTool).toHaveLength(1);
      expect(content.hooks.AfterTool[0].matcher).toBe("write_file|replace");
      expect(content.hooks.PreCompress).toHaveLength(1);
      expect(content.hooks.SessionEnd).toBeUndefined();
    });

    it("is idempotent — no duplicates on second run", async () => {
      await setupGeminiHooks();
      await setupGeminiHooks();

      const settingsPath = join(tempHome, ".gemini", "settings.json");
      const content = JSON.parse(await readFile(settingsPath, "utf-8"));
      expect(content.hooks.BeforeTool).toHaveLength(1);
      expect(content.hooks.AfterTool).toHaveLength(1);
      expect(content.hooks.PreCompress).toHaveLength(1);
      expect(content.hooks.SessionEnd).toBeUndefined();
    });

    it("preserves existing mcpServers when adding hooks", async () => {
      const configDir = join(tempHome, ".gemini");
      await mkdir(configDir, { recursive: true });
      await writeFile(
        join(configDir, "settings.json"),
        JSON.stringify({ mcpServers: { codesift: { command: "npx" } } }),
        "utf-8",
      );

      await setupGeminiHooks();

      const content = JSON.parse(await readFile(join(configDir, "settings.json"), "utf-8"));
      expect(content.mcpServers.codesift.command).toMatch(/node$|npx$/);
      expect(content.hooks.BeforeTool).toHaveLength(1);
    });

    it("uses Gemini event names (BeforeTool not PreToolUse)", async () => {
      await setupGeminiHooks();

      const settingsPath = join(tempHome, ".gemini", "settings.json");
      const content = JSON.parse(await readFile(settingsPath, "utf-8"));
      expect(content.hooks.PreToolUse).toBeUndefined();
      expect(content.hooks.PostToolUse).toBeUndefined();
      expect(content.hooks.PreCompact).toBeUndefined();
      expect(content.hooks.Stop).toBeUndefined();
    });

    it("uses --stdin flag in commands for Gemini", async () => {
      await setupGeminiHooks();

      const settingsPath = join(tempHome, ".gemini", "settings.json");
      const content = JSON.parse(await readFile(settingsPath, "utf-8"));
      expect(content.hooks.BeforeTool[0].hooks[0].command).toContain("--stdin");
      expect(content.hooks.AfterTool[0].hooks[0].command).toContain("--stdin");
      expect(content.hooks.PreCompress[0].hooks[0].command).toContain("--stdin");
    });
  });

  // -------------------------------------------------------------------------
  // setupHooksForPlatform
  // -------------------------------------------------------------------------

  describe("setupHooksForPlatform", () => {
    it("installs Claude hooks for platform 'claude'", async () => {
      await setupHooksForPlatform("claude");
      const hooksPath = join(tempHome, ".claude", "settings.json");
      expect(existsSync(hooksPath)).toBe(true);
      const content = JSON.parse(await readFile(hooksPath, "utf-8"));
      expect(content.hooks.PreToolUse).toBeDefined();
    });

    it("installs Codex hooks for platform 'codex'", async () => {
      await setupHooksForPlatform("codex");
      const hooksPath = join(tempHome, ".codex", "hooks.json");
      expect(existsSync(hooksPath)).toBe(true);
    });

    it("installs Gemini hooks for platform 'gemini'", async () => {
      await setupHooksForPlatform("gemini");
      const settingsPath = join(tempHome, ".gemini", "settings.json");
      expect(existsSync(settingsPath)).toBe(true);
      const content = JSON.parse(await readFile(settingsPath, "utf-8"));
      expect(content.hooks.BeforeTool).toBeDefined();
    });

    it("does nothing for platform 'unknown'", async () => {
      await setupHooksForPlatform("unknown");
      // Should not throw, should not create any files
      expect(existsSync(join(tempHome, ".claude", "settings.json"))).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // CLI setup with --hooks for non-Claude platforms
  // -------------------------------------------------------------------------

  describe("setup --hooks for all platforms", () => {
    it("setup('codex', { hooks: true }) installs Codex hooks", async () => {
      const result = await setup("codex", { hooks: true });
      expect(result.platform).toBe("codex");

      const hooksPath = join(tempHome, ".codex", "hooks.json");
      expect(existsSync(hooksPath)).toBe(true);
    });

    it("setup('gemini', { hooks: true }) installs Gemini hooks", async () => {
      const result = await setup("gemini", { hooks: true });
      expect(result.platform).toBe("gemini");

      const settingsPath = join(tempHome, ".gemini", "settings.json");
      const content = JSON.parse(await readFile(settingsPath, "utf-8"));
      expect(content.hooks.BeforeTool).toBeDefined();
    });

    it("setup('all', { hooks: true }) via setupAll installs hooks for all supported platforms", async () => {
      await setupAll({ hooks: true });

      // Claude hooks
      const claudeSettings = JSON.parse(
        await readFile(join(tempHome, ".claude", "settings.json"), "utf-8"),
      );
      expect(claudeSettings.hooks.SessionStart).toBeDefined();
      // Codex hooks
      expect(existsSync(join(tempHome, ".codex", "hooks.json"))).toBe(true);
      // Gemini hooks
      const geminiSettings = JSON.parse(
        await readFile(join(tempHome, ".gemini", "settings.json"), "utf-8"),
      );
      expect(geminiSettings.hooks.BeforeTool).toBeDefined();
    });
  });
});
