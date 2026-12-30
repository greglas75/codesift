/**
 * npm run download-wasm [-- --force]
 *
 * Keep the pins and SHA-256 digests here: CI keys its grammar cache on this
 * script. Update the Rust pins in crates/codesift-core/Cargo.toml together
 * with these files so the two extractors keep building the same trees.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const targetDir = fileURLToPath(new URL("../src/parser/languages", import.meta.url));

type PinnedPackage = `${string}@${number}.${number}.${number}`;

interface Grammar {
  pkg: PinnedPackage | `@${PinnedPackage}`;
  files: Readonly<Record<string, string>>;
}

// Matches the grammar bytes shipped in codesift-mcp@0.26.16.
const GRAMMARS: readonly Grammar[] = [
  {
    pkg: "tree-sitter-typescript@0.23.2",
    files: {
      "tree-sitter-tsx.wasm": "79e5da75ea62855a0cd67177685f0164eac87d5f630b3cbe1e0a099751ad30f8",
      "tree-sitter-typescript.wasm": "778025db5a8be0e70f8ccc3671e486dfeddd048c25d9e8a70c26de2e1bf6f97d",
    },
  },
  {
    pkg: "tree-sitter-javascript@0.23.1",
    files: {
      "tree-sitter-javascript.wasm": "4a378293fe7853cbee2836023be072dafa0e53b3b5edb245920838ca834ed121",
    },
  },
  {
    pkg: "tree-sitter-python@0.23.6",
    files: {
      "tree-sitter-python.wasm": "8c93692fb368e288a5824cee55773c9b3602804f513bda48c97661e52e9c2da2",
    },
  },
  {
    pkg: "tree-sitter-go@0.25.0",
    files: {
      "tree-sitter-go.wasm": "9504573f352b20be7f2f1911754d710622aedc15afff16d5ed8fb5645681aee7",
    },
  },
  {
    pkg: "tree-sitter-rust@0.24.0",
    files: {
      "tree-sitter-rust.wasm": "f65f354215611fd94ad34134b3427eb3d58cbb745df7b6509ba722184db73d57",
    },
  },
  {
    pkg: "tree-sitter-java@0.23.5",
    files: {
      "tree-sitter-java.wasm": "4fdeac4ca6ca089f06c6f7e562abcac1733cd465728cc7031ebb73c2019122c4",
    },
  },
  {
    pkg: "tree-sitter-ruby@0.23.1",
    files: {
      "tree-sitter-ruby.wasm": "09a96427d7c72f0613ed470cd9812223fc4a91d6a9c025c0235cc6bd59ff96f4",
    },
  },
  {
    pkg: "tree-sitter-php@0.23.12",
    files: {
      "tree-sitter-php.wasm": "8d8b317908c04064204afc1d3b0ff6e90be4360bb30dd421b2e5aa683da49684",
      "tree-sitter-php_only.wasm": "83becd3933b9c35941a1d70f879b4282800e05b57a3802d6928d17f59b2fc537",
    },
  },
  {
    pkg: "tree-sitter-css@0.25.0",
    files: {
      "tree-sitter-css.wasm": "8a23977fe271357cce6f254ef88c9bebf3854602d8046605aef6a45c02135c59",
    },
  },
  {
    pkg: "tree-sitter-json@0.24.8",
    files: {
      "tree-sitter-json.wasm": "d2119fb98d5912719b13f9458574f8608d2d29dfbe45f6be1f860ea1fe2a2405",
    },
  },
  {
    pkg: "@tree-sitter-grammars/tree-sitter-kotlin@1.1.0",
    files: {
      "tree-sitter-kotlin.wasm": "7009d69453bc8735e438b2818a633efb21c88f99782769abba60dffedfab73f7",
    },
  },
];

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function needsDownload(grammar: Grammar): boolean {
  let missing = false;
  for (const [name, expected] of Object.entries(grammar.files)) {
    const path = join(targetDir, name);
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry && !entry.isFile()) throw new Error(`Expected a regular grammar file: ${name}`);
    if (entry && sha256(readFileSync(path)) === expected) continue;
    // A failed refresh must not leave a corrupt file for a later build to copy.
    if (entry) unlinkSync(path);
    missing = true;
  }
  return missing;
}

function installGrammars(workDir: string, packages: readonly Grammar[]): void {
  // npm's native builds are unnecessary. Use only the prebuilt WASMs from
  // the named packages, never a same-named file found in a dependency.
  execFileSync("npm", [
    "install", "--prefix", ".", "--ignore-scripts", "--no-audit", "--no-fund", "--no-save",
    ...packages.map(({ pkg }) => pkg),
  ], { cwd: workDir, stdio: "ignore", timeout: 120_000, shell: process.platform === "win32" });
}

function stageGrammars(
  packages: readonly Grammar[],
  locate: (pkg: string) => string,
  destination: string,
): void {
  mkdirSync(destination, { recursive: true });
  if (!lstatSync(destination).isDirectory()) throw new Error(`Invalid grammar directory: ${destination}`);
  const stage = mkdtempSync(join(dirname(destination), ".wasm-stage-"));
  try {
    for (const { pkg, files } of packages) {
      for (const [name, expected] of Object.entries(files)) {
        const path = join(locate(pkg), name);
        if (!lstatSync(path).isFile()) throw new Error(`Expected a regular grammar file: ${name}`);
        const bytes = readFileSync(path);
        if (sha256(bytes) !== expected) throw new Error(`SHA-256 mismatch for ${pkg}/${name}`);
        writeFileSync(join(stage, name), bytes);
      }
    }
    // Validate the entire batch before replacing any known-good cache entry.
    for (const name of readdirSync(stage)) renameSync(join(stage, name), join(destination, name));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

// A build may run separately from the download, including with a restored cache.
export function copyVerifiedGrammars(source: string, destination: string): void {
  if (!lstatSync(source).isDirectory()) throw new Error(`Invalid grammar source: ${source}`);
  stageGrammars(GRAMMARS, () => source, destination);
}

function main(): void {
  mkdirSync(targetDir, { recursive: true });
  if (!lstatSync(targetDir).isDirectory()) throw new Error(`Invalid grammar directory: ${targetDir}`);
  const allowed = new Set(GRAMMARS.flatMap(({ files }) => Object.keys(files)));
  for (const name of readdirSync(targetDir)) {
    if (name.toLowerCase().endsWith(".wasm") && !allowed.has(name)) {
      throw new Error(`Unexpected grammar in cache: ${name}. Move it out of ${targetDir} before building.`);
    }
  }
  const force = process.argv.includes("--force");
  const packages = GRAMMARS.filter((grammar) => needsDownload(grammar) || force);
  if (packages.length === 0) {
    console.log("All cached WASM grammars verified.");
    return;
  }

  const workDir = mkdtempSync(join(tmpdir(), "tree-sitter-wasm-"));
  try {
    console.log(`Downloading ${packages.map(({ pkg }) => pkg).join(", ")}`);
    installGrammars(workDir, packages);
    stageGrammars(packages, (pkg) => join(workDir, "node_modules", pkg.slice(0, pkg.lastIndexOf("@"))), targetDir);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
  console.log("All grammars ready.");
}

// Node 20 lacks import.meta.main. argv may name a link to this script.
if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (err: unknown) {
    console.error("WASM download failed:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
