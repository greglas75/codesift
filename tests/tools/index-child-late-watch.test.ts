import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

// The daemon enables framework tools while it adopts a child's index. Standing in for that step puts
// the second request exactly there, after the run's own watch decision.
const adoption = vi.hoisted(() => ({ whileEnabling: (): void => {} }));
vi.mock("../../src/register-tools.js", () => ({
  enableFrameworkToolBundle: () => {
    adoption.whileEnabling();
    return [];
  },
}));

const { indexFolder, stopAllWatchersForTesting } = await import("../../src/tools/index-tools.js");
const { activeWatchers } = await import("../../src/tools/index-tools/state.js");

let root: string;
const saved = process.env["CODESIFT_INDEX_OUT_OF_PROCESS"];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "codesift-late-watch-"));
  await writeFile(join(root, "app.ts"), 'import { Hono } from "hono";\nexport const app = new Hono();\n');
  process.env["CODESIFT_INDEX_OUT_OF_PROCESS"] = "1";
});

afterAll(async () => {
  if (saved === undefined) delete process.env["CODESIFT_INDEX_OUT_OF_PROCESS"];
  else process.env["CODESIFT_INDEX_OUT_OF_PROCESS"] = saved;
  await stopAllWatchersForTesting();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

it("watches the folder for a caller that joined while the index was being adopted", async () => {
  let joined: ReturnType<typeof indexFolder> | undefined;
  adoption.whileEnabling = () => { joined ??= indexFolder(root, { force: true }); };

  const first = await indexFolder(root, { watch: false });

  // The same object: the second request shared this run, and did not start one with its own watcher.
  expect(await joined).toBe(first);
  expect(activeWatchers.has(first.repo)).toBe(true);
}, 90_000);
