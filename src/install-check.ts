import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { localEmbeddingRemedy, TRANSFORMERS_SPECIFIER } from "./search/optional-transformers.js";

const runtimeRoot = dirname(fileURLToPath(import.meta.url));

export interface InstallCheckEnv {
  platform: string;
  arch: string;
  transformersResolved: boolean;
  omit?: string;
  include?: string;
}

export function embeddingInstallNotice(env: InstallCheckEnv): string | null {
  if (env.transformersResolved) return null;
  // npm exposes both lists to lifecycle scripts even when --include wins.
  const omitted = env.omit?.split(/[\s,]+/).includes("optional");
  if (omitted && !env.include?.split(/[\s,]+/).includes("optional")) return null;
  if (env.arch !== "x64" || (env.platform !== "linux" && env.platform !== "darwin")) return null;

  return [
    "",
    "  CodeSift installed, but local embeddings are unavailable.",
    env.platform === "darwin"
      ? "  Intel Macs need the compatible ONNX CPU binary."
      : "  A failed ONNX GPU download can cause npm to omit the local model.",
    `  ${localEmbeddingRemedy(env.platform, env.arch)}`,
    "  Text search and symbols still work. Semantic search and local reranking may be unavailable.",
    "",
  ].join("\n");
}

export async function transformersResolvable(): Promise<boolean> {
  try {
    // Bound native initialization and avoid reusing a cached ESM failure after repair.
    return await run(process.execPath, [
      "--input-type=module", "-e", "await import(process.argv[1])", TRANSFORMERS_SPECIFIER,
    ], runtimeRoot, 30_000) === 0;
  } catch {
    return false;
  }
}

export function repairArgs(runtimeRoot: string): string[] {
  return [
    "ci", "--prefix", runtimeRoot,
    "--global=false", "--include=optional", "--ignore-scripts", "--no-audit", "--no-fund",
  ];
}

export interface RepairDeps {
  run: (args: string[], cwd: string) => Promise<number>;
  resolved: () => Promise<boolean>;
  runtimeRoot: string;
}

export async function repairLocalEmbeddings(deps: RepairDeps): Promise<boolean> {
  try {
    const status = await deps.run(repairArgs(deps.runtimeRoot), deps.runtimeRoot);
    return status === 0 && await deps.resolved();
  } catch {
    return false;
  }
}

function run(command: string, args: string[], cwd: string, timeout: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: "ignore", timeout, killSignal: "SIGKILL" });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}

export async function runInstallCheck(): Promise<void> {
  const notice = embeddingInstallNotice({
    platform: process.platform,
    arch: process.arch,
    omit: process.env["npm_config_omit"] ?? "",
    include: process.env["npm_config_include"] ?? "",
    transformersResolved: false,
  });
  if (!notice || await transformersResolvable()) return;

  console.error("CodeSift: retrying local embeddings with the locked CPU runtime.");
  const repaired = await repairLocalEmbeddings({
    runtimeRoot,
    run: (args, cwd) => run("npm", args, cwd, 300_000),
    resolved: transformersResolvable,
  });
  console.error(repaired ? "CodeSift: local embeddings restored." : notice);
}

if (process.argv[1]?.endsWith("install-check.js")) {
  runInstallCheck()
    .catch(() => undefined)
    .finally(() => process.exit(0));
}
