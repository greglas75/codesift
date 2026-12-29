import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let dir: string;
let daemon: ChildProcess;
let stderr: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codesift-shutdown-"));
  stderr = "";
});

afterEach(async () => {
  if (daemon.exitCode === null && daemon.signalCode === null) {
    daemon.kill("SIGKILL");
    await once(daemon, "exit");
  }
  rmSync(dir, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  return port;
}

it("reports a stalled drain once and exits with failure when the watchdog fires", async () => {
  // Keep the child alive with a close that never resolves, without signalling the test runner.
  const script = `
    import { stopGracefullyOnSignals } from "./src/server-helpers/graceful-stop.ts";
    stopGracefullyOnSignals({
      sessionCount: () => 2,
      close: () => new Promise(() => {}),
    });
    setInterval(() => {}, 1000);
    process.emit("SIGTERM", "SIGTERM");
  `;
  daemon = spawn(process.execPath, [
    "--import", resolve("node_modules/tsx/dist/loader.mjs"), "--input-type=module", "--eval", script,
  ], { stdio: ["ignore", "ignore", "pipe"], timeout: 15_000 });
  daemon.stderr!.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  expect(await once(daemon, "close")).toEqual([1, null]);
  expect(stderr.split("\n").filter((line) => line.includes("shutdown timed out"))).toEqual([
    expect.stringContaining("shutdown timed out after 7000 ms, 2 call(s) running"),
  ]);
}, 20_000);

/**
 * Bug caught: importing server.ts installed a signal handler that exited at once, ahead of the
 * daemon's own. Every restart reset the calls in flight, and left daemon.pid behind.
 */
it.each([
  ["codesift serve", (port: number) => [resolve("src/cli.ts"), "serve", "--port", String(port)], {}],
  ["server.ts with CODESIFT_TRANSPORT=http", () => [resolve("src/server.ts")], { CODESIFT_TRANSPORT: "http" }],
] as const)("%s finishes a call that is already running when it is told to stop", async (_name, args, extraEnv) => {
  const port = await freePort();
  daemon = spawn(process.execPath, ["--import", resolve("node_modules/tsx/dist/loader.mjs"), ...args(port)], {
    cwd: dir,
    env: {
      ...process.env, HOME: dir, CODESIFT_DATA_DIR: dir, CODESIFT_AUTO_PRUNE: "0",
      CODESIFT_HTTP_PORT: String(port), ...extraEnv,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  daemon.stderr!.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  await vi.waitFor(() => fetch(`http://127.0.0.1:${port}/health?caches=0`), { timeout: 40_000, interval: 50 });

  // A request whose body is still arriving is a running call for as long as the test needs one.
  const body = JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "probe", version: "1" } },
  });
  const call = request({
    host: "127.0.0.1", port, path: "/mcp", method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "content-length": Buffer.byteLength(body),
    },
  });
  const answered = new Promise<string>((done, fail) => {
    call.on("error", fail);
    call.on("response", (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk: string) => { text += chunk; }).on("end", () => done(text)).on("error", fail);
    });
  });
  answered.catch(() => {});
  call.write(body.slice(0, 10));
  await vi.waitFor(async () => {
    const health = await (await fetch(`http://127.0.0.1:${port}/health?caches=0`)).json() as { sessions: number };
    expect(health.sessions).toBe(1);
  }, { timeout: 10_000 });

  const exited = once(daemon, "exit");
  daemon.kill("SIGTERM");
  await vi.waitFor(() => expect(stderr).toContain("SIGTERM"), { timeout: 5_000 });
  call.end(body.slice(10));

  expect(await answered).toContain('"serverInfo"');
  expect(await exited).toEqual([0, null]);
  expect(stderr).toMatch(/\d{4}-\d{2}-\d{2}T\S+ \[codesift\] SIGTERM: stopping, 1 call\(s\) running/);
}, 60_000);
