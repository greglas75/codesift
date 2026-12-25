import { afterEach, expect, it, vi } from "vitest";
import { parseFile } from "../../src/parser/parser-manager.js";

afterEach(() => vi.restoreAllMocks());

// Must stay alone in its file: only the first parses of a process start the WASM runtime, and vitest
// gives each file its own process. Files are parsed in parallel, so an unshared `Parser.init()` starts a
// runtime per file. A late one replaces the runtime a finished parser lives in, and until the grammar is
// loaded there too, that parser has nothing valid to parse with: the file ends up with no symbols.
it("keeps parsing when a second runtime start would finish late", async () => {
  const instantiate = WebAssembly.instantiate.bind(WebAssembly) as (...args: unknown[]) => Promise<unknown>;
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
  let runtimeSize: number | undefined;
  let runtimes = 0;
  let grammars = 0;
  vi.spyOn(WebAssembly, "instantiate").mockImplementation((async (...args: unknown[]) => {
    const size = (args[0] as Uint8Array | undefined)?.byteLength;
    runtimeSize ??= size;
    // The second runtime arrives after the first file is done, and its grammar later still.
    if (size === runtimeSize ? ++runtimes === 2 : ++grammars === 2) await pause(400);
    return instantiate(...args);
  }) as never);

  const slow = [parseFile("src/a.ts", "export const a = 1;\n"), parseFile("src/b.ts", "export const b = 2;\n")];
  const trees = [];
  for (let i = 0; i < 12; i++) {
    trees.push(await parseFile(`src/f${i}.ts`, `export const f${i} = 1;\n`));
    await pause(50);
  }
  trees.push(...await Promise.all(slow));

  expect(trees.map((tree) => tree?.rootNode.namedChildren.map((node) => node?.type)))
    .toEqual(trees.map(() => ["export_statement"]));
});
