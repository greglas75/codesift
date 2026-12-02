import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

const MAX_BYTES = 1024 * 1024;
const ARCHIVES = 3;

/** Tee JavaScript stderr for a stdio process; never send diagnostics to MCP stdout. */
export function installStdioDiagnostics(dataDir: string): void {
  const dir = join(dataDir, "logs");
  const path = join(dir, `stdio-${process.pid}.log`);
  const write = process.stderr.write.bind(process.stderr);
  let directoryReady = false;
  let warned = false;
  type Callback = (error?: Error | null) => void;
  process.stderr.write = (chunk: string | Uint8Array, encoding?: BufferEncoding | Callback, callback?: Callback): boolean => {
    try {
      const timestamp = Buffer.from(`${new Date().toISOString()} `);
      const budget = MAX_BYTES - timestamp.length;
      const utf8 = typeof encoding !== "string" || encoding === "utf8" || encoding === "utf-8";
      const bytes = typeof chunk === "string"
        ? Buffer.from(chunk.slice(utf8 ? -(budget + 2) : Math.floor(Math.max(0, chunk.length - 4 * budget) / 4) * 4), typeof encoding === "string" ? encoding : "utf8")
        : chunk;
      let tail = bytes.subarray(-budget);
      // A byte cap can split a UTF-8 code point; omit only the truncated leading continuation bytes.
      if (typeof chunk === "string" && utf8 && bytes.length > budget) {
        while (tail.length && (tail[0]! & 0xc0) === 0x80) tail = tail.subarray(1);
      }
      const record = Buffer.concat([timestamp, tail]);
      if (!directoryReady) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        directoryReady = true;
      }
      const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
      if (size + record.length > MAX_BYTES) {
        for (let suffix = ARCHIVES; suffix >= 1; suffix--) {
          const from = suffix === 1 ? path : `${path}.${suffix - 1}`;
          if (statSync(from, { throwIfNoEntry: false })) renameSync(from, `${path}.${suffix}`);
        }
      }
      // Synchronous: the transport-close path can call process.exit immediately after logging.
      appendFileSync(path, record, { mode: 0o600 });
      warned = false;
    } catch {
      directoryReady = false;
      // Report a disk sink failure once, without recursively invoking the tee or changing the caller's write callback.
      if (!warned) {
        warned = true;
        try { write("[codesift] could not retain stdio diagnostics\n"); } catch { /* preserve the original write */ }
      }
    }
    return typeof encoding === "function" ? write(chunk, encoding) : write(chunk, encoding, callback);
  };
}
