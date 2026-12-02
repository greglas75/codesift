import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { CodeIndex, CodeSymbol, FileEntry } from "../../src/types.js";

// Mock the index-tools module
vi.mock("../../src/tools/index-tools.js", () => ({
  getCodeIndex: vi.fn(),
  getIndexSummary: vi.fn(),
  findRepoSymbols: vi.fn(),
  findRepoSymbolsInFiles: vi.fn(),
}));

import { findRepoSymbols, findRepoSymbolsInFiles, getCodeIndex, getIndexSummary } from "../../src/tools/index-tools.js";
import { filterCachedSymbols } from "../../src/tools/index-tools/registry.js";
import { traceRoute } from "../../src/tools/route-tools.js";

/** Serve a fixture index the way traceRoute reads it: summary, narrow reads, and the TS-path load. */
const mockedGetCodeIndex = {
  mockResolvedValue(index: CodeIndex): void {
    vi.mocked(getCodeIndex).mockResolvedValue(index);
    vi.mocked(getIndexSummary).mockResolvedValue(index);
    vi.mocked(findRepoSymbols).mockImplementation(async (_repo, query) => filterCachedSymbols(index.symbols, query));
    vi.mocked(findRepoSymbolsInFiles).mockImplementation(async (_repo, files, opts) =>
      filterCachedSymbols(index.symbols.filter((s) => files.includes(s.file)), { withSource: opts.withSource }));
  },
};

function makeSym(overrides: Partial<CodeSymbol> & { name: string; file: string }): CodeSymbol {
  return {
    id: `test:${overrides.file}:${overrides.name}:${overrides.start_line ?? 1}`,
    repo: "test",
    kind: "function",
    start_line: 1,
    end_line: 10,
    ...overrides,
  };
}

function makeIndex(symbols: CodeSymbol[], files?: FileEntry[]): CodeIndex {
  const fileSet = new Set(symbols.map((s) => s.file));
  return {
    repo: "test",
    root: "/tmp/test",
    symbols,
    files: files ?? [...fileSet].map((f) => ({
      path: f,
      language: f.endsWith(".py") ? "python" : "typescript",
      symbol_count: symbols.filter((s) => s.file === f).length,
      last_modified: Date.now(),
    })),
    created_at: Date.now(),
    updated_at: Date.now(),
    symbol_count: symbols.length,
    file_count: fileSet.size,
  };
}

describe("Flask route tracing", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("finds Flask @app.route handler", async () => {
    const sym = makeSym({
      name: "get_users",
      file: "app/routes.py",
      decorators: ["@app.route('/users')"],
      source: "def get_users():\n    return jsonify(users)",
    });
    mockedGetCodeIndex.mockResolvedValue(makeIndex([sym]));

    const result = await traceRoute("test", "/users");
    const r = result as { handlers: unknown[] };
    expect(r.handlers).toContainEqual(expect.objectContaining({ framework: "flask" }));
  });

  it("finds Flask @app.get shorthand", async () => {
    const sym = makeSym({
      name: "get_item",
      file: "routes.py",
      decorators: ["@app.get('/items/<int:item_id>')"],
      source: "def get_item(item_id):\n    pass",
    });
    mockedGetCodeIndex.mockResolvedValue(makeIndex([sym]));

    const result = await traceRoute("test", "/items/42") as { handlers: Array<{ method?: string }> };
    expect(result.handlers).toContainEqual(expect.objectContaining({ method: "GET" }));
  });

  it("does not match wrong path", async () => {
    const sym = makeSym({
      name: "get_users",
      file: "routes.py",
      decorators: ["@app.route('/users')"],
      source: "def get_users(): pass",
    });
    mockedGetCodeIndex.mockResolvedValue(makeIndex([sym]));

    const result = await traceRoute("test", "/posts") as { handlers: unknown[] };
    expect(result.handlers).toHaveLength(0);
  });
});

describe("FastAPI route tracing", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("finds FastAPI @app.get handler", async () => {
    const sym = makeSym({
      name: "read_user",
      file: "main.py",
      decorators: ["@app.get('/users/{user_id}')"],
      source: "async def read_user(user_id: int):\n    pass",
      is_async: true,
    });
    mockedGetCodeIndex.mockResolvedValue(makeIndex([sym]));

    const result = await traceRoute("test", "/users/123") as { handlers: Array<{ framework: string; method?: string }> };
    expect(result.handlers).toContainEqual(expect.objectContaining({
      framework: "fastapi",
      method: "GET",
    }));
  });

  it("finds FastAPI @router.post handler", async () => {
    const sym = makeSym({
      name: "create_item",
      file: "api/items.py",
      decorators: ["@router.post('/items/')"],
      source: "async def create_item(item: Item):\n    pass",
    });
    mockedGetCodeIndex.mockResolvedValue(makeIndex([sym]));

    const result = await traceRoute("test", "/items/") as { handlers: Array<{ method?: string }> };
    expect(result.handlers).toContainEqual(expect.objectContaining({ method: "POST" }));
  });
});

describe("Django route tracing", () => {
  let root: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    root = await mkdtemp(join(tmpdir(), "django-routes-"));
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  async function fixture(files: Record<string, string>, symbols: CodeSymbol[]): Promise<void> {
    for (const [file, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), source);
    }
    mockedGetCodeIndex.mockResolvedValue({
      ...makeIndex(symbols, Object.keys(files).map((path) => ({
        path, language: "python", symbol_count: 0, last_modified: Date.now(),
      }))),
      root,
    });
  }

  async function handlers(path: string) {
    const result = await traceRoute("test", path);
    if ("mermaid" in result) throw new Error("Expected route trace");
    return result.handlers;
  }

  it("retains nested include prefixes without exposing the child URLs at root (#94)", async () => {
    await fixture({
      "project/urls.py": "urlpatterns = [path('api/', include('api.urls'))]",
      "api/urls.py": "from users import views\nurlpatterns = [path('users/', views.list_users), path('v1/', include(('users.urls', 'users')))]",
      "users/urls.py": "from . import views\nurlpatterns = [path('users/', views.list_users)]",
      "users/views.py": "def list_users(request): pass",
    }, [makeSym({ name: "list_users", file: "users/views.py" })]);

    expect(await handlers("/api/users/")).toMatchObject([{ file: "users/views.py" }]);
    expect(await handlers("/api/v1/users/")).toMatchObject([{ file: "users/views.py" }]);
    expect(await handlers("/users/")).toEqual([]);
    expect(await handlers("/v1/users/")).toEqual([]);
    expect(await handlers("/")).toEqual([]);
    expect(await handlers("/api/other/")).toEqual([]);
  });

  it("resolves the imported view instead of a same-named unrelated symbol (#95)", async () => {
    await fixture({
      "project/urls.py": "from actual import (\n    views as chosen,\n)\nurlpatterns = [path('users/', chosen.detail), path('missing/', missing.detail)]",
      "other/views.py": "def detail(request): pass",
      "actual/views.py": "def detail(request): pass",
    }, [
      makeSym({ name: "detail", file: "other/views.py" }),
      makeSym({ name: "detail", file: "actual/views.py" }),
    ]);

    expect(await handlers("/users/")).toMatchObject([{ file: "actual/views.py" }]);
    expect(await handlers("/missing/")).not.toContainEqual(expect.objectContaining({ file: "other/views.py" }));
    expect(await handlers("/missing/")).not.toContainEqual(expect.objectContaining({ file: "actual/views.py" }));
  });

  it("matches re_path regexes while treating path patterns literally (#99)", async () => {
    await fixture({
      "app/urls.py": "from . import views\nurlpatterns = [re_path(r'^items/(?P<pk>[0-9]+)/$', views.detail), path('literal.+/', views.detail), re_path(r'^first/|second/$', views.detail)]",
      "app/views.py": "def detail(request): pass",
    }, [makeSym({ name: "detail", file: "app/views.py" })]);

    expect(await handlers("/items/42/")).toMatchObject([{ file: "app/views.py" }]);
    expect(await handlers("/items/no/")).toEqual([]);
    expect(await handlers("/other/items/42/")).toEqual([]);
    expect(await handlers("/literal.+/")).toMatchObject([{ file: "app/views.py" }]);
    expect(await handlers("/literalxx/")).toEqual([]);
    expect(await handlers("/first/extra")).toEqual([]);
    expect(await handlers("/second/")).toMatchObject([{ file: "app/views.py" }]);
  });
});
