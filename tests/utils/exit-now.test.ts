import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// onnxruntime-node is optional: npm drops it on a failed download.
const hasOnnx = ((): boolean => {
  try {
    createRequire(import.meta.url).resolve("onnxruntime-node");
    return true;
  } catch {
    return false;
  }
})();

/** Runs a one-node ONNX model (y = Identity(x)), built from its protobuf fields, then stops. */
const SCRIPT = `
const text = (s) => Buffer.from(s);
const field = (n, b) => Buffer.concat([Buffer.from([(n << 3) | 2, b.length]), b]);
const int = (n, x) => Buffer.from([n << 3, x]);
const value = () => field(2, field(1, Buffer.concat([int(1, 1), field(2, field(1, int(1, 1)))])));
const io = (name) => Buffer.concat([field(1, text(name)), value()]);
const node = Buffer.concat([field(1, text("x")), field(2, text("y")), field(4, text("Identity"))]);
const graph = Buffer.concat([field(1, node), field(2, text("g")), field(11, io("x")), field(12, io("y"))]);
const model = Buffer.concat([int(1, 8), field(7, graph), field(8, int(2, 13))]);
const { noteOnnxLoaded, exitNow } = await import(process.argv[1]);
const { InferenceSession, Tensor } = (await import("onnxruntime-node")).default;
const session = await InferenceSession.create(model);
await session.run({ x: new Tensor("float32", [1], [1]) });
noteOnnxLoaded();
process.stdout.write("ran", () => exitNow());
`;

describe("exitNow", () => {
  it.skipIf(!hasOnnx)("does not crash in native teardown after an ONNX session has run", () => {
    const module = pathToFileURL(join(process.cwd(), "dist", "utils", "exit-now.js")).href;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", SCRIPT, module], { encoding: "utf-8", timeout: 20_000 });
    expect(child.stdout).toBe("ran");
    expect(child.stderr).not.toContain("terminating");
    expect({ status: child.status, signal: child.signal }).toEqual({ status: null, signal: "SIGKILL" });
  }, 30_000);
});
