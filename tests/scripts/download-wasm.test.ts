import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ensureGrammars } from "../../scripts/download-wasm.js";

const grammar = {
  pkg: "@scope/grammar@1.2.3",
  files: { "example.wasm": createHash("sha256").update("expected").digest("hex") },
};

let target: string;
beforeEach(() => { target = mkdtempSync(join(tmpdir(), "cs-grammar-")); });
afterEach(() => { rmSync(target, { recursive: true, force: true }); });

function install(contents: string) {
  return (prefix: string) => {
    const dir = join(prefix, "node_modules", "@scope", "grammar");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "example.wasm"), contents);
  };
}

it("repairs a corrupt cached grammar instead of reusing an existing file blindly", () => {
  writeFileSync(join(target, "example.wasm"), "damaged");
  ensureGrammars(target, [grammar], install("expected"));
  expect(readFileSync(join(target, "example.wasm"), "utf8")).toBe("expected");
});

it("can restore a valid cache offline without consulting npm", () => {
  writeFileSync(join(target, "example.wasm"), "expected");
  ensureGrammars(target, [grammar], () => { throw new Error("offline"); });
  expect(readFileSync(join(target, "example.wasm"), "utf8")).toBe("expected");
});

it("rejects a mismatched download without replacing a known-good grammar on a forced refresh", () => {
  writeFileSync(join(target, "example.wasm"), "expected");
  expect(() => ensureGrammars(target, [grammar], install("wrong"), true)).toThrow(/example\.wasm/);
  expect(readFileSync(join(target, "example.wasm"), "utf8")).toBe("expected");
});

it.skipIf(process.platform === "win32")("replaces a linked grammar so the packed distribution cannot lose its target", () => {
  const original = join(target, "outside");
  const cached = join(target, "example.wasm");
  writeFileSync(original, "expected");
  symlinkSync(original, cached);
  ensureGrammars(target, [grammar], install("expected"));
  rmSync(original);
  expect(lstatSync(cached).isFile()).toBe(true);
  expect(readFileSync(cached, "utf8")).toBe("expected");
});

it.skipIf(process.platform === "win32")("verifies the offline cache when the CLI is invoked through a symlink", () => {
  const scripts = join(target, "scripts");
  const cache = join(target, "src", "parser", "languages");
  mkdirSync(scripts);
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(target, "package.json"), '{"type":"module"}');
  writeFileSync(join(cache, "example.wasm"), "expected");
  writeFileSync(join(scripts, "wasm-grammars.json"), JSON.stringify([grammar]));
  copyFileSync("scripts/download-wasm.ts", join(scripts, "download-wasm.ts"));
  const link = join(target, "linked.ts");
  symlinkSync(join(scripts, "download-wasm.ts"), link);
  const output = execFileSync(process.execPath, ["--import", "tsx", link], {
    encoding: "utf8", env: { npm_execpath: join(target, "offline") }, timeout: 10_000,
  });
  expect(output).toContain("Verified 1 WASM");
});
