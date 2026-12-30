import { readFileSync, writeFileSync } from "node:fs";

// The CPU repair is a separate npm project. Its packages resolve from dist/
// before the consumer's tree, without touching the consumer's dependencies.
const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const model = "@huggingface/transformers";
const version = manifest.optionalDependencies[model];
const name = "codesift-local-model";
const optionalDependencies = { [model]: version };
const overrides = { "onnxruntime-node": manifest.overrides["onnxruntime-node"] };
const root = { name, version: manifest.version, optionalDependencies };
const packages = { "": root };

function resolveLocked(parent, dependency) {
  for (let path = parent; ; path = path.slice(0, path.lastIndexOf("node_modules/"))) {
    const candidate = path + "node_modules/" + dependency;
    if (lock.packages[candidate]) return candidate;
    if (!path) throw new Error("Unresolved CPU dependency: " + dependency);
  }
}

const queue = new Set([resolveLocked("", model)]);
for (const path of queue) {
  const entry = lock.packages[path];
  if (entry.peerDependencies || !entry.integrity || entry.dev) throw new Error("Check CPU dependency: " + path);
  const { devOptional, ...pkg } = entry;
  packages[path] = { ...pkg, optional: true };
  for (const dep of Object.keys({ ...entry.dependencies, ...entry.optionalDependencies })) {
    queue.add(resolveLocked(path + "/", dep));
  }
}
writeFileSync("dist/package.json", JSON.stringify({ ...root, private: true, type: "module", overrides }));
writeFileSync("dist/package-lock.json", JSON.stringify({
  name, version: manifest.version, lockfileVersion: 3, requires: true, packages,
}));
