// Shared by the platform publisher and the main package's candidate / promotion steps.
// Reads use the public registry, bypassing npm's cached "version not found" responses.
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export const requiredPlatforms = ["darwin-arm64", "linux-x64-gnu"];

export function npm(args, { cwd, capture = false } = {}) {
  return spawnSync("npm", args, {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: capture ? "pipe" : "inherit",
    timeout: capture ? 45_000 : 120_000,
  });
}

// Only a real 404 is evidence that this version is free. A read failure must never
// authorize a second publish or a move of latest.
export function readPackage(spec) {
  const r = npm(["view", spec, "--json", "--prefer-online", "--fetch-retries=1", "--fetch-timeout=10000"], {
    capture: true,
  });
  let data;
  try {
    data = JSON.parse(r.stdout);
  } catch {
    throw new Error(`Cannot read ${spec} from npm (exit ${r.status})`);
  }
  if (r.status === 1 && data?.error?.code === "E404") return null;
  if (r.status !== 0 || !data?.name || !data.version) throw new Error(`Cannot verify ${spec} on npm`);
  return data;
}

// A registry write can succeed minutes before a fresh install can see it.
export async function waitForPackage(spec, read = readPackage, { attempts = 20, intervalMs = 30_000 } = {}) {
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await delay(intervalMs);
    const manifest = read(spec);
    if (manifest) return manifest;
  }
  throw new Error(`${spec} did not appear on npm in time`);
}
