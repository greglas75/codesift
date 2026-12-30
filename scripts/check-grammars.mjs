import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const examples = {
  css: "a { color: red; }",
  go: "package main\nfunc main() {}\n",
  java: "class A { int a; }",
  javascript: "const a = 1;",
  json: '{"x": 1}',
  kotlin: "fun main() { println(42) }\n",
  php: "<?php function a() { return 1; }",
  php_only: "function a() { return 1; }",
  python: "def x():\n    return 1\n",
  ruby: "def x\n  1\nend\n",
  rust: "fn main() {}",
  tsx: "const A = () => <main/>",
  typescript: "export function packedNeedle(): number { return 42 }",
};

export function checkGrammarPaths(files) {
  const paths = files.map(({ path }) => path).filter((path) => path.endsWith(".wasm")).sort();
  const expected = Object.keys(examples).map((lang) => `dist/parser/languages/tree-sitter-${lang}.wasm`);
  assert.deepEqual(paths, expected.sort(), "Ship each expected WASM grammar once, under dist/parser/languages");
}

export async function checkGrammars(dist) {
  const { getParser } = await import(pathToFileURL(join(dist, "parser/parser-manager.js")));
  for (const [language, source] of Object.entries(examples)) {
    const parser = await getParser(language);
    assert.ok(parser, `Missing ${language} parser`);
    const tree = parser.parse(source);
    assert.ok(tree, `Cannot parse ${language} fixture`);
    try {
      assert.equal(tree.rootNode.hasError, false, `Failed to parse ${language} fixture`);
    } finally {
      tree.delete();
    }
  }
  console.log(`Packed grammars parsed ${Object.keys(examples).length} fixtures`);
}
