/**
 * Install the parser grammars in scripts/wasm-grammars.json. The digests cover
 * the exact bytes shipped in 0.26.16. Bump native grammar versions and verify
 * extractor parity when updating the manifest (ADR-006).
 *
 * npm run download-wasm [-- --force]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

interface Grammar {
  pkg: string;
  files: Record<string, string>;
}

function matches(file: string, digest: string): boolean {
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() === true
    && createHash("sha256").update(readFileSync(file)).digest("hex") === digest;
}

function replaceGrammars(target: string, verified: Map<string, string>): void {
  mkdirSync(target, { recursive: true });
  // Rename regular files into place. Copying over a symlink would write through it.
  const staging = mkdtempSync(join(target, ".wasm-"));
  try {
    for (const [name, source] of verified) {
      const staged = join(staging, name);
      copyFileSync(source, staged);
      renameSync(staged, join(target, name));
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function install(prefix: string, packages: string[]): void {
  // The npm packages ship prebuilt WASM. Their native build scripts and peer
  // requirements for the Node binding are unrelated to these files.
  const args = [
    "install", "--prefix", prefix, "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund", ...packages,
  ];
  const npm = process.env["npm_execpath"];
  if (npm) {
    execFileSync(process.execPath, [npm, ...args], { timeout: 120_000, stdio: "inherit" });
  } else {
    execFileSync("npm", args, { timeout: 120_000, stdio: "inherit", shell: process.platform === "win32" });
  }
}

export function ensureGrammars(
  target: string,
  grammars: Grammar[],
  fetchPackages = install,
  force = false,
): void {
  const needed = grammars.filter(({ files }) =>
    force || Object.entries(files).some(([name, hash]) => !matches(join(target, name), hash)),
  );
  if (needed.length === 0) return;

  const prefix = mkdtempSync(join(tmpdir(), "tree-sitter-wasm-"));
  try {
    fetchPackages(prefix, needed.map(({ pkg }) => pkg));
    const verified = new Map<string, string>();
    for (const { pkg, files } of needed) {
      // npm installs @scope/name@version under @scope/name.
      const dir = join(prefix, "node_modules", pkg.slice(0, pkg.lastIndexOf("@")));
      for (const [name, hash] of Object.entries(files)) {
        const source = join(dir, name);
        if (!matches(source, hash)) throw new Error(`Missing or incorrect ${name} from ${pkg}`);
        verified.set(name, source);
      }
    }
    // A bad download must not replace any known-good file on --force.
    replaceGrammars(target, verified);
  } finally {
    rmSync(prefix, { recursive: true, force: true });
  }
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === script) {
  const manifest = JSON.parse(readFileSync(join(dirname(script), "wasm-grammars.json"), "utf8")) as Grammar[];
  const target = join(dirname(script), "..", "src", "parser", "languages");
  ensureGrammars(target, manifest, install, process.argv.includes("--force"));
  console.log(`Verified ${manifest.reduce((total, grammar) => total + Object.keys(grammar.files).length, 0)} WASM grammars`);
}
