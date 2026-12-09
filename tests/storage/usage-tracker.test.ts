import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildArgsSummary, extractResultChunks, classifyError } from "../../src/storage/usage-tracker.js";

describe("buildArgsSummary", () => {
  describe("search_text field schema", () => {
    it("captures ranked flag (regression: telemetry blindspot)", () => {
      const s = buildArgsSummary("search_text", { query: "FooBar", ranked: true });
      expect(s["ranked"]).toBe(true);
    });

    it("captures explicit ranked=false", () => {
      const s = buildArgsSummary("search_text", { query: "FooBar", ranked: false });
      expect(s["ranked"]).toBe(false);
    });

    it("captures compact flag", () => {
      const s = buildArgsSummary("search_text", { query: "foo", compact: true });
      expect(s["compact"]).toBe(true);
    });

    it("omits ranked when not passed (so absent != false in logs)", () => {
      const s = buildArgsSummary("search_text", { query: "foo" });
      expect("ranked" in s).toBe(false);
      expect("compact" in s).toBe(false);
    });

    it("preserves all existing search_text fields alongside ranked/compact", () => {
      const s = buildArgsSummary("search_text", {
        query: "foo",
        regex: true,
        context_lines: 2,
        file_pattern: "*.ts",
        max_results: 10,
        group_by_file: true,
        auto_group: false,
        ranked: true,
        compact: false,
      });
      expect(s["query"]).toBe("foo");
      expect(s["regex"]).toBe(true);
      expect(s["context_lines"]).toBe(2);
      expect(s["file_pattern"]).toBe("*.ts");
      expect(s["max_results"]).toBe(10);
      expect(s["group_by_file"]).toBe(true);
      expect(s["auto_group"]).toBe(false);
      expect(s["ranked"]).toBe(true);
      expect(s["compact"]).toBe(false);
    });
  });
  describe("describe_tools names (regression: previously logged {})", () => {
    it("captures the requested tool names and count", () => {
      const s = buildArgsSummary("describe_tools", { names: ["find_dead_code", "rename_symbol"] });
      expect(s["names"]).toEqual(["find_dead_code", "rename_symbol"]);
      expect(s["name_count"]).toBe(2);
    });

    it("captures the reveal flag when present", () => {
      const s = buildArgsSummary("describe_tools", { names: ["find_dead_code"], reveal: true });
      expect(s["reveal"]).toBe(true);
    });

    it("caps names at 30 but keeps the full count", () => {
      const names = Array.from({ length: 50 }, (_, i) => `tool_${i}`);
      const s = buildArgsSummary("describe_tools", { names });
      expect((s["names"] as string[]).length).toBe(30);
      expect(s["name_count"]).toBe(50);
    });

    it("drops non-string entries defensively", () => {
      const s = buildArgsSummary("describe_tools", { names: ["ok", 123, null, "fine"] });
      expect(s["names"]).toEqual(["ok", "fine"]);
    });
  });
});

describe("extractResultChunks", () => {
  it("counts array results", () => {
    expect(extractResultChunks([1, 2, 3])).toBe(3);
  });

  it("counts non-empty lines of formatted-string results", () => {
    const formatted = "src/a.ts:10 function alpha\nsrc/b.ts:20 class Beta\n\nsrc/c.ts:5 type Gamma";
    expect(extractResultChunks(formatted)).toBe(3);
  });

  it("returns 0 for empty strings", () => {
    expect(extractResultChunks("")).toBe(0);
    expect(extractResultChunks("   \n  ")).toBe(0);
  });

  it("returns 0 for common no-result markers", () => {
    expect(extractResultChunks("(no results)")).toBe(0);
    expect(extractResultChunks("No matches.")).toBe(0);
    expect(extractResultChunks("no symbols found for query")).toBe(0);
  });

  it("still handles object results under common keys", () => {
    expect(extractResultChunks({ results: [1, 2] })).toBe(2);
    expect(extractResultChunks({ matches: [] })).toBe(0);
  });

  // find_references' batch path keys `references` by symbol name instead of returning an array.
  // The Array.isArray branch missed that shape and the whole call fell through to 0, so the
  // busiest path of a high-traffic tool logged "found nothing" on every call — and
  // empty_result_rate, which is derived from this number and shipped in the L1 payload, carried
  // the fiction outward. Counting zero for a result that is merely shaped differently is worse
  // than not measuring it, because nothing about the number says it is unmeasured.
  it("counts find_references' batch shape (references keyed by symbol name)", () => {
    expect(
      extractResultChunks({
        references: { alpha: [1, 2, 3], beta: [4] },
        scan_coverage: { status: "unknown" },
      }),
    ).toBe(4);
  });

  it("still reports 0 when a batch scan genuinely found nothing", () => {
    // The distinction the old code destroyed: a real miss and an unrecognised shape must not
    // produce the same number.
    expect(extractResultChunks({ references: {}, scan_coverage: { status: "complete" } })).toBe(0);
    expect(extractResultChunks({ references: { alpha: [], beta: [] } })).toBe(0);
  });

  it("keeps the array shape working for the single-symbol path", () => {
    expect(extractResultChunks({ references: [1, 2, 3] })).toBe(3);
  });
});

// `error: true` said a call failed and nothing else, so every past investigation had to
// reconstruct the cause from `repo`, `args_summary` and `elapsed_ms` — none of which name it. The
// class is stored; the MESSAGE is not, because it carries absolute paths, repo names and symbol
// names, and this file sits next to a telemetry uploader.
describe("classifyError", () => {
  it.each([
    ["ENOENT: no such file or directory, stat '/a/b.ts'", "file_missing"],
    ['No indexed repo contains "/tmp/x.ts". Run index_folder first.', "path_outside_repos"],
    ['Plan "plan_7" not found', "plan_not_found"],
    ['Symbol "useThing" not found in repository "local/x"', "symbol_not_found"],
    ['Repository "local/x" not found. Index it first with index_folder.', "repo_not_indexed"],
    ["Git diff failed: unknown revision or path not in the working tree", "git_failed"],
    ['Failed to parse "src/a.ts"', "parse_failed"],
    ["The operation was aborted due to timeout", "timeout"],
    ["symbol_name or symbol_names is required", "invalid_args"],
    ['Cannot resolve relative path "src/a.ts": this connection carries no working directory', "missing_request_cwd"],
    ["CodeSift daemon does not know your working directory. Add `?cwd=<absolute project path>` to the MCP server URL", "missing_request_cwd"],
    ['CodeSift is busy: heap is at 95%. "local/repo" is not resident, so this call would have to read it from disk.', "daemon_overloaded"],
    ["Regex pattern rejected: potential catastrophic backtracking (ReDoS)", "invalid_args"],
    ["Invalid regex pattern: Invalid regular expression: /timed out(/: Unterminated group", "invalid_args"],
    ["index child for /repo killed after 300000 ms without a result", "timeout"],
    ["index child for /repo exited (SIGKILL) without a result — last stderr: Invalid argument", "worker_failed"],
    ["index child for /repo exited (SIGKILL) without a result — last stderr: index child for /child killed after 300000 ms without a result", "worker_failed"],
    ["Regex search worker exited before replying (1)", "worker_failed"],
    ["index storage at /tmp/index.db is unreadable (SQLITE_BUSY): database is locked", "storage_busy"],
    ["index storage at /tmp/new\nline/index.db is unreadable (SQLITE_LOCKED_SHAREDCACHE): database table is locked", "storage_busy"],
    ["index storage at /tmp/index.db is unreadable (EACCES): permission denied", "permission_denied"],
    ["database is locked", "storage_busy"],
    ["SQLITE_CORRUPT: database disk image is malformed", "storage_failed"],
    ['[codesift] index for local/repo is unreadable (SQLITE_CORRUPT): database disk image is malformed. Retry if the code is SQLITE_BUSY; otherwise run index_folder to rebuild.', "storage_failed"],
    ["EACCES: permission denied, open '/tmp/registry.json'", "permission_denied"],
    ["something nobody has seen before", "other"],
  ])("classifies %j", (message, expected) => {
    expect(classifyError(message)).toBe(expected);
  });

  it("keeps the specific 'not found' faults apart from the generic one", () => {
    // Three different failures all say "not found" and each needs a different fix: index the repo,
    // index a different root, or stop asking for a symbol that is not there. Collapsing them is
    // how the log became undiagnosable in the first place.
    expect(classifyError('Symbol "x" not found in repository "r"')).toBe("symbol_not_found");
    expect(classifyError('Plan "p" not found')).toBe("plan_not_found");
    expect(classifyError('Repository "r" not found. Run index_folder first.')).toBe("repo_not_indexed");
  });

  it("never returns the message itself", () => {
    const secretish = 'Failed to parse "/Users/someone/private/thing.ts"';
    const cls = classifyError(secretish);
    expect(secretish).not.toContain(cls);
    expect(cls).toBe("parse_failed");
  });
});

// "210 index_file errors in tgm-survey-platform" meant *sessions whose cwd was that repo*, not
// *files of that repo* — the handler takes only `path` and ignores the injected `repo`. Reading it
// the obvious way sends the investigation at the wrong tree, and `args_summary` named neither the
// file nor its repo.
describe("index_file telemetry names the file, not the session's directory", () => {
  it("summarises the path it was actually given", () => {
    const s = buildArgsSummary("index_file", { path: "/repo/src/a.ts", repo: "local/elsewhere" });
    expect(s["path"]).toBe("/repo/src/a.ts");
  });

  it("does not invent a path when none was passed", () => {
    expect("path" in buildArgsSummary("index_file", {})).toBe(false);
  });
});

// The local log carried no version at all — 3,196 entries over 7 days, every one of them
// unsliceable by the dimension the standing rule for reading this telemetry requires ("slice by
// version AND day, or you chase closed bugs"). Written entries must name the build that produced
// them; the hook writer in src/cli/hooks/wiki.ts is covered by its own test.
describe("written entries carry the producing version", () => {
  it("stamps codesift_ver, host and machine on a tracked tool call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-ver-"));
    const prevDataDir = process.env.CODESIFT_DATA_DIR;
    process.env.CODESIFT_DATA_DIR = dir;
    try {
      // Fresh module instance so HOST/MACHINE/VERSION are captured against this data dir.
      vi.resetModules();
      const mod = await import("../../src/storage/usage-tracker.js");
      mod.trackToolCall("search_text", { query: "x" }, "result", null, 12);
      // trackToolCall is fire-and-forget; let the append settle.
      await vi.waitFor(() => {
        const raw = readFileSync(join(dir, "usage.jsonl"), "utf-8").trim();
        expect(raw.length).toBeGreaterThan(0);
      });
      const entry = JSON.parse(
        readFileSync(join(dir, "usage.jsonl"), "utf-8").trim().split("\n")[0]!,
      ) as Record<string, unknown>;
      expect(entry.tool).toBe("search_text");
      expect(entry.codesift_ver).toMatch(/^\d+\.\d+\.\d+/);
      expect(typeof entry.host).toBe("string");
      expect(typeof entry.machine).toBe("string");
    } finally {
      if (prevDataDir === undefined) delete process.env.CODESIFT_DATA_DIR;
      else process.env.CODESIFT_DATA_DIR = prevDataDir;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// `empty_result_rate` derives from result_chunks === 0, so a shape the extractor does not know reads
// as "the tool found nothing". Measured 2026-09-23 over 14 days: index_file 792 calls, index_folder
// 570, describe_tools 144 — ALL of them logged 100% empty. index_* cannot be empty at all, and the
// describe_tools rows carried a median of 1,760 result tokens. Same class as the find_references
// batch miss already fixed above.
describe("extractResultChunks — shapes that read as false empties", () => {
  it("counts the tools described (describe_tools / discover_tools)", () => {
    expect(extractResultChunks({ tools: [{ name: "find_dead_code" }, { name: "rename_symbol" }] })).toBe(2);
  });

  it("counts the files an index_folder walked", () => {
    expect(extractResultChunks({ repo: "local/x", root: "/r", file_count: 1885, symbol_count: 31374 })).toBe(1885);
  });

  it("counts one indexed file as one item, not zero", () => {
    expect(extractResultChunks({ repo: "local/x", file: "/r/src/a.ts", symbol_count: 12 })).toBe(1);
  });

  it("keeps counting a genuinely empty index_folder as 0 — the rate must stay usable", () => {
    expect(extractResultChunks({ repo: "local/x", root: "/r", file_count: 0, symbol_count: 0 })).toBe(0);
  });

  it("does not disturb the search shapes it already handled", () => {
    expect(extractResultChunks({ matches: [1, 2, 3] })).toBe(3);
    expect(extractResultChunks({ symbols: [] })).toBe(0);
  });
});
