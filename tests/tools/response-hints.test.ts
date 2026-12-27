/**
 * Tests for buildResponseHint() and session-level optimization hints.
 *
 * Covers 7 fixes from usage telemetry analysis:
 *   Fix 1: get_file_tree duplicate path detection
 *   Fix 2: list_repos permanent session cache (tested via getCached behavior)
 *   Fix 3: search_symbols detail_level hint
 *   Fix 5: search_symbols + get_symbol → suggest get_context_bundle
 *   Fix 6: 3+ get_symbol → suggest assemble_context
 *   Fix 7: question-word text queries → suggest semantic search
 */
import { describe, it, expect, beforeEach } from "vitest";
import { buildResponseHint, resetSessionState, trackSequentialCalls } from "../../src/server-helpers.js";
import { wrapTool } from "../../src/server-helpers.js";
import { runWithRequestContext } from "../../src/server-helpers/request-context.js";

/**
 * Simulate sequential tool calls by calling buildResponseHint for prior tools.
 * In production, trackSequentialCalls is called before buildResponseHint.
 * Since we can't call trackSequentialCalls directly (not exported), we use
 * resetSessionState + buildResponseHint's own side effects for path tracking,
 * and re-import the module to test sequential call tracking.
 *
 * For hints that depend on trackSequentialCalls state (fixes 5, 6), we
 * test via the wrapTool integration in usage-optimizations.test.ts.
 * Here we test the hint logic that buildResponseHint handles directly.
 */

beforeEach(() => {
  resetSessionState();
});

// ---------------------------------------------------------------------------
// Fix 1: get_file_tree duplicate path detection
// ---------------------------------------------------------------------------

describe("Fix 1: get_file_tree duplicate path detection", () => {
  it("should not hint on first call for a path", () => {
    const hint = buildResponseHint("get_file_tree", { repo: "local/proj", path_prefix: "src" }, []);
    expect(hint).toBeNull();
  });

  it("should hint on second call for same repo+path", () => {
    // First call — registers path
    buildResponseHint("get_file_tree", { repo: "local/proj", path_prefix: "src" }, []);

    // Second call — same path
    const hint = buildResponseHint("get_file_tree", { repo: "local/proj", path_prefix: "src" }, []);
    expect(hint).not.toBeNull();
    expect(hint).toContain("H5");
    expect(hint).toContain("src");
  });

  it("should not hint for different paths in same repo", () => {
    buildResponseHint("get_file_tree", { repo: "local/proj", path_prefix: "src" }, []);

    const hint = buildResponseHint("get_file_tree", { repo: "local/proj", path_prefix: "lib" }, []);
    expect(hint).toBeNull();
  });

  it("should not hint for same path in different repos", () => {
    buildResponseHint("get_file_tree", { repo: "local/proj-a", path_prefix: "src" }, []);

    const hint = buildResponseHint("get_file_tree", { repo: "local/proj-b", path_prefix: "src" }, []);
    expect(hint).toBeNull();
  });

  it("should treat missing path_prefix as root", () => {
    buildResponseHint("get_file_tree", { repo: "local/proj" }, []);

    const hint = buildResponseHint("get_file_tree", { repo: "local/proj" }, []);
    expect(hint).not.toBeNull();
    expect(hint).toContain("H5");
  });

  it("should reset path tracking on resetSessionState", () => {
    buildResponseHint("get_file_tree", { repo: "local/proj", path_prefix: "src" }, []);
    resetSessionState();

    const hint = buildResponseHint("get_file_tree", { repo: "local/proj", path_prefix: "src" }, []);
    expect(hint).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Fix 3: search_symbols detail_level hint
// ---------------------------------------------------------------------------

describe("Fix 3: search_symbols detail_level hint", () => {
  const makeSymbols = (n: number): unknown[] =>
    Array.from({ length: n }, (_, i) => ({ id: `sym-${i}`, name: `fn${i}` }));

  it("should hint when >5 results and no detail_level", () => {
    const hint = buildResponseHint(
      "search_symbols",
      { repo: "local/proj", query: "auth" },
      makeSymbols(8),
    );
    expect(hint).not.toBeNull();
    expect(hint).toContain("H6");
    expect(hint).toContain("8");
  });

  it("should not hint when detail_level is set", () => {
    const hint = buildResponseHint(
      "search_symbols",
      { repo: "local/proj", query: "auth", detail_level: "compact" },
      makeSymbols(10),
    );
    // detail_level is set, no other hint applicable → null
    expect(hint).toBeNull();
  });

  it("should not hint when <=5 results", () => {
    const hint = buildResponseHint(
      "search_symbols",
      { repo: "local/proj", query: "auth" },
      makeSymbols(3),
    );
    expect(hint).toBeNull();
  });

  it("should not hint for non-array results", () => {
    const hint = buildResponseHint(
      "search_symbols",
      { repo: "local/proj", query: "auth" },
      { symbols: [] },
    );
    expect(hint).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Fix 7: question-word text queries → suggest semantic search
// ---------------------------------------------------------------------------

describe("Fix 7: question-word text queries → semantic hint", () => {
  it("should hint when query starts with 'how'", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/proj", query: "how does auth work" },
      [],
    );
    expect(hint).not.toBeNull();
    expect(hint).toContain("H9");
  });

  it("should hint when query starts with 'where'", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/proj", query: "where is caching logic" },
      [],
    );
    expect(hint).not.toBeNull();
    expect(hint).toContain("H9");
  });

  it("should hint when query starts with 'why'", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/proj", query: "Why does this fail" },
      [],
    );
    expect(hint).not.toBeNull();
    expect(hint).toContain("H9");
  });

  it("should hint for 'what', 'when', 'which'", () => {
    for (const word of ["what", "when", "which"]) {
      resetSessionState();
      const hint = buildResponseHint(
        "search_text",
        { repo: "local/proj", query: `${word} module handles payments` },
        [],
      );
      expect(hint).not.toBeNull();
      expect(hint).toContain("H9");
    }
  });

  it("should not emit H9 for keyword queries", () => {
    // Updated for H11: empty result emits H11 (not H9) for identifier queries.
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/proj", query: "validateUser" },
      [],
    );
    expect(hint === null || !hint.includes("H9")).toBe(true);
  });

  it("should not hint when query is not a string", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/proj" },
      [],
    );
    expect(hint).toBeNull();
  });

  it("should be case-insensitive", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/proj", query: "HOW does auth work" },
      [],
    );
    expect(hint).not.toBeNull();
    expect(hint).toContain("H9");
  });

  it("should not emit H9 when question word is mid-query", () => {
    // Updated for H11: empty result emits H11; H9 should still NOT fire because
    // the question word must be at the start of the query.
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/proj", query: "find how" },
      [],
    );
    expect(hint === null || !hint.includes("H9")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Fix 5: search_symbols + get_symbol → suggest get_context_bundle
// ---------------------------------------------------------------------------

describe("Fix 5: search_symbols + get_symbol → get_context_bundle hint", () => {
  it("should hint when get_symbol follows search_symbols", () => {
    // Simulate search_symbols call
    trackSequentialCalls("search_symbols");

    // Now get_symbol is called
    trackSequentialCalls("get_symbol");
    const hint = buildResponseHint("get_symbol", { repo: "local/proj", symbol_id: "sym-1" }, {});
    expect(hint).not.toBeNull();
    expect(hint).toContain("H7");
  });

  it("should not hint on get_symbol without prior search_symbols", () => {
    trackSequentialCalls("get_symbol");
    const hint = buildResponseHint("get_symbol", { repo: "local/proj", symbol_id: "sym-1" }, {});
    expect(hint).toBeNull();
  });

  it("should persist search_symbols flag across other tool calls", () => {
    trackSequentialCalls("search_symbols");
    trackSequentialCalls("get_file_outline"); // different tool in between

    trackSequentialCalls("get_symbol");
    const hint = buildResponseHint("get_symbol", { repo: "local/proj", symbol_id: "sym-1" }, {});
    expect(hint).not.toBeNull();
    expect(hint).toContain("H7");
  });
});

// ---------------------------------------------------------------------------
// Fix 6: 3+ get_symbol → suggest assemble_context
// ---------------------------------------------------------------------------

describe("Fix 6: 3+ get_symbol → assemble_context hint", () => {
  it("should not hint on 1st or 2nd get_symbol", () => {
    trackSequentialCalls("get_symbol");
    const hint1 = buildResponseHint("get_symbol", { repo: "local/proj", symbol_id: "sym-1" }, {});
    expect(hint1).toBeNull();

    trackSequentialCalls("get_symbol");
    const hint2 = buildResponseHint("get_symbol", { repo: "local/proj", symbol_id: "sym-2" }, {});
    expect(hint2).toBeNull();
  });

  it("should hint on 3rd get_symbol call", () => {
    trackSequentialCalls("get_symbol");
    trackSequentialCalls("get_symbol");
    trackSequentialCalls("get_symbol");
    const hint = buildResponseHint("get_symbol", { repo: "local/proj", symbol_id: "sym-3" }, {});
    expect(hint).not.toBeNull();
    expect(hint).toContain("H8");
    expect(hint).toContain("3");
  });

  it("should include count on 5th call", () => {
    for (let i = 0; i < 5; i++) {
      trackSequentialCalls("get_symbol");
    }
    const hint = buildResponseHint("get_symbol", { repo: "local/proj", symbol_id: "sym-5" }, {});
    expect(hint).not.toBeNull();
    expect(hint).toContain("H8");
    expect(hint).toContain("5");
  });

  it("should reset count on resetSessionState", () => {
    trackSequentialCalls("get_symbol");
    trackSequentialCalls("get_symbol");
    trackSequentialCalls("get_symbol");
    resetSessionState();

    trackSequentialCalls("get_symbol");
    const hint = buildResponseHint("get_symbol", { repo: "local/proj", symbol_id: "sym-1" }, {});
    expect(hint).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Existing hints: verify they still work
// ---------------------------------------------------------------------------

describe("Existing hints: search_text high cardinality", () => {
  it("should hint for >50 matches without group_by_file", () => {
    const data = Array.from({ length: 60 }, (_, i) => ({ line: i }));
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "import" }, data);
    expect(hint).not.toBeNull();
    expect(hint).toContain("H1");
    expect(hint).toContain("60");
  });

  it("should not hint when group_by_file is already set", () => {
    const data = Array.from({ length: 60 }, (_, i) => ({ line: i }));
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/proj", query: "import", group_by_file: true },
      data,
    );
    expect(hint).toBeNull();
  });
});

describe("Existing hints: search_symbols without file_pattern", () => {
  it("should hint when include_source=true and no file_pattern", () => {
    const hint = buildResponseHint(
      "search_symbols",
      { repo: "local/proj", query: "auth", include_source: true },
      [],
    );
    expect(hint).not.toBeNull();
    expect(hint).toContain("H4");
  });
});

describe("H13 — route nudge", () => {
  beforeEach(() => resetSessionState());

  it("fires for search_text with /api/ path", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "GET /api/users" }, []);
    expect(hint).toContain("H13");
  });

  it("fires for search_text with router. pattern", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "router.get handler" }, []);
    expect(hint).toContain("H13");
  });

  it("fires for search_text with middleware", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "middleware auth" }, []);
    expect(hint).toContain("H13");
  });

  it("fires for search_text with endpoint", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "endpoint configuration" }, []);
    expect(hint).toContain("H13");
  });

  it("does NOT fire for generic search_text query", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "getUser" }, []);
    expect(hint === null || !hint.includes("H13")).toBe(true);
  });

  it("does NOT fire for non-search_text tool", () => {
    const hint = buildResponseHint("search_symbols", { repo: "local/proj", query: "GET /api/users" }, []);
    expect(hint === null || !hint.includes("H13")).toBe(true);
  });
});

describe("H14 — secrets nudge", () => {
  beforeEach(() => resetSessionState());

  it("fires for search_text with api_key", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "api_key configuration" }, []);
    expect(hint).toContain("H14");
  });

  it("fires for search_text with AWS_SECRET_ACCESS_KEY", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "AWS_SECRET_ACCESS_KEY" }, []);
    expect(hint).toContain("H14");
  });

  it("fires for search_text with OPENAI_API_KEY", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "OPENAI_API_KEY" }, []);
    expect(hint).toContain("H14");
  });

  it("fires for search_text with password", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "password validation" }, []);
    expect(hint).toContain("H14");
  });

  it("does NOT fire for normal query", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "normal search query" }, []);
    expect(hint === null || !hint.includes("H14")).toBe(true);
  });

  it("does NOT fire for 'secret santa' (bare secret excluded)", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "secret santa feature" }, []);
    // "secret" alone should NOT match — SECRET_PATTERN requires compound patterns
    // However, our regex is /api[._-]?key|AWS_|OPENAI_|SECRET_KEY|password|credential/i
    // "secret" alone does NOT match any of these patterns
    expect(hint === null || !hint.includes("H14")).toBe(true);
  });
});

describe("H9 auto-reveal semantic_search", () => {
  beforeEach(() => resetSessionState());

  it("H9 fires and does not throw from dynamic enableToolByName import", () => {
    // The dynamic import of register-tools.js inside buildResponseHint is fire-and-forget.
    // In test context, the import resolves but enableToolByName may no-op (no MCP server context).
    // This test verifies the hint is emitted without errors.
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "how does auth work" }, []);
    expect(hint).toContain("H9");
  });
});

describe("H13/H14 cross-hint isolation", () => {
  beforeEach(() => resetSessionState());

  it("question-word query triggers H9 but not H13", () => {
    const hint = buildResponseHint("search_text", { repo: "local/proj", query: "how does auth work" }, []);
    expect(hint).toContain("H9");
    expect(hint).not.toContain("H13");
  });
});

// ---------------------------------------------------------------------------
// H11: search_text empty-result hints
// ---------------------------------------------------------------------------

describe("H11: search_text 0-result guidance", () => {
  beforeEach(() => resetSessionState());

  it("suggests dropping file_pattern when one is set and result is empty", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/p", query: "foo", file_pattern: "src/**/*.ts" },
      [],
    );
    expect(hint).toContain("H11");
    expect(hint).toContain("drop file_pattern");
  });

  it("suggests search_symbols when query is an identifier and result is empty", () => {
    const hint = buildResponseHint("search_text", { repo: "local/p", query: "MyClass" }, []);
    expect(hint).toContain("H11");
    expect(hint).toContain('search_symbols("MyClass")');
  });

  it("suggests semantic_search for question-word queries", () => {
    const hint = buildResponseHint("search_text", { repo: "local/p", query: "how does auth work" }, []);
    // H9 also fires for question queries — H11 should still suggest semantic
    expect(hint).toContain("semantic_search");
  });

  it("does NOT fire when there are matches", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/p", query: "foo" },
      [{ file: "x.ts", line: 1, content: "foo" }],
    );
    expect(hint === null || !hint.includes("H11")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// H16: get_file_tree empty with name_pattern
// ---------------------------------------------------------------------------

describe("H16: get_file_tree name_pattern matched nothing", () => {
  beforeEach(() => resetSessionState());

  it("fires when name_pattern is set and result is empty", () => {
    const hint = buildResponseHint(
      "get_file_tree",
      { repo: "local/p", name_pattern: "*.kt" },
      [],
    );
    expect(hint).toContain("H16");
    expect(hint).toContain("*.kt");
  });

  it("fires when name_pattern matched zero entries inside an object result", () => {
    const hint = buildResponseHint(
      "get_file_tree",
      { repo: "local/p", name_pattern: "*.kt" },
      { entries: [], truncated: false, total: 0 },
    );
    expect(hint).toContain("H16");
  });

  it("does NOT fire without name_pattern", () => {
    const hint = buildResponseHint("get_file_tree", { repo: "local/p" }, []);
    expect(hint === null || !hint.includes("H16")).toBe(true);
  });

  it("does NOT fire when there are matches", () => {
    const hint = buildResponseHint(
      "get_file_tree",
      { repo: "local/p", name_pattern: "*.ts" },
      [{ name: "x.ts", type: "file" }],
    );
    expect(hint === null || !hint.includes("H16")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// H17: find_references empty-result
// ---------------------------------------------------------------------------

describe("H17: find_references 0 results", () => {
  beforeEach(() => resetSessionState());

  it("suggests verifying symbol_name via search_symbols", () => {
    const hint = buildResponseHint(
      "find_references",
      { repo: "local/p", symbol_name: "DoesNotExist" },
      [],
    );
    expect(hint).toContain("H17");
    expect(hint).toContain('search_symbols(query="DoesNotExist")');
  });

  it("does NOT fire when references found", () => {
    const hint = buildResponseHint(
      "find_references",
      { repo: "local/p", symbol_name: "X" },
      [{ file: "a.ts", line: 1, context: "x()" }],
    );
    expect(hint === null || !hint.includes("H17")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// H18: test-antipattern signature → suggest batch
// ---------------------------------------------------------------------------

describe("H18: test-antipattern regex → batch via codebase_retrieval", () => {
  beforeEach(() => resetSessionState());

  it("fires for `expect(true).toBe(true)` style queries", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/p", regex: true, query: "expect\\(true\\)\\.toBe\\(true\\)" },
      [],
    );
    expect(hint).toContain("H18");
  });

  it("fires for `.toBeTruthy()` style", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/p", regex: true, query: "\\.toBeTruthy\\(\\)" },
      [],
    );
    expect(hint).toContain("H18");
  });

  it("fires for `\\bas\\s+any` regex-escaped query", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/p", regex: true, query: "\\bas\\s+any\\b" },
      [],
    );
    expect(hint).toContain("H18");
  });

  it("does NOT fire for innocent queries containing the bare substring 'as any' (R-1 fix)", () => {
    // Pre-fix this matched on "as any" substring → false positive on
    // queries like "has any value". After fix only the regex-escaped form
    // `\bas\s+any` triggers, so plain text containing those chars is safe.
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/p", regex: true, query: "has any value" },
      [],
    );
    expect(hint === null || !hint.includes("H18")).toBe(true);
  });

  it("does NOT fire for non-regex queries even if string matches signature", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/p", query: "toBeTruthy" }, // regex=false default
      [],
    );
    expect(hint === null || !hint.includes("H18")).toBe(true);
  });

  it("does NOT fire for unrelated regex queries", () => {
    const hint = buildResponseHint(
      "search_text",
      { repo: "local/p", regex: true, query: "function\\s+\\w+" },
      [],
    );
    expect(hint === null || !hint.includes("H18")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// H15: search_symbols bare-keyword zero-result → suggest search_text
// ---------------------------------------------------------------------------

describe("H15: search_symbols bare-keyword zero-result", () => {
  beforeEach(() => resetSessionState());

  it("fires for empty result with bare-keyword query", () => {
    const hint = buildResponseHint("search_symbols", { repo: "local/proj", query: "auth" }, []);
    expect(hint).toContain("H15");
    expect(hint).toContain('search_text("auth")');
  });

  it("fires for short lowercase queries like 'user' or 'render'", () => {
    expect(buildResponseHint("search_symbols", { repo: "local/proj", query: "user" }, [])).toContain("H15");
    expect(buildResponseHint("search_symbols", { repo: "local/proj", query: "render" }, [])).toContain("H15");
  });

  it("does NOT fire for PascalCase identifier (likely real symbol name)", () => {
    const hint = buildResponseHint("search_symbols", { repo: "local/proj", query: "AuthService" }, []);
    expect(hint === null || !hint.includes("H15")).toBe(true);
  });

  it("does NOT fire for camelCase/snake_case identifier", () => {
    const h1 = buildResponseHint("search_symbols", { repo: "local/proj", query: "authUser" }, []);
    const h2 = buildResponseHint("search_symbols", { repo: "local/proj", query: "auth_user" }, []);
    expect(h1 === null || !h1.includes("H15")).toBe(true);
    expect(h2 === null || !h2.includes("H15")).toBe(true);
  });

  it("does NOT fire when there are actual results (>0)", () => {
    const hint = buildResponseHint(
      "search_symbols",
      { repo: "local/proj", query: "auth" },
      [{ symbol: { name: "x" }, score: 1 }],
    );
    expect(hint === null || !hint.includes("H15")).toBe(true);
  });

  it("does NOT fire for queries longer than 8 chars (likely specific identifier)", () => {
    const hint = buildResponseHint("search_symbols", { repo: "local/proj", query: "authorization" }, []);
    expect(hint === null || !hint.includes("H15")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The rule table: exact text and order
// ---------------------------------------------------------------------------

// Agents and the hint-efficacy telemetry read these codes, and the first hint gets the most attention.
// Catches a rule that is dropped, reworded or moved while the table is edited. Each row triggers
// several rules in one call, so their relative order is pinned too.
describe("hint rules emit exact text in a fixed order", () => {
  const rows = (n: number): unknown[] => Array.from({ length: n }, () => ({}));
  const repeat = (tool: string, times: number): void => {
    for (let i = 0; i < times; i++) trackSequentialCalls(tool);
  };

  it.each<{ name: string; setup?: () => void; call: Parameters<typeof buildResponseHint>; expected: string }>([
    {
      name: "search_text with many matches: H1 H2 H18 H9 H10 H13 H14 H12",
      setup: () => {
        buildResponseHint("search_text", { query: "plain", file_pattern: "a" }, rows(1));
        buildResponseHint("search_text", { query: "plain", file_pattern: "b" }, rows(1));
        repeat("index_status", 50);
        repeat("search_text", 3);
      },
      call: ["search_text", { query: "how does /api/ password toBeTruthy", regex: true }, rows(60)],
      expected:
        "⚡H1(60) ⚡H2(3,codebase_retrieval) "
        + "⚡H18 query looks like a test-quality pattern — batch multiple via codebase_retrieval(queries=[{type:\"text\",regex:true,query:\"...\"}, ...]) to scan once instead of N times. "
        + "⚡H9 "
        + "⚡H10 50+ tool calls this session → call get_session_snapshot to preserve context "
        + "⚡H13 route query → try trace_route(path=) for full endpoint tracing "
        + "⚡H14 secret pattern → try scan_secrets(min_confidence=\"high\") "
        + "⚡H12(3) 3 scopes searched separately → next time batch them: codebase_retrieval(queries=[{type:\"text\",...}, ...])",
    },
    {
      name: "empty search_text for an identifier: both H11 tips",
      call: ["search_text", { query: "MyClass", file_pattern: "*.ts" }, []],
      expected: "⚡H11 0 matches for \"MyClass\" — drop file_pattern, or use search_symbols(\"MyClass\") for the declaration.",
    },
    {
      name: "empty search_text with nothing specific to suggest: H11 fallback tip",
      call: ["search_text", { query: "a b" }, []],
      expected: "⚡H11 0 matches for \"a b\" — try a broader query or codebase_retrieval(type=\"semantic\").",
    },
    {
      name: "empty search_text for a question: H11 before H9",
      call: ["search_text", { query: "where is it" }, []],
      expected: "⚡H11 0 matches for \"where is it\" — use semantic_search for concept questions. ⚡H9",
    },
    {
      name: "search_symbols with many results: H4 H6",
      call: ["search_symbols", { query: "x", include_source: true }, rows(8)],
      expected: "⚡H4 ⚡H6(8)",
    },
    {
      name: "empty search_symbols for a bare keyword: H4 H15",
      call: ["search_symbols", { query: "auth", include_source: true }, []],
      expected: "⚡H4 ⚡H15 \"auth\" returned 0 symbols — looks like a keyword, not a symbol name. Try search_text(\"auth\") for substring matches.",
    },
    {
      name: "third get_symbol after search_symbols: H2 H7 H8",
      setup: () => { repeat("search_symbols", 1); repeat("get_symbol", 3); },
      call: ["get_symbol", {}, {}],
      expected: "⚡H2(3,get_symbols) ⚡H7 ⚡H8(3)",
    },
    {
      name: "repeated list_repos: H3",
      setup: () => repeat("list_repos", 2),
      call: ["list_repos", {}, rows(1)],
      expected: "⚡H3(2)",
    },
    {
      name: "repeated empty get_file_tree: H5 H16",
      setup: () => { buildResponseHint("get_file_tree", { repo: "r" }, rows(1)); },
      call: ["get_file_tree", { repo: "r", name_pattern: "*.kt" }, []],
      expected: "⚡H5(/) ⚡H16 0 files match name_pattern=\"*.kt\". Try omitting name_pattern, or use get_repo_outline to see file structure.",
    },
    {
      name: "empty find_references: H17",
      call: ["find_references", { symbol_name: "Gone" }, []],
      expected: "⚡H17 0 references to \"Gone\" — verify with search_symbols(query=\"Gone\") first; symbol may be misspelled, external, or only referenced in strings/comments (try search_text).",
    },
  ])("$name", ({ setup, call, expected }) => {
    setup?.();
    expect(buildResponseHint(...call)).toBe(expected);
  });

  // One-shot rules: repeating them on every later call is what made agents ignore H2 and H12.
  it("stops emitting H2 and H12 after the call that crossed the threshold", () => {
    for (const file_pattern of ["a", "b", "c"]) {
      trackSequentialCalls("search_text");
      buildResponseHint("search_text", { query: "plain", file_pattern }, rows(1));
    }
    trackSequentialCalls("search_text");
    expect(buildResponseHint("search_text", { query: "plain", file_pattern: "d" }, rows(1))).toBeNull();
  });

  // The shared daemon serves many sessions: agent B was told to stop repeating what agent A had done.
  it("counts each caller's calls separately", () => {
    const as = <T>(cwd: string, fn: () => T): T => runWithRequestContext({ cwd }, fn);
    as("/a", () => repeat("list_repos", 2));
    as("/b", () => repeat("list_repos", 1));

    expect(as("/b", () => buildResponseHint("list_repos", {}, rows(1)))).toBeNull();
    expect(as("/a", () => buildResponseHint("list_repos", {}, rows(1)))).toBe("⚡H3(2)");
  });

  // The flag used to be set before the hint was built, so H10 never reached an agent.
  it("delivers H10 in the response of the 50th call, once", async () => {
    const call = async (n: number): Promise<string> =>
      (await wrapTool("index_status", { repo: "local/x", n }, async () => "ok")()).content[0]!.text;
    for (let n = 1; n < 50; n++) expect(await call(n)).not.toContain("H10");
    expect(await call(50)).toContain("⚡H10");
    expect(await call(51)).not.toContain("H10");
  });
});
