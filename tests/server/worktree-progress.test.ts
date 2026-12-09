import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { startHttpServer, type HttpServerHandle } from "../../src/server.js";
import { enableOutOfProcessIndexing } from "../../src/tools/index-tools/out-of-process.js";

let scratch: string;
let worktree: string;
let server: HttpServerHandle;
let client: Client;
let undo: (() => void) | undefined;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "codesift-worktree-progress-"));
  worktree = join(scratch, "linked");
  const git = (...args: string[]) => execFileSync("git", ["-C", scratch, ...args], { stdio: "pipe" });
  git("init");
  await writeFile(join(scratch, "answer.ts"), "export function answer() { return 42; }\n");
  git("add", "answer.ts");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
  git("worktree", "add", "--detach", worktree);
  undo = enableOutOfProcessIndexing();
  server = await startHttpServer({ port: 0 });
  client = new Client({ name: "worktree-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
});

afterEach(async () => {
  try {
    await client?.close();
  } finally {
    try {
      await server?.close();
    } finally {
      undo?.();
      await rm(scratch, { recursive: true, force: true });
    }
  }
});

it("delivers live indexing and audit stages instead of silently waiting for the tool response", async () => {
  const indexStages: string[] = [];
  const indexed = await callIndex({ path: worktree, watch: false }, (message) => indexStages.push(message));
  const ready = await finishIndex(indexed);
  expect(ready.result ?? ready).toMatchObject({ file_count: 1, symbol_count: 1 });
  // The walk is reported by the worker, not by the daemon before launching the child.
  expect(indexStages).toEqual(expect.arrayContaining([
    "Starting index worker",
    "Walking source files",
  ]));

  const auditStages: string[] = [];
  const audited = await client.callTool({
    name: "audit_scan",
    arguments: { repo: worktree, checks: "CQ8,CQ11" },
  }, undefined, { onprogress: ({ message }) => auditStages.push(message ?? "") });
  expect(audited.isError).not.toBe(true);
  expect(auditStages).toEqual(expect.arrayContaining([
    "CQ8 finished",
    "CQ11 finished",
  ]));
}, 30_000);

it("returns one pollable handle for repeat requests before the daemon child finishes", async () => {
  const args = { path: worktree, watch: false, background: true };
  const [started, repeated] = await Promise.all([callIndex(args), callIndex(args)]);
  expect(started).toMatchObject({ status: "running", job_id: expect.any(String) });
  expect(repeated).toMatchObject({ job_id: started.job_id });
  await expect(finishIndex(started)).resolves.toMatchObject({
    status: "completed", result: { file_count: 1, symbol_count: 1 },
  });
}, 40_000);

async function finishIndex(started: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (started.status !== "running") return started;
  let latest = started;
  await expect.poll(async () => {
    latest = await callIndex({ job_id: started.job_id });
    return latest.status;
  }, { timeout: 30_000, interval: 100 }).not.toBe("running");
  return latest;
}

async function callIndex(
  args: Record<string, unknown>,
  progress?: (message: string) => void,
): Promise<Record<string, unknown>> {
  const response = await client.callTool({ name: "index_folder", arguments: args }, undefined,
    progress ? { onprogress: ({ message }) => progress(message ?? "") } : undefined);
  const content = response.content as Array<{ type: string; text?: string }>;
  expect(response.isError).not.toBe(true);
  return JSON.parse(content[0]?.text ?? "") as Record<string, unknown>;
}
