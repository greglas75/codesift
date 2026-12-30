import { spawnSync } from "node:child_process";
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { copyVerifiedGrammars } from "../../scripts/download-wasm.js";

const languages = resolve("src/parser/languages");
const file = "tree-sitter-json.wasm";
const loader = pathToFileURL(resolve("node_modules/tsx/dist/loader.mjs")).href;
let root: string;
let cache: string;
let download: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codesift-wasm-"));
  mkdirSync(join(root, "scripts"));
  copyFileSync("scripts/download-wasm.ts", join(root, "scripts/download-wasm.ts"));
  cpSync(languages, join(root, "src/parser/languages"), { recursive: true });
  cache = join(root, "src/parser/languages", file);
  mkdirSync(join(root, "packages/tree-sitter-json"), { recursive: true });
  download = join(root, "packages/tree-sitter-json", file);

  // Simulate the registry offline. Only the pinned JSON package is available.
  writeFileSync(join(root, "npm.cjs"), `
    const { cpSync } = require("node:fs");
    const { join } = require("node:path");
    const args = process.argv.slice(2);
    if (!args.includes("--ignore-scripts")) process.exit(2);
    const dir = args.includes("--prefix") ? args[args.indexOf("--prefix") + 1] : process.cwd();
    cpSync(join(__dirname, "packages"), join(dir, "node_modules"), { recursive: true });
  `);
  writeFileSync(join(root, "npm"), '#!/usr/bin/env node\nrequire("./npm.cjs");\n', { mode: 0o755 });
  writeFileSync(join(root, "npm.cmd"), '@node "%~dp0npm.cjs" %*\r\n');
});

afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function run(...args: string[]) {
  return spawnSync(process.execPath, ["--import", loader, "scripts/download-wasm.ts", ...args], {
    cwd: root,
    env: { ...process.env, PATH: root + delimiter + process.env.PATH, npm_config_offline: "true" },
    encoding: "utf-8",
    timeout: 10_000,
  });
}

it("repairs a tampered cache hit from the pinned package even when every file exists", () => {
  copyFileSync(join(languages, file), download);
  writeFileSync(cache, "stale");
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(cache).equals(readFileSync(download))).toBe(true);
});

it("fails closed without retaining corrupt bytes from either the cache or the download", () => {
  writeFileSync(cache, "stale");
  writeFileSync(download, "damaged");
  const result = run();
  expect(result.status).toBe(1);
  expect(existsSync(cache)).toBe(false);
  expect(result.stderr).toContain(file);
});

it("rejects a missing grammar even if an unrelated dependency has a file of the same name", () => {
  rmSync(cache);
  mkdirSync(join(root, "packages/unrelated"));
  copyFileSync(join(languages, file), join(root, "packages/unrelated", file));
  const result = run();
  expect(result.status).toBe(1);
  expect(existsSync(cache)).toBe(false);
  expect(result.stderr).toContain(file);
});

it("uses a verified cache offline but preserves it when a forced refresh fails", () => {
  expect(run().status).toBe(0);
  expect(run("--force").status).toBe(1);
  expect(readFileSync(cache).equals(readFileSync(join(languages, file)))).toBe(true);
});

it("refuses to include an unpinned cached grammar without deleting it", () => {
  const extra = join(root, "src/parser/languages/tree-sitter-extra.wasm");
  writeFileSync(extra, "local");
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("tree-sitter-extra.wasm");
  expect(readFileSync(extra, "utf8")).toBe("local");
});

it("blocks a cache replacement between download and build before writing any grammar", () => {
  const out = join(root, "dist/parser/languages");
  writeFileSync(cache, "changed after download");
  expect(() => copyVerifiedGrammars(join(root, "src/parser/languages"), out)).toThrow(/SHA-256.*tree-sitter-json/);
  expect(existsSync(join(out, "tree-sitter-typescript.wasm"))).toBe(false);
});

it("keeps unrelated files out of the npm artifact even when the cache is restored wholesale", () => {
  const source = join(root, "src/parser/languages");
  const out = join(root, "dist/parser/languages");
  writeFileSync(join(source, "extra.js"), "unrelated");
  copyVerifiedGrammars(source, out);
  expect(readFileSync(join(out, file)).equals(readFileSync(cache))).toBe(true);
  expect(existsSync(join(out, "extra.js"))).toBe(false);
});
