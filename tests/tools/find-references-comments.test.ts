import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { indexFolder } from "../../src/tools/index-tools.js";
import { TOOL_DEFINITION_MAP } from "../../src/register-tools/discovery.js";
import { isCommentOnlyReference } from "../../src/tools/symbol-reference-tools.js";

/**
 * find_references matches text, so a symbol named in prose comes back beside its real callers.
 * Measured over 8 symbols in this repo: 45 of 314 references (14%) were comment mentions, and 21
 * of 50 for one heavily-documented symbol. The tokens are the smaller half — the result is capped
 * at max_refs, so mentions CONSUME slots that callers would fill.
 */
describe("isCommentOnlyReference", () => {
  it("flags a line-comment mention", () => {
    expect(isCommentOnlyReference("  // flag set by wrapTool")).toBe(true);
  });

  it("flags a docblock body and its opener", () => {
    expect(isCommentOnlyReference("   * deep under `wrapTool` — repo resolution")).toBe(true);
    expect(isCommentOnlyReference("/** wrapTool does X */")).toBe(true);
  });

  it("flags a hash comment (python, shell, yaml)", () => {
    expect(isCommentOnlyReference("# calls wrapTool")).toBe(true);
  });

  // The filter REMOVES results, so every uncertain case must fall on the keep side.
  it("keeps a code line that merely ends in a comment", () => {
    expect(isCommentOnlyReference("  wrapTool(name, args); // see above")).toBe(false);
  });

  it("keeps ordinary code, including a string that looks like a comment", () => {
    expect(isCommentOnlyReference("const url = 'https://x/y';")).toBe(false);
    expect(isCommentOnlyReference("import { wrapTool } from './x';")).toBe(false);
  });

  // A block comment whose continuation lines carry no leading star reads as code. That is a known
  // false negative and the deliberate direction: a kept mention costs tokens, a dropped caller
  // costs the answer.
  it("keeps an unmarked block-comment continuation rather than guessing", () => {
    expect(isCommentOnlyReference("   wrapTool is described here")).toBe(false);
  });
});

describe("find_references lexical scan contract", () => {
  it("warns about ambiguous same-name and absent matches, and separates scan limits from display limits in both modes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cs-lexical-"));
    try {
      await writeFile(join(dir, "a.ts"), "// widget mention\nexport function widget() {}\nwidget();\n");
      await writeFile(join(dir, "b.ts"), "export function widget() {}\n");
      await writeFile(join(dir, "cap.ts"), `${"// capped mention\n".repeat(101)}export function capped() {}\n${"capped();\n".repeat(101)}// capped after collection\n`);
      const { repo } = await indexFolder(dir, { watch: false });
      const handler = TOOL_DEFINITION_MAP.get("find_references")!.handler;
      const single = String(await handler({ repo, symbol_name: "widget", max_refs: 2 }));
      const batch = await handler({ repo, symbol_names: ["widget", "absent"], max_refs: 2 });
      expect(single).toContain("lexical name matches");
      expect(single).toContain("unrelated symbols");
      expect(single).toContain("aliases");
      expect(single).toContain("intended declaration position");
      expect(single).toContain("scan_coverage: complete");
      expect(single).toContain("shown 2 of 3 collected");
      expect(single).not.toContain("// widget mention");
      expect(batch).toMatchObject({
        warning: expect.stringContaining("lexical name matches"),
        references: { widget: [expect.objectContaining({ context: expect.not.stringContaining("//") }), expect.anything()], absent: [] },
        scan_coverage: { status: "complete", files_scanned: 3 },
        shown_of_total: { widget: 3 },
        comments_hidden: { widget: 1 },
      });
      const all = await handler({ repo, symbol_names: ["widget"], include_comments: true, max_refs: 4 });
      expect(all).toMatchObject({ references: { widget: expect.arrayContaining([
        expect.objectContaining({ file: "a.ts", context: "// widget mention" }),
        expect.objectContaining({ file: "b.ts", context: "export function widget() {}" }),
      ]) } });
      expect(String(await handler({ repo, symbol_name: "widget", include_comments: true, max_refs: 4 }))).toContain("// widget mention");
      expect(String(await handler({ repo, symbol_name: "absent" }))).toContain("lexical name matches");
      const capped = await handler({ repo, symbol_names: ["capped"], file_pattern: "cap.ts", max_refs: 1 });
      expect(capped).toMatchObject({
        scan_coverage: { status: "partial", files_scanned: 1, files_in_scope: 1, capped_symbols: ["capped"] },
        shown_of_collected: { capped: 100 },
        comments_hidden: { capped: 102 },
      });
      expect(capped).not.toHaveProperty("shown_of_total");
      const cappedSingle = String(await handler({ repo, symbol_name: "capped", file_pattern: "cap.ts", max_refs: 1 }));
      expect(cappedSingle).toContain("scan_coverage: partial");
      expect(cappedSingle).toContain("shown 1 of 100 collected");
      expect(cappedSingle).toContain("collected counts are lower bounds");

      // A timeout is independent of a collection or display cap. Advance the scanner's clock
      // past its deadline without sleeping or depending on machine load.
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 31_000));
      try {
        const timedOut = await handler({ repo, symbol_names: ["widget"], file_pattern: "a.ts" });
        expect(timedOut).toMatchObject({
          references: { widget: [] },
          scan_coverage: { status: "partial", files_scanned: 0, detail: expect.stringContaining("scan exceeded") },
        });
        const timedOutSingle = String(await handler({ repo, symbol_name: "widget", file_pattern: "a.ts" }));
        expect(timedOutSingle).toContain("scan_coverage: partial");
        expect(timedOutSingle).toContain("scan exceeded");
      } finally {
        clock.mockRestore();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
