import { constants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { resolveFromCwd } from "../server-helpers/request-context.js";
import { isPathWithin } from "../utils/path-within.js";

/**
 * SEC-001: writes only inside the project, wherever symlinks lead. A process that swaps a directory
 * for a symlink during the call is not stopped: it can already write there itself.
 */
export async function writeProjectOutput(projectRoot: string, outputPath: string, content: string): Promise<string> {
  if (!outputPath.trim()) throw new Error("output_path must not be empty");
  const output = resolveFromCwd(outputPath);
  const outside = new Error(`output_path must be a file within the repository root: ${projectRoot}`);

  // A new file has no realpath yet. Check its parent, then distinguish a missing
  // file from a dangling symlink, which must never create its target outside.
  // Real paths on both sides: the caller may name the project through a symlink (/tmp on macOS).
  const realRoot = await realpath(projectRoot);
  const parent = await realpath(dirname(output));
  if (!isPathWithin(realRoot, parent)) throw outside;
  let target = join(parent, basename(output));
  const entry = await lstat(target).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "ENOENT") throw err;
    return undefined;
  });
  if (entry?.isSymbolicLink()) {
    target = await realpath(target).catch(() => { throw outside; });
    if (!isPathWithin(realRoot, target)) throw outside;
  }
  // Opening a named pipe would wait for a reader forever.
  if (entry && !(await stat(target)).isFile()) throw outside;

  // Open the checked target without following a replacement symlink where supported.
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0);
  const file = await open(target, flags);
  try {
    await file.writeFile(content, "utf8");
  } finally {
    await file.close();
  }
  return output;
}
