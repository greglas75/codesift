import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { startHttpServer, type HttpServerHandle } from "../../src/server.js";
import { directoryFromRoots, serveWithUnusableCwd } from "../../src/server-helpers/client-directory.js";
import { indexFolder } from "../../src/tools/index-tools.js";

/**
 * `setup --http` inside a git worktree pinned that worktree, and the entry outlived it. The daemon
 * then resolved the repository from its OWN directory, or from a parent of the dead path: another
 * repository, with no word about it.
 */
let base: string;
let alpha: string;
let beta: string;
let deadCwd: string;
let handle: HttpServerHandle;
const clients: Client[] = [];

beforeAll(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "codesift-dead-cwd-")));
  alpha = join(base, "alpha");
  beta = join(base, "beta");
  for (const [dir, name] of [[alpha, "alphaOnly"], [beta, "betaOnly"]] as const) {
    mkdirSync(dir);
    writeFileSync(join(dir, `${name}.ts`), `export function ${name}() { return 1; }\n`);
    await indexFolder(dir, { watch: false });
  }
  // Under alpha on purpose: walking up from the dead path finds alpha, which nobody asked about.
  deadCwd = join(alpha, ".worktrees", "removed");
}, 120_000);

afterAll(() => rmSync(base, { recursive: true, force: true }));

beforeEach(async () => { handle = await startHttpServer({ port: 0 }); });

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await handle.close();
});

/** A 2025-era client at the dead URL. `roots: null` = a client without the roots capability. */
async function connect(roots: string[] | null, query = ""): Promise<{ client: Client; asked: () => number }> {
  let asked = 0;
  const client = new Client({ name: "probe", version: "1" }, { capabilities: roots ? { roots: {} } : {} });
  if (roots) {
    client.setRequestHandler(ListRootsRequestSchema, () => {
      asked++;
      return { roots: roots.map((dir) => ({ uri: pathToFileURL(dir).href })) };
    });
  }
  await client.connect(new StreamableHTTPClientTransport(new URL(deadUrl() + query)));
  clients.push(client);
  return { client, asked: () => asked };
}

const deadUrl = (): string => `${handle.url}?cwd=${encodeURIComponent(deadCwd)}`;
const textOf = (result: unknown): string =>
  (result as { content: Array<{ text: string }> }).content.map((c) => c.text).join("\n");

describe("a ?cwd= that no longer exists — 2025-era client", () => {
  it("answers from the one root the client reports, and says so every time", async () => {
    const { client, asked } = await connect([beta]);
    const first = await client.callTool({ name: "get_file_tree", arguments: {} });
    expect(textOf(first)).toContain("betaOnly.ts");
    expect(textOf(first)).not.toContain("alphaOnly.ts");
    expect(textOf(first)).toContain(`used your client's workspace root ${beta}`);
    const second = await client.callTool({ name: "get_file_tree", arguments: {} });
    expect(textOf(second)).toContain("betaOnly.ts");
    expect(textOf(second)).toContain("workspace root"); // another session may be asking
    expect(asked()).toBe(2); // never remembered: the next caller at this URL may work elsewhere
  }, 60_000);

  it.each([
    ["has no roots", null, /did not report its workspace roots/],
    ["reports none", [], /reported 0 workspace roots/],
    ["reports two", ["alpha", "beta"], /reported 2 workspace roots/],
    ["reports a missing directory", ["gone"], /not an existing directory/],
  ] as const)("refuses to guess when the client %s", async (_name, roots, reason) => {
    const { client } = await connect(roots && roots.map((dir) => join(base, dir)));
    const result = await client.callTool({ name: "get_file_tree", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(deadCwd);
    expect(textOf(result)).toMatch(reason);
    expect(textOf(result)).not.toContain("alphaOnly.ts");
  }, 60_000);

  // The cached path resolves its key before the handler runs, so it needs the directory first.
  it("refuses a cacheable tool too", async () => {
    const { client } = await connect(null);
    const result = await client.callTool({ name: "get_repo_outline", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(deadCwd);
  }, 60_000);

  it("does not ask when the call names its repository", async () => {
    const { client, asked } = await connect([beta]);
    const result = await client.callTool({ name: "get_file_tree", arguments: { repo: "local/alpha" } });
    expect(textOf(result)).toContain("alphaOnly.ts");
    expect(asked()).toBe(0);
  }, 60_000);

  // Bug caught: a missing directory scanned as "no languages", which disabled these tools for every repo=.
  it("still offers the tools of a language it cannot rule out", async () => {
    const { client } = await connect(null, "&client=codex"); // Codex is offered every tool up front
    expect((await client.listTools()).tools.map((tool) => tool.name)).toContain("python_audit");
  }, 60_000);

  it("reports an unindexed root instead of answering from its namesake", async () => {
    const namesake = join(base, "elsewhere", "alpha");
    mkdirSync(namesake, { recursive: true });
    const { client } = await connect([namesake]);
    const result = await client.callTool({ name: "get_file_tree", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(`index_folder(path="${namesake}")`);
  }, 60_000);

  it("gives up on a client that never answers", async () => {
    const res = await fetch(deadUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "get_file_tree", arguments: {} } }),
    });
    const messages = (await res.text()).split("\n").filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)) as { id: unknown; method?: string; result?: { isError?: boolean } });
    expect(messages[0]).toMatchObject({ method: "roots/list" });
    expect(messages.at(-1)).toMatchObject({ id: 7, result: { isError: true } });
  }, 30_000);
});

describe("a ?cwd= that no longer exists — 2026-07-28 client", () => {
  async function call(extra: Record<string, unknown>, capabilities: Record<string, unknown> = { roots: {} }) {
    const res = await fetch(deadUrl(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "get_file_tree",
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: {
          name: "get_file_tree", arguments: {}, ...extra,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "probe", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": capabilities,
          },
        },
      }),
    });
    const text = await res.text();
    const data = text.startsWith("{") ? text : text.split("\n").filter((l) => l.startsWith("data: ")).at(-1)!.slice(6);
    return (JSON.parse(data) as { result: Record<string, unknown> }).result;
  }

  it("asks through input_required and answers from the root on the retry", async () => {
    expect(await call({})).toMatchObject({
      resultType: "input_required",
      inputRequests: { codesift_roots: { method: "roots/list" } },
    });
    const done = await call({ inputResponses: { codesift_roots: { roots: [{ uri: pathToFileURL(beta).href }] } } });
    expect(textOf(done)).toContain("betaOnly.ts");
    expect(textOf(done)).not.toContain("alphaOnly.ts");
  }, 60_000);

  it("does not ask a client that declared no roots, and refuses", async () => {
    const result = await call({}, {});
    expect(result["isError"]).toBe(true);
    expect(textOf(result)).toContain(deadCwd);
  }, 60_000);
});

it("reports a reply that fails half-way instead of cutting the stream", async () => {
  const failing = () => new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(": first\n\n"));
      setTimeout(() => controller.error(new Error("tool stream broke")), 20);
    },
  });
  const server = createServer((req, res) => {
    void serveWithUnusableCwd(req, res, { cwd: deadCwd, problem: "no such directory" }, {
      node: () => Promise.reject(new Error("not expected")),
      fetch: async () => new Response(failing(), { headers: { "content-type": "text/event-stream" } }),
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, {
      method: "POST",
      headers: { accept: "text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "get_file_tree", arguments: {} } }),
    });
    const text = await res.text();
    expect(text).toContain(": first");
    expect(text).toContain('"message":"Internal error: tool stream broke"');
  } finally {
    server.close();
  }
}, 20_000);

describe("directoryFromRoots", () => {
  it.each([
    ["an http root", { roots: [{ uri: "http://example.test/x" }] }],
    ["a malformed answer", { roots: "x" }],
    ["no answer", undefined],
  ])("rejects %s", (_name, answer) => {
    expect(directoryFromRoots(answer)).toHaveProperty("problem");
  });
});
