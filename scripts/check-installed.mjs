import { strict as assert } from "node:assert";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Only the client runs from the checkout. The server must start even when
// npm omitted every optional binary, including the file watcher.
const entry = join(process.cwd(), "node_modules", "codesift-mcp", "dist", "server.js");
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
