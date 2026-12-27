import { once } from "node:events";
import { request } from "node:http";
import { describe, it, expect, afterEach, vi } from "vitest";
import { startHttpServer, type HttpServerHandle } from "../../src/server.js";

/** Read an MCP response that may be JSON or an SSE `data:` frame. */
async function readMcp(res: Response): Promise<{ result?: { [k: string]: unknown }; error?: unknown }> {
  const text = await res.text();
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  // SSE: take the last `data:` line
  const dataLine = trimmed.split("\n").reverse().find((l) => l.startsWith("data:"));
  return dataLine ? JSON.parse(dataLine.slice(5).trim()) : {};
}

function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });
}

describe("HTTP transport (Task 6 spike)", () => {
  let h: HttpServerHandle | null = null;
  afterEach(async () => {
    if (h) await h.close();
    h = null;
  });

  it("boots on loopback and serves initialize + tools/list over HTTP", async () => {
    h = await startHttpServer({ port: 0 });
    expect(h.url).toContain("127.0.0.1");

    const initRes = await post(h.url, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } },
    });
    expect(initRes.status).toBe(200);
    // Stateless serving (MCP 2026-07-28): there is no Mcp-Session-Id any more.
    // Requests carry everything they need, which is what lets a restarted — or a
    // second — server instance answer a client that never re-initialized.
    const sid = initRes.headers.get("mcp-session-id");
    expect(sid).toBeNull();
    const initJson = await readMcp(initRes);
    expect((initJson.result?.["serverInfo"] as { name?: string })?.name).toBe("codesift-mcp");

    // Complete the MCP handshake before issuing further requests.
    await post(h.url, { jsonrpc: "2.0", method: "notifications/initialized" }, {});

    const listRes = await post(h.url, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, {});
    const listJson = await readMcp(listRes);
    const tools = (listJson.result?.["tools"] as unknown[]) ?? [];
    expect(tools.length).toBeGreaterThanOrEqual(50);
  });

  // Bug caught: close() waited forever for a client that stopped sending in the middle of a request.
  it("closes although a client stalled mid-request", async () => {
    h = await startHttpServer({ port: 0 });
    const stalled = request(h.url, { method: "POST", headers: { "content-type": "application/json", "content-length": 100 } });
    const cut = once(stalled, "error");
    stalled.write("{");
    await vi.waitFor(() => expect(h!.sessionCount()).toBe(1));
    await h.close({ drainMs: 50 });
    h = null;
    expect((await cut)[0]).toMatchObject({ code: "ECONNRESET" });
  }, 10_000);

  it("answers GET /health with ok", async () => {
    h = await startHttpServer({ port: 0 });
    const res = await fetch(h.url.replace("/mcp", "/health"));
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("ok");
  });
});
