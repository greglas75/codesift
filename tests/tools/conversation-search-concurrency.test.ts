// Bug it catches: the fan-out over conversation repos going back to one `Promise.all`, which put 1,258
// index loads in flight at once and retained 2.8 GB. The results are the same either way.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const LIMIT = 3;
const loads = vi.hoisted(() => {
  process.env["CODESIFT_CONVERSATION_SEARCH_CONCURRENCY"] = "3"; // read once, at module load
  return { inFlight: 0, peak: 0, total: 0 };
});

vi.mock("../../src/storage/index-store.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/storage/index-store.js")>()),
  loadIndex: async () => {
    loads.total++;
    loads.peak = Math.max(loads.peak, ++loads.inFlight);
    await new Promise((resolve) => setTimeout(resolve, 5));
    loads.inFlight--;
    return null;
  },
}));

import { loadConfig, resetConfigCache } from "../../src/config.js";
import { registerRepo } from "../../src/storage/registry.js";
import { searchAllConversations } from "../../src/tools/conversation-tools.js";

let dataDir: string;
let prevDataDir: string | undefined;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "codesift-data-"));
  prevDataDir = process.env["CODESIFT_DATA_DIR"];
  process.env["CODESIFT_DATA_DIR"] = dataDir;
  resetConfigCache();
});

afterEach(async () => {
  delete process.env["CODESIFT_CONVERSATION_SEARCH_CONCURRENCY"];
  if (prevDataDir === undefined) delete process.env["CODESIFT_DATA_DIR"];
  else process.env["CODESIFT_DATA_DIR"] = prevDataDir;
  resetConfigCache();
  await rm(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

it("searches every conversation repo, never more than the configured number at once", async () => {
  const { registryPath } = loadConfig();
  for (let i = 0; i < 12; i++) {
    await registerRepo(registryPath, {
      name: `conversations/p${i}`, root: `/nonexistent/p${i}`, index_path: `/nonexistent/p${i}.index.json`,
      symbol_count: 1, file_count: 1, updated_at: 1,
    });
  }

  expect((await searchAllConversations("anything")).projects_searched).toBe(12);
  expect(loads.total).toBe(12);
  expect(loads.peak).toBe(LIMIT);
});
