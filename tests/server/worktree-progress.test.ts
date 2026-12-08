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

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "codesift-worktree-progress-"));
  worktree = join(scratch, "linked");
  const git = (...args: string[]) => execFileSync("git", ["-C", scratch, ...args], { stdio: "pipe" });
  git("init");
  await writeFile(join(scratch, "answer.ts"), "export function answer() { return 42; }\n");
  git("add", "answer.ts");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture");
  git("worktree", "add", "--detach", worktree);
  server = await startHttpServer({ port: 0 });
  client = new Client({ name: "worktree-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
});

afterEach(async () => {
  await client?.close();
  await server?.close();
  await rm(scratch, { recursive: true, force: true });
});

it("delivers live indexing and audit stages instead of silently waiting for the tool response", async () => {
  const indexStages: string[] = [];
  const indexed = await client.callTool({
    name: "index_folder",
    arguments: { path: worktree, watch: false },
  }, undefined, { onprogress: ({ message }) => indexStages.push(message ?? "") });
  expect(indexed.isError).not.toBe(true);
  expect(indexStages).toEqual(expect.arrayContaining([
    expect.stringMatching(/walk/i),
    expect.stringMatching(/pars/i),
    expect.stringMatching(/sav/i),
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

it("returns a handle before the daemon child finishes and allows polling to its real result", async () => {
  const undo = enableOutOfProcessIndexing();
  try {
    const started = await callIndex({ path: worktree, watch: false, background: true });
    expect(started).toMatchObject({ status: "running", job_id: expect.any(String) });
    await expect.poll(() => callIndex({ job_id: started.job_id }), {
      timeout: 30_000,
      interval: 100,
    }).toMatchObject({ status: "completed", result: { file_count: 1, symbol_count: 1 } });
  } finally {
    undo();
  }
}, 40_000);

async function callIndex(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await client.callTool({ name: "index_folder", arguments: args });
  const content = response.content as Array<{ type: string; text?: string }>;
  expect(response.isError).not.toBe(true);
  return JSON.parse(content[0]?.text ?? "") as Record<string, unknown>;
}
