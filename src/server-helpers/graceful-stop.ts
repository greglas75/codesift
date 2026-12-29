import { writeSync } from "node:fs";

/** How long a stopping daemon waits for running calls. New ones are refused meanwhile, so keep it short. */
const SHUTDOWN_DRAIN_MS = 5_000;
const SHUTDOWN_WATCHDOG_MS = SHUTDOWN_DRAIN_MS + 2_000;

interface Stoppable {
  sessionCount: () => number;
  close: (opts: { drainMs: number }) => Promise<void>;
}

/** Make an HTTP daemon finish its running calls when it is told to stop; a second signal exits at once. */
export function stopGracefullyOnSignals(server: Stoppable): void {
  let stopping = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    console.error(`${new Date().toISOString()} [codesift] ${signal}: stopping, ${server.sessionCount()} call(s) running`);
    if (stopping) process.exit(0);
    stopping = true;
    // A close that never ends must not outlast launchd's 20 s, after which it sends SIGKILL.
    setTimeout(() => {
      // Flush the warning before process.exit can discard a pending stderr write.
      try {
        writeSync(2, `${new Date().toISOString()} [codesift] shutdown timed out after ${SHUTDOWN_WATCHDOG_MS} ms, ${server.sessionCount()} call(s) running\n`);
      } finally {
        process.exit(1);
      }
    }, SHUTDOWN_WATCHDOG_MS).unref();
    server.close({ drainMs: SHUTDOWN_DRAIN_MS }).then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(`${new Date().toISOString()} [codesift] stopping failed:`, error);
        process.exit(1);
      },
    );
  };
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, shutdown);
}
