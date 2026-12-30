import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { checkLocalModel } from "./check-local-model.mjs";

// Only the client runs from the checkout. The server must start even when
// npm omitted every optional binary, including the file watcher.
const dist = join(process.cwd(), "node_modules", "codesift-mcp", "dist");
const mode = process.argv[2];
if (mode === "cpu") {
  await checkLocalModel(dist, mode);
  process.exit(0);
}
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

const project = join(process.cwd(), "sample");
mkdirSync(project, { recursive: true });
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
const { analyzePrismaSchema } = await import(pathToFileURL(join(dist, "tools/prisma-schema-tools.js")));
const { repo } = await indexFolder(project, { watch: false });
const schema = await analyzePrismaSchema(repo);
assert.equal(schema.model_count, 2);
assert.equal(schema.totals.fk_columns, 1);
assert.equal(schema.totals.fk_with_index, 1);
console.log("Packed Prisma parser found the indexed relation");
// On Intel macOS the regular package has no native ONNX binary. The CPU
// step checks the same installation after applying its compatibility lock.
if (mode === "minimal" || process.platform !== "darwin" || process.arch !== "x64") {
  await checkLocalModel(dist, mode);
}
