/**
 * Every LSP-backed tool resolves a symbol name to a position first, and a server answers only when that
 * position is ON the identifier. At column 0 of `export function foo()` it lands on `export`, and hover,
 * definition and call hierarchy all come back empty.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resetConfigCache } from "../../src/config.js";
import { getLspManager } from "../../src/lsp/lsp-manager.js";
import { getTypeInfo, goToDefinition } from "../../src/lsp/lsp-tools.js";
import { indexFolder } from "../../src/tools/index-tools.js";

const EXPORTED = "export function myFunc(a: number) {\n  return a;\n}\n";
const SUBSTRING = "\nexport async function sync() {\n  return 1;\n}\n";

let tmpDir = "";
let project = "";
let repo = "";

beforeAll(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), "codesift-lsp-pos-"));
  project = join(tmpDir, "lsp-pos-project");
  process.env["CODESIFT_DATA_DIR"] = join(tmpDir, ".codesift");
  resetConfigCache();
  await mkdir(join(project, "src"), { recursive: true });
  await writeFile(join(project, "src/a.ts"), EXPORTED);
  await writeFile(join(project, "src/b.ts"), SUBSTRING);
  await writeFile(join(project, "src/gone.ts"), "export function ghost() {\n  return 1;\n}\n");
  repo = (await indexFolder(project, { watch: false })).repo;
  await rm(join(project, "src/gone.ts"));
}, 60_000);

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  delete process.env["CODESIFT_DATA_DIR"];
  resetConfigCache();
  await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A language server that records the position it was asked about. */
function recordingServer(): Array<{ line: number; character: number }> {
  const asked: Array<{ line: number; character: number }> = [];
  const client = {
    openFile: async () => undefined,
    request: async (_method: string, params: { position: { line: number; character: number } }) => {
      asked.push(params.position);
      return { contents: "type" };
    },
  };
  vi.spyOn(getLspManager(), "getClient").mockResolvedValue(client as never);
  return asked;
}

describe("the position an LSP tool asks about", () => {
  it.each([
    ["the identifier, not the `export` keyword", "myFunc", { line: 0, character: "export function ".length }],
    ["the whole word, not `sync` inside `async`", "sync", { line: 1, character: "export async function ".length }],
  ])("is %s", async (_case, symbol, expected) => {
    const asked = recordingServer();
    await getTypeInfo(repo, symbol);
    expect(asked).toEqual([expected]);
  });

  it("is the caller's explicit position when one is given", async () => {
    const asked = recordingServer();
    await getTypeInfo(repo, "not-indexed", "src/a.ts", 1, 9);
    expect(asked).toEqual([{ line: 1, character: 9 }]);
  });

  it("does not make go-to-definition throw when the symbol's file is gone", async () => {
    recordingServer();
    const found = await goToDefinition(repo, "ghost");
    expect(found).toMatchObject({ file: "src/gone.ts", line: 1, via: "index" });
  });
});
