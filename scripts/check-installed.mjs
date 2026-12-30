import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { checkGrammars } from "./check-grammars.mjs";
import { checkLocalModel } from "./check-local-model.mjs";

// Only the client runs from the checkout. The server must start even when
// npm omitted every optional binary, including the file watcher.
const dist = join(process.cwd(), "node_modules", "codesift-mcp", "dist");
const mode = process.argv[2];

async function checkStdio() {
  const entry = join(dist, "server.js");
  const client = new Client({ name: "package-check", version: "1" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      env: process.env,
      stderr: "ignore",
    }));
    const { tools } = await client.listTools();
    assert.ok(tools.some(({ name }) => name === "index_folder"));
    assert.ok(tools.some(({ name }) => name === "search_text"));
    if (mode === "minimal") {
      const path = mkdtempSync(join(process.cwd(), "watchless-"));
      writeFileSync(join(path, "item.ts"), "export const value = 1;\n");
      const indexed = await client.callTool({ name: "index_folder", arguments: { path } });
      assert.ok(!indexed.isError);
      assert.match(JSON.stringify(indexed.content), /Indexed without live updates/);
    }
  } finally {
    await client.close();
  }
}

async function checkIndex() {
  const project = mkdtempSync(join(process.cwd(), "sample-"));
  await checkGrammars(dist);
  writeFileSync(join(project, "sample.ts"), "export function packedNeedle() { return 42; }\n");
  writeFileSync(join(project, "schema.prisma"), `
model User {
  id Int @id
  posts Post[]
}
model Post {
  id Int @id
  authorId Int
  author User @relation(fields: [authorId], references: [id])
  @@index([authorId])
}
`);
  const { indexFolder, stopAllWatchersForTesting } = await import(pathToFileURL(join(dist, "tools/index-tools.js")));
  const { activeWatchers } = await import(pathToFileURL(join(dist, "tools/index-tools/state.js")));
  const { astQuery } = await import(pathToFileURL(join(dist, "tools/ast-query-tools.js")));
  const { analyzePrismaSchema } = await import(pathToFileURL(join(dist, "tools/prisma-schema-tools.js")));
  const { shutdownPool } = await import(pathToFileURL(join(dist, "parser/parser-pool.js")));
  const { closeAllIndexDbs } = await import(pathToFileURL(join(dist, "storage/sqlite-index-store.js")));
  try {
    // The default call must return a usable index even when npm omitted the
    // native watcher. A full install must still subscribe to changes.
    // Stdio exercised in-process indexing above. Also verify the daemon's
    // adoption of an index produced by a child without the watcher binary.
    if (mode === "minimal") process.env.CODESIFT_INDEX_OUT_OF_PROCESS = "1";
    const { repo, hint } = await indexFolder(project);
    assert.equal(activeWatchers.has(repo), mode === "full");
    if (mode === "minimal") assert.match(hint, /Indexed without live updates/);
    const result = await astQuery(repo, "(function_declaration name: (identifier) @name)", { language: "typescript" });
    assert.ok(result.matches.some(({ captures }) => captures.name === "packedNeedle"));
    const schema = await analyzePrismaSchema(repo);
    assert.equal(schema.model_count, 2);
    assert.equal(schema.totals.fk_columns, 1);
    assert.equal(schema.totals.fk_with_index, 1);
    console.log("Packed Prisma parser found the indexed relation");
  } finally {
    await stopAllWatchersForTesting();
    await shutdownPool();
    closeAllIndexDbs();
  }
  if (mode === "minimal") {
    const explicit = spawnSync(process.execPath, [join(dist, "cli.js"), "index", project, "--watch"], {
      env: { ...process.env, CODESIFT_INDEX_OUT_OF_PROCESS: "0" }, encoding: "utf8", timeout: 30_000,
    });
    assert.equal(explicit.status, 1);
    assert.match(explicit.stderr, /Cannot run --watch without an active file watcher/);
  }
}

function checkFailedRepair() {
  // With npm absent, a failed optional repair must leave the CLI installed
  // and tell the user how to recover.
  const result = spawnSync(process.execPath, [join(dist, "install-check.js")], {
    cwd: dist, encoding: "utf8", timeout: 15_000,
    env: { ...process.env, PATH: join(dist, "no-executables") },
  });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /local embeddings are unavailable/);
  assert.match(result.stderr, /ONNXRUNTIME_NODE_INSTALL_CUDA=skip|install-check\.js/);
  assert.doesNotMatch(result.stderr, /embeddings restored/);
}

if (mode !== "cpu") {
  await checkStdio();
  await checkIndex();
}
await checkLocalModel(dist, mode);
if (mode === "minimal" && process.arch === "x64" && ["linux", "darwin"].includes(process.platform)) {
  checkFailedRepair();
}
