let onnxLoaded = false;

/** Called when ONNX Runtime is loaded: from then on `process.exit()` can abort this process. */
export function noteOnnxLoaded(): void {
  onnxLoaded = true;
}

/**
 * Stop at once, for a process whose client or work is gone.
 *
 * After an ONNX session has run, `process.exit()` aborts in native teardown: exit code 134 and a macOS
 * crash report each time. SIGKILL skips that teardown. It also skips `exit` listeners, so a caller that
 * needs its cleanup must run it first.
 */
export function exitNow(): void {
  if (onnxLoaded) process.kill(process.pid, "SIGKILL");
  else process.exit(0);
}
