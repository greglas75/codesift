import { describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Transport } from "@modelcontextprotocol/server";
import { envelopeClientName, observeInbound } from "../../src/server-helpers/stdio-envelope.js";

const envelope = (name: unknown) => ({
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name, version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
});

describe("envelopeClientName", () => {
  it("reads the client name from a 2026-07-28 request envelope", () => {
    const message = { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: envelope("codex-mcp-client") } };
    expect(envelopeClientName(message)).toBe("codex-mcp-client");
  });

  // A 2025-era initialize names the client in params.clientInfo — that path is served by
  // oninitialized, and must not be double-counted here.
  it("ignores a legacy initialize", () => {
    const message = { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "codex-mcp-client" } } };
    expect(envelopeClientName(message)).toBeUndefined();
  });

  // The protocol-version key IS the claim; clientInfo alone under _meta is not an envelope.
  it("requires the protocol-version claim", () => {
    const message = {
      jsonrpc: "2.0", id: 1, method: "tools/list",
      params: { _meta: { "io.modelcontextprotocol/clientInfo": { name: "codex-mcp-client" } } },
    };
    expect(envelopeClientName(message)).toBeUndefined();
  });

  it("returns undefined for malformed or absent identity", () => {
    for (const message of [
      null, "x", [], { params: null }, { params: { _meta: [] } },
      { params: { _meta: envelope("") } }, { params: { _meta: envelope(42) } },
      { params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } },
    ]) {
      expect(envelopeClientName(message)).toBeUndefined();
    }
  });
});

function fakeTransport() {
  const inner: Transport & { started: boolean } = {
    started: false,
    start: async () => { inner.started = true; },
    send: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  return inner;
}

describe("observeInbound", () => {
  it("shows each message to the observer before the owner", async () => {
    const inner = fakeTransport();
    const order: string[] = [];
    const outer = observeInbound(inner, () => order.push("observe"), () => {});
    outer.onmessage = () => order.push("owner");
    await outer.start();
    expect(inner.started).toBe(true);
    inner.onmessage?.({ jsonrpc: "2.0", method: "x" } as never);
    expect(order).toEqual(["observe", "owner"]);
  });

  // An observer bug must never cost the client its message.
  it("still delivers when the observer throws", async () => {
    const inner = fakeTransport();
    const delivered = vi.fn();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const outer = observeInbound(inner, () => { throw new Error("boom"); }, () => {});
    outer.onmessage = delivered;
    await outer.start();
    inner.onmessage?.({ jsonrpc: "2.0", method: "x" } as never);
    expect(delivered).toHaveBeenCalledOnce();
    spy.mockRestore();
  });

  it("propagates close to both the owner and onClosed, and forwards send/close", async () => {
    const inner = fakeTransport();
    const onClosed = vi.fn();
    const ownerClose = vi.fn();
    const outer = observeInbound(inner, () => {}, onClosed);
    outer.onclose = ownerClose;
    await outer.start();
    inner.onclose?.();
    expect(ownerClose).toHaveBeenCalledOnce();
    expect(onClosed).toHaveBeenCalledOnce();

    await outer.send({ jsonrpc: "2.0", id: 1, result: {} } as never);
    await outer.close();
    expect(inner.send).toHaveBeenCalledOnce();
    expect(inner.close).toHaveBeenCalledOnce();
  });

  // serveStdio swallows a rejected start; without this hook a dead transport looks "started".
  it("reports a failed start through onStartFailed and still rejects", async () => {
    const inner = fakeTransport();
    inner.start = async () => { throw new Error("stdin gone"); };
    const failed = vi.fn();
    const outer = observeInbound(inner, () => {}, () => {}, { onStartFailed: failed });
    await expect(outer.start()).rejects.toThrow("stdin gone");
    expect(failed).toHaveBeenCalledOnce();
  });

  it("runs onClosed even when the owner's close handler throws", async () => {
    const inner = fakeTransport();
    const onClosed = vi.fn();
    const outer = observeInbound(inner, () => {}, onClosed);
    outer.onclose = () => { throw new Error("owner broke"); };
    await outer.start();
    expect(() => inner.onclose?.()).toThrow("owner broke");
    expect(onClosed).toHaveBeenCalledOnce();
  });
});


it("retains timestamped transport failures after exit without exceeding the per-process log budget", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codesift-stdio-log-"));
  const logs = join(dir, "logs");
  const mib = 1024 * 1024;
  await mkdir(logs);
  const child = spawn(process.execPath, ["--import", resolve("node_modules/tsx/dist/loader.mjs"), resolve("src/server.ts")], {
    cwd: dir,
    env: { ...process.env, CODESIFT_DATA_DIR: dir, CODESIFT_TRANSPORT: "stdio" },
    stdio: ["pipe", "ignore", "pipe"],
  });
  const exited = once(child, "close");
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  try {
    await vi.waitFor(() => expect(stderr).toContain("CodeSift MCP server started"), { timeout: 15000 });
    const log = join(logs, `stdio-${child.pid}.log`);
    await writeFile(log, "x".repeat(mib));
    await writeFile(`${log}.1`, "previous one");
    await writeFile(`${log}.2`, "previous two");
    await writeFile(`${log}.3`, "expired");
    child.stdin.end();
    await exited;
    expect(stderr).toMatch(/parent gone|transport closed/);

    const message = await readFile(log, "utf8");
    expect(message).toMatch(/\d{4}-\d{2}-\d{2}T[^\s]+ .*(?:parent gone|transport closed)/);
    expect(await readFile(`${log}.3`, "utf8")).toBe("previous two");
    expect(await stat(`${log}.1`)).toMatchObject({ size: mib });
    expect((await stat(log)).size).toBeLessThanOrEqual(mib);
    expect((await readdir(logs)).filter((name) => name.startsWith(`stdio-${child.pid}.log`))).toHaveLength(4);
  } finally {
    child.kill("SIGKILL");
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
