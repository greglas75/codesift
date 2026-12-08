import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CodeIndex, CodeSymbol, FileEntry } from "../../src/types.js";
import { findEndpointConsumers } from "../../src/tools/cross-repo-contract-tools.js";
import { registerGroup } from "../../src/storage/group-registry.js";

const { getCodeIndexMock } = vi.hoisted(() => ({
  getCodeIndexMock: vi.fn(),
}));

vi.mock("../../src/tools/index-tools.js", async () => {
  const { withDerivedIndexAccessors } = await import("../helpers/index-accessors-from-fixture.js");
  return withDerivedIndexAccessors({ getCodeIndex: getCodeIndexMock });
});

vi.mock(import("node:fs/promises"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

import { defaultRepoResolver } from "../../src/tools/cross-repo-contract-resolver.js";

function makeIndex(root: string, paths: string[], symbols: CodeSymbol[] = []): CodeIndex {
  const files: FileEntry[] = paths.map((path) => ({
    path,
    language: path.endsWith(".ts") ? "typescript" : "text",
    symbol_count: 0,
    last_modified: 0,
  }));
  return {
    repo: "sample",
    root,
    symbols,
    files,
    created_at: 0,
    updated_at: 0,
    symbol_count: symbols.length,
    file_count: files.length,
  };
}

function makeSymbol(file: string, start_line: number, source: string): CodeSymbol {
  return { id: `sample:${file}:entry:${start_line}`, repo: "sample", file, name: "entry", kind: "variable", start_line, end_line: start_line, source };
}

describe("defaultRepoResolver", () => {
  let fixtureRoot: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    fixtureRoot = await mkdtemp(join(tmpdir(), "cross-repo-resolver-"));
  });

  afterEach(async () => {
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  it("marks a repo without an index as unindexed", async () => {
    getCodeIndexMock.mockResolvedValue(undefined);

    await expect(defaultRepoResolver("missing")).resolves.toEqual({
      producers: [],
      consumers: [],
      indexed: false,
    });
  });

  it("extracts Hono routes even when its first source signal is past symbol 200", async () => {
    const source = 'import { Hono } from "hono";\nconst app = new Hono();\napp.get("/users/:id", (c) => c.text("ok"));';
    await writeFile(join(fixtureRoot, "api.ts"), source, "utf-8");
    const filler = Array.from({ length: 200 }, (_, i) => makeSymbol("utils.ts", i + 1, "const entry = 1;"));
    getCodeIndexMock.mockResolvedValue(makeIndex(fixtureRoot, ["api.ts"], [
      ...filler, makeSymbol("api.ts", 2, "const app = new Hono();"),
    ]));

    const result = await defaultRepoResolver("api");

    expect(result.producers).toEqual([expect.objectContaining({
      repo: "api", method: "GET", path: "/users/:id", normalized_path: "/users/{param}",
    })]);
  });

  it("reports truncation to endpoint callers without reading the 2,001st source file", async () => {
    const paths = Array.from({ length: 2001 }, (_, i) => `client-${i}.ts`);
    getCodeIndexMock.mockResolvedValue(makeIndex(fixtureRoot, ["notes.txt", ...paths]));
    await Promise.all(paths.map((path, i) => writeFile(join(fixtureRoot, path), i >= 1999 ? 'fetch("/orders");' : "")));
    const registryPath = join(fixtureRoot, "groups.json");
    await registerGroup(registryPath, { name: "clients", repos: ["web"] });

    const result = await findEndpointConsumers("clients", "GET", "/orders", { registryPath });

    expect(result.truncated).toBe(true);
    expect(result.warnings).toEqual(['repo "web" consumer scan capped at 2000 source files']);
    expect(result.consumers_of_path?.map((call) => call.file)).toEqual(["client-1999.ts"]);
    expect(readFile).not.toHaveBeenCalledWith(join(fixtureRoot, "client-2000.ts"), "utf-8");
  });

  it("does not reread unchanged consumer source and refreshes it after an edit", async () => {
    const file = join(fixtureRoot, "client.ts");
    await writeFile(file, 'fetch("/before");');
    getCodeIndexMock.mockResolvedValue(makeIndex(fixtureRoot, ["client.ts"]));

    const first = await defaultRepoResolver("web");
    const repeated = await defaultRepoResolver("web");
    expect(repeated.consumers).toEqual(first.consumers);
    expect(readFile).toHaveBeenCalledTimes(1);

    await writeFile(file, 'fetch("/after-edit");');
    const edited = await defaultRepoResolver("web");
    expect(edited.consumers.map((call) => call.url_prefix)).toEqual(["/after-edit"]);
  });

  it("evicts older files rather than retaining arbitrarily many large scan results", async () => {
    const paths = Array.from({ length: 130 }, (_, i) => `dense-${i}.ts`);
    const source = 'fetch("/orders");'.padEnd(64 * 1024, " ");
    await Promise.all(paths.map((path) => writeFile(join(fixtureRoot, path), source)));
    getCodeIndexMock.mockResolvedValue(makeIndex(fixtureRoot, ["dense-0.ts"]));
    await defaultRepoResolver("web");
    getCodeIndexMock.mockResolvedValue(makeIndex(fixtureRoot, paths.slice(1)));
    await defaultRepoResolver("web");
    vi.mocked(readFile).mockClear();
    getCodeIndexMock.mockResolvedValue(makeIndex(fixtureRoot, ["dense-0.ts", "dense-129.ts"]));

    const result = await defaultRepoResolver("web");

    expect(result.consumers.map((call) => call.file)).toEqual(["dense-0.ts", "dense-129.ts"]);
    expect(readFile).toHaveBeenCalledExactlyOnceWith(join(fixtureRoot, "dense-0.ts"), "utf-8");
  });

  it("scans every supported source file across consumer batches and ignores other extensions", async () => {
    const sourcePaths = Array.from({ length: 17 }, (_, i) => `client-${i}.ts`);
    for (const [i, path] of sourcePaths.entries()) {
      await writeFile(join(fixtureRoot, path), `fetch("/endpoint-${i}")`, "utf-8");
    }
    await writeFile(join(fixtureRoot, "notes.txt"), `fetch("/ignored")`, "utf-8");
    getCodeIndexMock.mockResolvedValue(makeIndex(fixtureRoot, [...sourcePaths, "notes.txt"]));

    const result = await defaultRepoResolver("web");

    expect(result.consumers).toHaveLength(17);
    expect(result.consumers.map((call) => call.url_prefix)).toEqual(
      sourcePaths.map((_, i) => `/endpoint-${i}`),
    );
    expect(result.consumers.every((call) => call.repo === "web")).toBe(true);
    expect(result.truncated).toBeUndefined();
  });

  it("warns when an indexed consumer file cannot be read", async () => {
    getCodeIndexMock.mockResolvedValue(makeIndex(fixtureRoot, ["missing.ts"]));

    const result = await defaultRepoResolver("web");

    expect(result.consumers).toEqual([]);
    expect(result.warnings).toEqual([
      expect.stringMatching(/repo "web" consumer scan failed for "missing\.ts"/),
    ]);
  });
});
