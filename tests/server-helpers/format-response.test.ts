import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { wrapTool, resetSessionState, registerShortener, resetShorteningRegistry, resolveRepoFromCwd, cutAtRecordBoundary } from "../../src/server-helpers.js";
import { SHOWN_SOURCE_POINTER_MARK } from "../../src/server-helpers/shown-source.js";
import { currentCwd, resolveFromCwd, runWithRequestContext } from "../../src/server-helpers/request-context.js";
import { dispatchFormatter } from "../../src/formatter-dispatch.js";
import { formatTraceRouteCompact, formatTraceRouteCounts } from "../../src/formatters-shortening.js";

let tmpDir: string;

describe("formatResponse behavior (via wrapTool)", () => {
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "codesift-test-"));
    process.env["CODESIFT_DATA_DIR"] = join(tmpDir, ".codesift");
    resetSessionState();
  });

  afterEach(async () => {
    delete process.env["CODESIFT_DATA_DIR"];
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  });

  it("passes short response through with savings hint", async () => {
    const result = await wrapTool("test_tool", { repo: "local/test" }, async () => "short response")();
    expect(result.content[0].text).toContain("short response");
  });

  it("truncates response exceeding MAX_RESPONSE_TOKENS", async () => {
    const bigStr = "x".repeat(110_000); // > 105K chars (30_000 tokens * 3.5 chars/token = 105_000)
    const result = await wrapTool("test_tool", { repo: "local/test" }, async () => bigStr)();
    expect(result.content[0].text.length).toBeLessThan(110_000);
    expect(result.content[0].text).toContain("truncated");
  });

  it("handles errors without crashing", async () => {
    const result = await wrapTool("test_tool", { repo: "local/test" }, async () => {
      throw new Error("test error");
    })();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("test error");
  });

  it("returns cached response for identical calls within TTL", async () => {
    let callCount = 0;
    const fn = async () => { callCount++; return "result"; };
    await wrapTool("list_repos", {}, fn)();
    await wrapTool("list_repos", {}, fn)();
    // list_repos is a SESSION_PERMANENT_TOOLS entry — second call should be cached
    expect(callCount).toBe(1);
  });

  it("coalesces identical in-flight calls and marks the follower", async () => {
    let callCount = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fn = async () => { callCount++; await gate; return "shared"; };

    const first = wrapTool("test_tool", { repo: "local/test", query: "same" }, fn)();
    const second = wrapTool("test_tool", { repo: "local/test", query: "same" }, fn)();
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(callCount).toBe(1);
    expect(firstResult.content[0].text).toContain("shared");
    expect(secondResult.content[0].text).toContain("deduped");
  });

  it("does not coalesce simultaneous index_file edits in different projects", async () => {
    const edit = (cwd: string) => runWithRequestContext({ cwd }, () =>
      wrapTool("index_file", { path: "src/main.ts" }, async () => join(currentCwd(), "src/main.ts"))(),
    );
    const [a, b] = await Promise.all([edit("/a"), edit("/b")]);
    expect(a.content[0].text).toContain("/a/src/main.ts");
    expect(b.content[0].text).toContain("/b/src/main.ts");
  });

  it.each([
    ["search_conversations", { query: "migration" }],
    ["codebase_retrieval", { repo: "local/shared", queries: [{ type: "conversation", query: "migration" }] }],
    ["read_memory", {}],
    ["generate_claude_md", { repo: "local/shared", output_path: "overview.md" }],
    ["analyze_project", { repo: "local/shared" }],
  ] as const)("reuses completed %s results only in the directory they describe", async (tool, args) => {
    // Same basename, so even auto-injected repo names agree.
    const call = (cwd: string) => runWithRequestContext({ cwd }, () =>
      wrapTool(tool, { ...args }, async () => currentCwd())(),
    );
    await call("/a/shared");
    expect((await call("/b/shared")).content[0].text).toContain("/b/shared");
    expect((await call("/a/shared")).content[0].text).toContain("/a/shared\n⚡ cached");
  });

  it("keeps explicit conversation projects distinct inside a batch", async () => {
    const search = (project: string) => wrapTool("codebase_retrieval", {
      repo: "local/shared", queries: [{ type: "conversation", query: "migration", project }],
    }, async () => project)();
    await search("/a");
    expect((await search("/b")).content[0].text).toContain("/b");
  });

  it.each([
    ["analyze_project", { repo: "local/shared" }],
    ["generate_claude_md", { repo: "local/shared", output_path: "/repo/overview.md" }],
  ] as const)("answers %s that names its target when the caller's directory is gone", async (tool, args) => {
    const result = await runWithRequestContext({ cwd: "/gone", cwdProblem: "it does not exist" }, () =>
      wrapTool(tool, { ...args }, async () => resolveFromCwd("/repo"))(),
    );
    expect(result.content[0].text).toContain("/repo");
  });

  it("shares a cached answer across callers targeting the same named repo", async () => {
    const outline = (cwd: string) => runWithRequestContext({ cwd }, () =>
      wrapTool("get_repo_outline", { repo: "local/shared" }, async () => "outline")(),
    );
    await outline("/a");
    expect((await outline("/b")).content[0].text).toContain("outline\n⚡ cached");
  });

  it("injects a fallback repo without replacing an explicit repo", async () => {
    const implicitArgs: Record<string, unknown> = {};
    await wrapTool("test_tool_with_repo", implicitArgs, async () => "ok")();
    expect(implicitArgs["repo"]).toBe(resolveRepoFromCwd(process.cwd()));

    const explicitArgs: Record<string, unknown> = { repo: "local/explicit" };
    await wrapTool("test_tool_with_repo", explicitArgs, async () => "ok")();
    expect(explicitArgs["repo"]).toBe("local/explicit");
  });
});

describe("progressive cascade", () => {
  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "codesift-test-"));
    process.env["CODESIFT_DATA_DIR"] = join(tmpDir, ".codesift");
    resetSessionState();
    resetShorteningRegistry();
  });

  afterEach(async () => {
    delete process.env["CODESIFT_DATA_DIR"];
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    resetShorteningRegistry();
  });

  it("triggers compact formatter when response > 52.5K chars", async () => {
    registerShortener("test_tool", {
      compact: () => "compacted result",
      counts: () => "3 items",
    });
    const bigData = { items: "x".repeat(55_000) };
    const result = await wrapTool("test_tool", { repo: "local/test" }, async () => bigData)();
    expect(result.content[0].text).toContain("[compact]");
    expect(result.content[0].text).toContain("compacted result");
  });

  it("triggers counts formatter when response > 87.5K chars", async () => {
    registerShortener("test_tool", {
      compact: () => "x".repeat(90_000), // compact is still too big
      counts: () => "3 items total",
    });
    const bigData = { items: "x".repeat(90_000) };
    const result = await wrapTool("test_tool", { repo: "local/test" }, async () => bigData)();
    expect(result.content[0].text).toContain("[counts]");
    expect(result.content[0].text).toContain("3 items total");
  });

  it("skips cascade for codebase_retrieval", async () => {
    registerShortener("codebase_retrieval", {
      compact: () => "should not appear",
    });
    const bigStr = "x".repeat(55_000);
    const result = await wrapTool("codebase_retrieval", { repo: "local/test" }, async () => bigStr)();
    expect(result.content[0].text).not.toContain("[compact]");
  });

  it("skips cascade when detail_level is explicitly set", async () => {
    registerShortener("test_tool", {
      compact: () => "should not appear",
    });
    const bigStr = "x".repeat(55_000);
    const result = await wrapTool("test_tool", { repo: "local/test", detail_level: "full" }, async () => bigStr)();
    expect(result.content[0].text).not.toContain("[compact]");
  });

  it("skips cascade when token_budget is explicitly set", async () => {
    registerShortener("test_tool", {
      compact: () => "should not appear",
    });
    const bigStr = "x".repeat(55_000);
    const result = await wrapTool("test_tool", { repo: "local/test", token_budget: 5000 }, async () => bigStr)();
    expect(result.content[0].text).not.toContain("[compact]");
  });

  it("does NOT skip cascade for falsy non-string detail_level", async () => {
    registerShortener("test_tool", {
      compact: () => "compacted",
    });
    const bigData = { items: "x".repeat(55_000) };
    const result = await wrapTool("test_tool", { repo: "local/test", detail_level: false }, async () => bigData)();
    expect(result.content[0].text).toContain("[compact]");
  });

  // Bug: real handlers return dispatchFormatter's STRING, and the shortener read `.handlers.length`
  // off it — a large trace_route answer failed with "Cannot read properties of undefined".
  it("hands the shortener the raw result behind a formatted handler response", async () => {
    registerShortener("trace_route", { compact: formatTraceRouteCompact, counts: formatTraceRouteCounts });
    const handlers = Array.from({ length: 900 }, (_, i) => ({
      file: `src/controllers/very/long/path/to/controller-number-${i}.controller.ts`,
      framework: "nestjs",
      symbol: { name: `handlerMethod${i}`, kind: "method", file: "x", start_line: i },
    }));
    const raw = { path: "/health", handlers, call_chain: [], db_calls: [] };
    const result = await wrapTool("trace_route", { repo: "local/test", path: "/health" }, async () =>
      dispatchFormatter("trace_route", raw))();
    expect(result.content[0].text).toContain("[compact] route: /health\nhandlers (900):");
  });

  it("keeps the full text when a shortener throws", async () => {
    registerShortener("test_tool", {
      compact: () => {
        throw new Error("boom");
      },
    });
    const bigStr = "y".repeat(55_000);
    const result = await wrapTool("test_tool", { repo: "local/test" }, async () => bigStr)();
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain("y".repeat(1000));
    expect(result.content[0].text).not.toContain("[compact]");
  });

  it("falls through gracefully for unregistered tool", async () => {
    const bigStr = "x".repeat(55_000);
    const result = await wrapTool("unregistered_tool", { repo: "local/test" }, async () => bigStr)();
    expect(result.content[0].text).not.toContain("[compact]");
    // Should still work — just no cascade, pass through as-is (or hard truncate if > 105K)
  });
});

describe("hard response cap", () => {
  afterEach(() => {
    delete process.env["CODESIFT_MAX_RESPONSE_TOKENS"];
  });

  const lines = (n: number, width = 99) => Array.from({ length: n }, (_, i) => `${String(i).padStart(6, "0")} ${"y".repeat(width)}`).join("\n");

  // Between the cap and the old 200K persist threshold, the tail used to be dropped with nowhere to
  // find it. Every truncation must now say how much was shown and where the rest is.
  it("cuts on a line boundary, counts what it kept, and saves the whole output", async () => {
    const big = lines(1_200); // ~126K chars: over the 105K cap, under the 200K persist threshold
    const result = await wrapTool("test_tool_cap", { repo: "local/test" }, async () => big)();
    const text = result.content[0].text;
    const body = text.slice(0, text.indexOf("\n\n⚠️ Response truncated"));
    const bodyLines = body.split("\n").filter((l) => /^\d{6} /.test(l));
    for (const l of bodyLines) expect(l).toMatch(/^\d{6} y{99}$/);

    const shown = text.match(/showing ([\d,]+) of ([\d,]+) lines/);
    expect(shown?.[2]).toBe("1,200");
    const saved = text.match(/Full output saved to: (\S+)/)?.[1];
    expect(saved).toBeDefined();
    expect(readFileSync(saved as string, "utf-8")).toBe(big);
  });

  it("does not count a trailing newline as an extra line", async () => {
    const result = await wrapTool("test_tool_cap_trailing", { repo: "local/test" }, async () => `${lines(1_200)}\n`)();
    expect(result.content[0].text).toMatch(/showing [\d,]+ of 1,200 lines/);
  });

  it("honours CODESIFT_MAX_RESPONSE_TOKENS", async () => {
    process.env["CODESIFT_MAX_RESPONSE_TOKENS"] = "1000";
    const result = await wrapTool("test_tool_cap_env", { repo: "local/test" }, async () => lines(100))();
    expect(result.content[0].text).toContain("1,000 token limit");
    expect(result.content[0].text.length).toBeLessThan(5_000);
  });

  // A line longer than the whole budget is hard-cut mid-line: the rest of THAT line is unread.
  it("points at the partially shown line after a mid-line cut", async () => {
    process.env["CODESIFT_MAX_RESPONSE_TOKENS"] = "1000";
    const result = await wrapTool("test_tool_cap_midline", { repo: "local/test" }, async () => "q".repeat(20_000))();
    expect(result.content[0].text).toContain("read line 1 (partially shown) onward");
  });

  it("keeps the whole reply, notice included, inside the ceiling", async () => {
    process.env["CODESIFT_MAX_RESPONSE_TOKENS"] = "1000";
    const result = await wrapTool("test_tool_cap_total", { repo: "local/test" }, async () => lines(200))();
    const text = result.content[0].text;
    const noticeAt = text.indexOf("⚠️ Response truncated");
    expect(noticeAt).toBeGreaterThan(0);
    expect(text.slice(noticeAt).length).toBeLessThan(600);
    expect(noticeAt).toBeLessThanOrEqual(1000 * 3.5 - 600 + 2);
  });

  it("ignores a nonsense ceiling", async () => {
    process.env["CODESIFT_MAX_RESPONSE_TOKENS"] = "-5";
    const result = await wrapTool("test_tool_cap_bad", { repo: "local/test" }, async () => lines(100))();
    expect(result.content[0].text).not.toContain("truncated");
  });
});

describe("cutAtRecordBoundary", () => {
  it("returns short text unchanged", () => {
    expect(cutAtRecordBoundary("abc", 10)).toBe("abc");
  });

  it("prefers a block boundary near the end of the budget", () => {
    const text = "a".repeat(80) + "\n\n" + "b".repeat(50);
    expect(cutAtRecordBoundary(text, 100)).toBe("a".repeat(80));
  });

  it("falls back to a line end when the last block boundary is too early", () => {
    const text = "a\n\n" + "b".repeat(60) + "\n" + "c".repeat(60);
    expect(cutAtRecordBoundary(text, 100)).toBe("a\n\n" + "b".repeat(60));
  });

  it("hard-cuts a single line longer than the budget", () => {
    expect(cutAtRecordBoundary("z".repeat(200), 100)).toBe("z".repeat(100));
  });
});

describe("response cache and shown-source pointers", () => {
  beforeEach(() => resetSessionState());

  // A pointer is true only when issued; replaying it after a compaction would claim the agent
  // holds code it no longer has.
  it("never serves a cached pointer", async () => {
    let calls = 0;
    const fn = async () => { calls++; return `src/a.ts:1-9 function foo\n  ${SHOWN_SOURCE_POINTER_MARK}9 lines) — already shown]`; };
    await wrapTool("get_symbol", { repo: "local/test", symbol_id: "x" }, fn)();
    await wrapTool("get_symbol", { repo: "local/test", symbol_id: "x" }, fn)();
    expect(calls).toBe(2);
  });
});
