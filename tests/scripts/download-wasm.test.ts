import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
