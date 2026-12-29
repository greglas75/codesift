import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";

/**
 * The stdio startup path of the BUILT server, spoken to at the wire in both protocol eras.
 *
 * Bugs this catches, none visible to a unit test of the parts: a 2026-07-28 opening answered
 * `Method not found`; a client identified only by `initialized`, which a modern client never sends,
 * so Codex froze a list without the hidden tools; and front-loading that lands after the first
 * `tools/list` was answered.
 */
interface Reply {
  result?: { tools?: { name: string }[]; serverInfo?: { name: string }; supportedVersions?: string[] };
  error?: { code: number; message: string };
}

/** Run `use` against a fresh server; its HOME is empty, so hook auto-install touches nothing real. */
async function withServer<T>(use: (peer: Peer) => Promise<T>): Promise<T> {
  const home = mkdtempSync(join(tmpdir(), "codesift-eras-"));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, CODESIFT_DATA_DIR: join(home, "data") };
  // Set by an agent that runs this suite, and they would decide the platform instead of the client.
  for (const name of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_THREAD_ID", "CODESIFT_TRANSPORT", "CODESIFT_VISIBLE_TOOLS", "CODESIFT_TOOL_SURFACE"]) {
    delete env[name];
  }
  const child = spawn(process.execPath, [join(process.cwd(), "dist", "server.js")], { cwd: home, env });
  const exited = once(child, "exit");
  try {
    return await use(new Peer(child));
  } finally {
    child.kill("SIGKILL");
    await exited;
    rmSync(home, { recursive: true, force: true });
  }
}

class Peer {
  private nextId = 1;
  private readonly waiting = new Map<number, { done: (reply: Reply) => void; fail: (error: Error) => void }>();

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    let stderr = "";
    const failAll = (why: string): void => {
      for (const { fail } of this.waiting.values()) fail(new Error(`${why}: ${stderr.slice(-2000)}`));
    };
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: Reply & { id?: number };
      try {
        message = JSON.parse(line) as typeof message;
      } catch {
        return failAll(`not JSON on stdout: ${line.slice(0, 200)}`);
      }
      if (message.id !== undefined) this.waiting.get(message.id)?.done(message);
    });
    child.on("exit", (code) => failAll(`server exited (${code})`));
    child.stdin.on("error", (error) => failAll(`stdin: ${error.message}`));
    // Below the test's own timeout, which would skip `withServer`'s cleanup.
    setTimeout(() => failAll("no answer within 50 s"), 50_000).unref();
  }

  notify(method: string): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  }

  request(method: string, params: object): Promise<Reply> {
    const id = this.nextId++;
    const reply = new Promise<Reply>((done, fail) => this.waiting.set(id, { done, fail }));
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return reply;
  }
}

const envelope = (clientName: string) => ({
  _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: clientName, version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  },
});

const toolNames = (reply: Reply) => {
  expect(reply.error).toBeUndefined();
  return (reply.result?.tools ?? []).map((tool) => tool.name);
};

async function legacyTools(clientName: string): Promise<string[]> {
  return withServer(async (peer) => {
    const opened = await peer.request("initialize", {
      protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: clientName, version: "1.0.0" },
    });
    expect(opened.result?.serverInfo?.name).toBe("codesift-mcp");
    peer.notify("notifications/initialized");
    return toolNames(await peer.request("tools/list", {}));
  });
}

/** Opens with tools/list itself: no earlier message could have named the client. */
const modernTools = (clientName: string) =>
  withServer(async (peer) => toolNames(await peer.request("tools/list", envelope(clientName))));

describe("stdio startup in both protocol eras", () => {
  it("answers server/discover, then serves tools on the same connection", async () => {
    await withServer(async (peer) => {
      const discovered = await peer.request("server/discover", envelope("claude-code"));
      expect(discovered.error).toBeUndefined();
      expect(discovered.result?.supportedVersions).toContain("2026-07-28");
      expect(toolNames(await peer.request("tools/list", envelope("claude-code")))).toContain("search_text");
    });
  }, 60_000);

  it.each([["2025-11-25", legacyTools], ["2026-07-28", modernTools]] as const)(
    "%s: gives Codex the hidden tools in its first list, and Claude Code only the short one",
    async (_era, list) => {
      const [codex, claude] = await Promise.all([list("codex-mcp-client"), list("claude-code")]);
      expect(claude).toContain("search_text");
      expect(claude).not.toContain("find_dead_code");
      expect(codex).toEqual(expect.arrayContaining([...claude, "find_dead_code"]));
    },
    60_000,
  );
});
