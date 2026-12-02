import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

const MAX_BYTES = 1024 * 1024;
const ARCHIVES = 3;

/** Tee JavaScript stderr for a stdio process; never send diagnostics to MCP stdout. */
export function installStdioDiagnostics(dataDir: string): void {
  const dir = join(dataDir, "logs");
  const path = join(dir, `stdio-${process.pid}.log`);
  const write = process.stderr.write.bind(process.stderr);
  type Callback = (error?: Error | null) => void;
  process.stderr.write = (chunk: string | Uint8Array, encoding?: BufferEncoding | Callback, callback?: Callback): boolean => {
    try {
      const timestamp = Buffer.from(`${new Date().toISOString()} `);
      const bytes = typeof chunk === "string"
        ? Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8")
        : Buffer.from(chunk);
      const record = Buffer.concat([timestamp, bytes.subarray(- (MAX_BYTES - timestamp.length))]);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
      if (size + record.length > MAX_BYTES) {
        for (let suffix = ARCHIVES; suffix >= 1; suffix--) {
          const from = suffix === 1 ? path : `${path}.${suffix - 1}`;
          if (statSync(from, { throwIfNoEntry: false })) renameSync(from, `${path}.${suffix}`);
        }
      }
      // Synchronous: the transport-close path can call process.exit immediately after logging.
      appendFileSync(path, record, { mode: 0o600 });
    } catch {
      // Client stderr must still work when the diagnostic directory is unavailable.
    }
    return typeof encoding === "function" ? write(chunk, encoding) : write(chunk, encoding, callback);
  };
}
