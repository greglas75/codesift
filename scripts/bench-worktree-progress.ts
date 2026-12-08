/**
 * Generated cold linked-worktree fixture (no seed donor) and real MCP client.
 * Run with: rt --light npx tsx scripts/bench-worktree-progress.ts
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

async function generateWorktree(base: string, files: number): Promise<string> {
  const repo = join(base, "repo");
  const tree = join(base, "linked");
  await mkdir(repo);
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init");
  for (let offset = 0; offset < files; offset += 100) {
    await Promise.all(Array.from({ length: Math.min(100, files - offset) }, (_, i) => {
      const file = offset + i;
      const source = Array.from({ length: 64 }, (_, j) =>
        `export function transform_${file}_${j}(input: number) { return input * ${j + 2} + ${file}; }`
      ).join("\n");
      return writeFile(join(repo, `part-${file.toString().padStart(5, "0")}.ts`), source);
    }));
  }
  git("add", "--", "*.ts");
  git("-c", "user.name=Benchmark", "-c", "user.email=bench@example.invalid", "commit", "-m", "fixture");
  git("worktree", "add", "--detach", tree);
  return tree;
}

async function measure(client: Client, tree: string) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const indexNotifications: Array<{ ms: number; stage: string }> = [];
  const auditNotifications: typeof indexNotifications = [];
  const polledStages = new Set<string>();
  const indexCall = async (args: Record<string, unknown>, watchProgress = false) => {
    const reply = await client.callTool({ name: "index_folder", arguments: args }, undefined, watchProgress
      ? { onprogress: ({ message }) => indexNotifications.push({ ms: elapsed(), stage: message ?? "" }) }
      : undefined);
    if (reply.isError) throw new Error("index tool returned an error");
    const content = reply.content as Array<{ text: string }>;
    return JSON.parse(content[0]?.text ?? "") as {
      status?: string; job_id?: string; stage?: string;
      file_count?: number; symbol_count?: number;
      result?: { file_count: number; symbol_count: number };
    };
  };

  let state = await indexCall({ path: tree, include_paths: ["*.ts"], watch: false }, true);
  const returned = elapsed();
  const firstStatus = state.status ?? "inline";
  const jobId = state.job_id;
  if (jobId) {
    while (state.status === "running" && elapsed() < 180_000) {
      if (state.stage) polledStages.add(state.stage);
      await delay(250);
      state = await indexCall({ job_id: jobId });
    }
    if (state.status !== "completed") throw new Error("index job did not complete");
  }
  const finished = elapsed();
  const result = state.result ?? state;
  const audit = await client.callTool({
    name: "audit_scan",
    arguments: { repo: tree, file_pattern: "part-00000.ts", checks: "CQ8,CQ11" },
  }, undefined, {
    onprogress: ({ message }) => auditNotifications.push({ ms: elapsed() - finished, stage: message ?? "" }),
  });
  if (audit.isError) throw new Error("audit tool returned an error");
  console.log(JSON.stringify({
    files: result.file_count, symbols: result.symbol_count,
    first_status: firstStatus, first_response_ms: returned, index_complete_ms: finished,
    index_notifications: indexNotifications, polled_stages: [...polledStages],
    audit_ms: elapsed() - finished, audit_notifications: auditNotifications,
  }, null, 2));
}

async function main() {
  const fixture = await mkdtemp(join(tmpdir(), "codesift-bench-worktree-"));
  try {
    process.env["CODESIFT_DATA_DIR"] = join(fixture, "data");
    process.env["CODESIFT_INDEX_EMBEDDINGS"] = "0";
    const tree = await generateWorktree(fixture, 4_000);
    const { startHttpServer } = await import("../src/server.js");
    const { enableOutOfProcessIndexing } = await import("../src/tools/index-tools/out-of-process.js");
    const undo = enableOutOfProcessIndexing();
    const server = await startHttpServer({ port: 0 });
    const client = new Client({ name: "bench-worktree-progress", version: "1" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(server.url)));
      await measure(client, tree);
    } finally {
      await client.close();
      await server.close();
      undo();
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

void main();
