import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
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

/**
 * Bug caught: importing server.ts installed a signal handler that exited at once, ahead of the
 * daemon's own. Every restart reset the calls in flight, and left daemon.pid behind.
 */
it("finishes a call that is already running when it is told to stop", async () => {
  daemon = spawn(
    process.execPath,
    ["--import", resolve("node_modules/tsx/dist/loader.mjs"), resolve("src/cli.ts"), "serve", "--port", "0"],
    { cwd: dir, env: { ...process.env, CODESIFT_DATA_DIR: dir, CODESIFT_AUTO_PRUNE: "0" }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  daemon.stdout!.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
  daemon.stderr!.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  await vi.waitFor(() => expect(stdout).toContain('"serving"'), { timeout: 40_000, interval: 50 });
  const { port } = JSON.parse(stdout) as { port: number };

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
