import { setImmediate as yieldTurn } from "node:timers/promises";
import { currentAnalysisSignal } from "../server-helpers/request-context.js";

/**
 * Take a snapshot of completed work when the soft deadline fires, even during an I/O wait.
 * Callers also check the signal between units of work so a late I/O completion can't restart a scan.
 */
export async function beforeAnalysisDeadline<T>(
  run: () => Promise<T>,
  partial: () => T,
  signal = currentAnalysisSignal(),
): Promise<T> {
  if (!signal) return run();
  if (signal.aborted) return partial();

  let stop: () => void = () => {};
  const expired = Symbol();
  const deadline = new Promise<typeof expired>((resolve) => {
    stop = () => resolve(expired);
  });
  signal.addEventListener("abort", stop, { once: true });
  try {
    const result = await Promise.race([deadline, run()]);
    return result === expired ? partial() : result;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function runAnalysisSteps<T>(steps: Generator<void, T>): Promise<T> {
  const signal = currentAnalysisSignal();
  signal?.throwIfAborted();
  let step = steps.next();
  while (!step.done) {
    await yieldTurn();
    signal?.throwIfAborted();
    step = steps.next();
  }
  return step.value;
}

export function finishAnalysisSteps<T>(steps: Generator<void, T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}
