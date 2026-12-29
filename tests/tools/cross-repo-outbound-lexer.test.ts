import { describe, expect, it } from "vitest";
import { findOutboundCalls } from "../../src/tools/cross-repo-outbound-lexer.js";
import { extractOutboundCalls } from "../../src/tools/cross-repo-outbound-calls.js";

describe("findOutboundCalls lexer states", () => {
  it.each([
    ["single-quoted string", `const text = 'fetch("/hidden")';`, 0],
    ["template text", "const text = `fetch('/hidden')`;", 0],
    ["regex character class", String.raw`const re = /[\\/]/g; fetch("/visible");`, 1],
    ["division expression", `const ratio = total / count; fetch("/visible");`, 1],
  ])("handles %s", (_name, source, count) => {
    expect(findOutboundCalls(source)).toHaveLength(count);
  });

  it("returns from nested template interpolation before detecting a real call", () => {
    const source = "const text = `x ${fn({ nested: { value: '}' } })} fetch('/hidden')`;\nfetch('/visible');";
    expect(findOutboundCalls(source)).toEqual([
      expect.objectContaining({ callee: "fetch", line: 2, urlLiteral: { kind: "string", raw: "/visible" } }),
    ]);
  });

  it("preserves line accounting through escaped string newlines", () => {
    const source = "const text = 'hidden\\\nfetch(\"/still-hidden\")';\nfetch('/visible');";
    expect(findOutboundCalls(source)).toEqual([
      expect.objectContaining({ line: 3, urlLiteral: { kind: "string", raw: "/visible" } }),
    ]);
  });

  it("counts newlines skipped before a URL literal", () => {
    const source = "fetch(\n  '/first'\n);\nfetch('/second');";
    expect(findOutboundCalls(source).map((call) => call.line)).toEqual([1, 4]);
  });

  it("does not detect call-looking text inside a regex after return", () => {
    const source = `function pattern() { return /fetch\\(\"https:\\/\\/hidden\"\\)/; }\nfetch('/visible');`;
    expect(findOutboundCalls(source)).toEqual([
      expect.objectContaining({ line: 2, urlLiteral: { kind: "string", raw: "/visible" } }),
    ]);
  });

  it("reads nested templates and regex braces inside URL interpolation", () => {
    const source = "fetch(`${`inner-${value}`}/${/}/.source}/x`);\nfetch('/after');";
    expect(findOutboundCalls(source)).toEqual([
      expect.objectContaining({ line: 1, urlLiteral: { kind: "template", raw: "${`inner-${value}`}/${/}/.source}/x" } }),
      expect.objectContaining({ line: 2, urlLiteral: { kind: "string", raw: "/after" } }),
    ]);
  });

  it("ignores braces and slashes in nested template text when extracting a URL path", () => {
    const source = "fetch(`${`https://example.com}/decoy/${id}`}/api/users`, { method: 'POST' });\nfetch('/after');";
    expect(extractOutboundCalls(source, "client.ts")).toMatchObject([
      { url_prefix: "/api/users", partial: true, method: "POST", line: 1 },
      { url_prefix: "/after", partial: false, method: "GET", line: 2 },
    ]);
  });

  it.each([
    ["block comment", "origin /* ` */"],
    ["regex literal", "/`/.source"],
  ])("does not mistake a backtick inside an interpolation %s for a template", (_kind, expression) => {
    const source = "fetch(`${" + expression + "}/api/users`, { method: 'POST' });\nfetch('/after');";
    expect(extractOutboundCalls(source, "client.ts")).toMatchObject([
      { url_prefix: "/api/users", method: "POST" },
      { url_prefix: "/after", method: "GET" },
    ]);
  });

  it.each(["total!", "index++", "index--", "`inner-${index}`"])(
    "keeps division after %s inside the interpolation",
    (operand) => {
      const source = "fetch(`${" + operand + " / 2}/api/users`, { method: 'POST' });\nfetch('/after');";
      expect(extractOutboundCalls(source, "client.ts")).toMatchObject([
        { url_prefix: "/api/users", method: "POST", line: 1 },
        { url_prefix: "/after", method: "GET", line: 2 },
      ]);
    },
  );
});

describe("extractOutboundCalls argument list", () => {
  // The verb is read from the options only, so a wrong closing parenthesis reports GET.
  it.each([
    ["a regex closing paren", String.raw`fetch("/a", { body: s.replace(/\)/g, ""), method: "POST" });`],
    ["a division after a string", `fetch("/a", { n: "10" / 2, method: "POST" });`],
    ["a division after a postfix increment", `fetch("/a", { n: i++ / 2, method: "POST" });`],
    ["a nested call without arguments", `fetch("/a", { signal: ky(), method: "POST" });`],
    ["a nested call opening with a parenthesis", `fetch("/a", { signal: fetch((await u()).href), method: "POST" });`],
    ["a nested call with a non-literal URL", `fetch("/a", { signal: fetch(url), method: "POST" });`],
  ])("finds the method past %s", (_name, source) => {
    expect(extractOutboundCalls(source, "c.ts")).toMatchObject([{ url_prefix: "/a", method: "POST" }]);
  });

  // Rescanning to end-of-file per call made this quadratic: 8k calls took 6.7 s.
  it("stays linear when a regex in the arguments has an unbalanced paren", () => {
    const source = String.raw`fetch("/a",{v:s.replace(/\(/g,"")});`.repeat(20_000);
    const started = performance.now();
    expect(extractOutboundCalls(source, "min.js")).toHaveLength(20_000);
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 120_000);

  it.each([
    [`ky("/a", { method: "put" })`, "PUT"],
    [`ky.delete("/a")`, "DELETE"],
    [`ky ("/a")`, "GET"],
  ])("detects %s", (source, method) => {
    expect(extractOutboundCalls(source, "c.ts")).toMatchObject([{ url_prefix: "/a", method }]);
  });

  it.each([`store.ky("/a");`, `store.\n  ky("/a");`])("does not read another object's ky() method as the HTTP client", (source) => {
    expect(extractOutboundCalls(source, "c.ts")).toEqual([]);
  });

  it.each([
    [`fetch("https://api.example.com?next=/admin")`, "/", false],
    [`fetch("https://api.example.com#/route")`, "/", false],
    ["fetch(`https://api.example.com?next=/admin/${id}`)", "/", false],
    ["fetch(`${base}?next=/admin`)", "", true],
    ["fetch(`https://${host}?next=/admin`)", "", true],
  ])("does not take a slash in the query of a pathless URL as the path: %s", (source, url_prefix, partial) => {
    expect(extractOutboundCalls(source, "c.ts")).toMatchObject([{ url_prefix, partial }]);
  });
});
