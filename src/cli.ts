#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import { parseArgs, getBoolFlag, die, isWatchRequested } from "./cli/args.js";
import { MAIN_HELP, COMMAND_HELP } from "./cli/help.js";

// ---------------------------------------------------------------------------
// Version
// ---------------------------------------------------------------------------

async function getVersion(): Promise<string> {
  try {
    const thisDir = dirname(fileURLToPath(import.meta.url));
    // Try dist/../package.json first, then src/../package.json
    for (const base of [join(thisDir, ".."), join(thisDir, "..", "..")]) {
      try {
        const raw = await readFile(join(base, "package.json"), "utf-8");
        const pkg: unknown = JSON.parse(raw);
        if (typeof pkg === "object" && pkg !== null && "version" in pkg) {
          return String((pkg as Record<string, unknown>)["version"]);
        }
      } catch {
        continue;
      }
    }
  } catch {
    // fall through
  }
  return "unknown";
}

// ---------------------------------------------------------------------------
// Main dispatch
// ---------------------------------------------------------------------------

// Commands that intentionally keep the process alive (file watcher). Every
// other command is one-shot and must force-exit afterwards: the local embedding
// provider (onnxruntime workers) and other lazy singletons hold open handles
// that otherwise keep the event loop alive, leaving `codesift wiki-generate`
// (and any hook-spawned regeneration) hanging as a zombie process.
let keepProcessAlive = false;

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const { positional, flags } = parseArgs(rawArgs);

  const command = positional[0];
  const commandArgs = positional.slice(1);

  // Handle top-level flags
  if (getBoolFlag(flags, "version") || command === "--version") {
    const version = await getVersion();
    process.stdout.write(`codesift ${version}\n`);
    return;
  }

  if (getBoolFlag(flags, "help") && !command) {
    process.stdout.write(MAIN_HELP);
    return;
  }

  if (!command) {
    process.stdout.write(MAIN_HELP);
    return;
  }

  // Per-command help
  if (getBoolFlag(flags, "help")) {
    const help = COMMAND_HELP[command];
    if (help) {
      process.stdout.write(help + "\n");
    } else {
      die(`Unknown command: ${command}. Run 'codesift --help' for available commands.`);
    }
    return;
  }

  // The Write hook must return even when a synchronous transcript/index read stalls.
  // Start its worker before importing the command facade; reserve 150ms for the
  // launcher itself and process scheduling. Only publish a complete successful verdict.
  if (command === "precheck-write") {
    const timeout = Math.floor(850 - process.uptime() * 1000);
    if (timeout > 0) {
      const worker = spawnSync(process.execPath, [
        ...process.execArgv, "-e",
        "import(process.argv[1]).then(m => m.handlePrecheckWrite())",
        new URL("./cli/hooks/search-first.js", import.meta.url).href,
        ...rawArgs,
      ], {
        stdio: ["inherit", "pipe", "ignore"], timeout, killSignal: "SIGKILL",
        // Let the worker stop its own optional hint process before the outer kill.
        env: { ...process.env, CODESIFT_WRITE_HOOK_DEADLINE_MS: String(Date.now() + timeout - 50) },
      });
      if (worker.status === 0 && !worker.error && worker.stdout.length > 0) {
        writeFileSync(1, worker.stdout);
      } else if (worker.error || worker.status !== 0) {
        process.stderr.write("[codesift] Write precheck skipped (worker failed or reached deadline)\n");
      }
    }
    process.exit(0);
  }

  // Initialize config before running any command
  loadConfig();

  const { COMMAND_MAP } = await import("./cli/commands.js");
  const handler = COMMAND_MAP[command];
  if (!handler) {
    die(`Unknown command: ${command}. Run 'codesift --help' for available commands.`);
  }

  // `index --watch` keeps a file watcher alive. Watching used to be the default, and agents and
  // scripts that ran `codesift index <path>` expecting it to finish hung for hours (#124).
  // `index-repo` never watches (remote clones are indexed with watch: false).
  if (command === "index" && isWatchRequested(flags)) {
    keepProcessAlive = true;
  }

  // `serve` is a long-lived daemon — never force-exit it.
  if (command === "serve") {
    keepProcessAlive = true;
  }

  await handler(commandArgs, flags);
}

main()
  .then(async () => {
    // Force a clean exit for one-shot commands so leaked handles (embedding
    // workers, etc.) can't keep the process hanging. Watch mode opts out.
    // Drain stdout+stderr first via empty-write callbacks so piped output
    // (`codesift search ... > out.json`) doesn't get truncated when there's
    // pending data in the buffer.
    if (keepProcessAlive) return;

    // Terminate the tree-sitter parser worker pool.
    //
    // This is what made `codesift index` exit 134. The pool's Worker threads
    // outlive the command (process._getActiveHandles() showed the surviving
    // MessagePorts), so the process could never exit on its own and had to be
    // force-exited — and forcing an exit while an onnxruntime session is loaded
    // aborts in native teardown: `libc++abi ... mutex lock failed`, exit 134.
    // The abort was the symptom; the un-terminated pool was the cause.
    // shutdownPool() already existed — nothing ever called it from the CLI.
    try {
      const { shutdownPool } = await import("./parser/parser-pool.js");
      await shutdownPool();
    } catch { /* best-effort — never block exit on teardown */ }

    try {
      const { disposeLocalPipelines } = await import("./search/semantic.js");
      await disposeLocalPipelines();
    } catch { /* best-effort */ }

    // Now exit NATURALLY. Do not call process.exit(): with ORT loaded it is
    // exactly what triggers the abort above. Measured over 2,400 embeddings —
    // natural exit 0, process.exit() 134, reallyExit() 134.
    //
    // The unref'd timer is a backstop for any handle we still fail to close; it
    // cannot keep the process alive by itself, so it only fires if something
    // else already is.
    //
    // A handler that set its own exit code (dup-check's 1/2, wiki-lint's 1) keeps it: this used to
    // overwrite every code with 0, so a gate could never fail a hook.
    const code = typeof process.exitCode === "number" ? process.exitCode : 0;
    process.exitCode = code;
    setTimeout(() => process.exit(code), 10_000).unref();
  })
  .catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`Error: ${message}\n`);
  process.exit(1);
});
