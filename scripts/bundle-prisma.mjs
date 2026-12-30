import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

// npm ignores dependency overrides outside the root project. Ship just the
// parser built against the locked lodash-es, with its license inventory.
const entry = "src/tools/prisma-schema-tools.ts";
const { metafile } = await build({
  entryPoints: [entry],
  outfile: "dist/tools/prisma-schema-tools.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  mainFields: ["module", "main"],
  external: ["./index-tools.js"],
  keepNames: true,
  sourcemap: true,
  metafile: true,
  // lilconfig is CommonJS and still needs require for Node built-ins.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});

const inputs = new Set();
for (const file of Object.keys(metafile.inputs)) {
  if (file === entry) continue;
  const dir = file.match(/^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0];
  if (!dir) throw new Error(`Unexpected Prisma bundle input: ${file}`);
  inputs.add(dir);
}

const lock = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;
const inventory = [...inputs].sort().map((dir) => {
  const { name, version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  if (lock[dir]?.version !== version) throw new Error(`Run npm ci before bundling ${name}`);
  const files = readdirSync(dir).filter((file) => /^(licen[cs]e|notice)(\.\w+)?$/i.test(file));
  if (!files.length) throw new Error(`Missing license for ${name}`);
  const notices = files.sort().map((file) => readFileSync(join(dir, file), "utf8"));
  return { name, version, license, notices };
});
writeFileSync("dist/tools/prisma-dependencies.json", JSON.stringify(inventory, null, 2) + "\n");
