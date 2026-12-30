import { strict as assert } from "node:assert";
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
  const { indexFolder } = await import(pathToFileURL(join(dist, "tools/index-tools.js")));
  const { astQuery } = await import(pathToFileURL(join(dist, "tools/ast-query-tools.js")));
  const { analyzePrismaSchema } = await import(pathToFileURL(join(dist, "tools/prisma-schema-tools.js")));
  const { shutdownPool } = await import(pathToFileURL(join(dist, "parser/parser-pool.js")));
  const { closeAllIndexDbs } = await import(pathToFileURL(join(dist, "storage/sqlite-index-store.js")));
  try {
    const { repo } = await indexFolder(project, { watch: false });
    const result = await astQuery(repo, "(function_declaration name: (identifier) @name)", { language: "typescript" });
    assert.ok(result.matches.some(({ captures }) => captures.name === "packedNeedle"));
    const schema = await analyzePrismaSchema(repo);
    assert.equal(schema.model_count, 2);
    assert.equal(schema.totals.fk_columns, 1);
    assert.equal(schema.totals.fk_with_index, 1);
    console.log("Packed Prisma parser found the indexed relation");
  } finally {
    await shutdownPool();
    closeAllIndexDbs();
  }
}

if (mode !== "cpu") {
  await checkStdio();
  await checkIndex();
}
await checkLocalModel(dist, mode);
