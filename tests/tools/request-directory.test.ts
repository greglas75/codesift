import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { getToolDefinition } from "../../src/register-tools.js";
import { runWithRequestContext } from "../../src/server-helpers/request-context.js";
import { getClaudeConversationProjectPath, indexConversations } from "../../src/tools/conversation-tools.js";
import { indexFolder } from "../../src/tools/index-tools.js";
import { runJournalAppend } from "../../src/tools/journal-generator.js";

// Stop at the journal writer so neither entry point invokes an LLM.
vi.mock("../../src/tools/journal-generator.js", () => ({
  runJournalAppend: vi.fn(async () => ({ status: "ok", phases: [] })),
  runJournalInit: vi.fn(),
  refreshOverviewAndRollup: vi.fn(),
}));

const originalDir = process.cwd();
let daemon: string;
let cwd: string;
let repo: string;
let history: string;
const question = "How did we fix the migration bug?";

beforeAll(async () => {
  // Even the broken handlers must write only inside the fixture.
  daemon = await mkdtemp(join(tmpdir(), "codesift-daemon-"));
  vi.stubEnv("HOME", daemon);
  vi.stubEnv("CODESIFT_INDEX_EMBEDDINGS", "0");
  cwd = join(daemon, "caller");
  await mkdir(cwd);
  await writeFile(join(cwd, "main.ts"), "export const answer = 42;");
  await writeFile(join(cwd, "MEMORY.md"), "caller memory");
  repo = (await indexFolder(cwd, { watch: false })).repo;

  history = getClaudeConversationProjectPath(cwd);
  await mkdir(history, { recursive: true });
  await writeFile(join(history, "session.jsonl"), [
    JSON.stringify({ type: "user", message: { content: question }, uuid: "u1", sessionId: "s1" }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "We fixed the migration by retrying the transaction." }] }, uuid: "a1", sessionId: "s1" }),
  ].join("\n"));
  await indexConversations(history, { embed: false });
  process.chdir(daemon);
});

afterAll(async () => {
  process.chdir(originalDir);
  vi.unstubAllEnvs();
  await rm(daemon, { recursive: true, force: true, maxRetries: 3 });
});

interface DirectoryCase {
  tool: string;
  args: () => Record<string, unknown>;
  check: (result: unknown) => void | Promise<void>;
}

function call(tool: string, args: Record<string, unknown>, directory = cwd) {
  const definition = getToolDefinition(tool);
  if (!definition) throw new Error(`Missing tool ${tool}`);
  return runWithRequestContext({ cwd: directory }, () => definition.handler(args));
}

const cases: DirectoryCase[] = [
  {
    tool: "index_conversations", args: () => ({}),
    check: result => expect(result).toMatchObject({ sessions_found: 1, turns_indexed: 1 }),
  },
  {
    tool: "search_conversations", args: () => ({ query: "migration" }),
    check: result => expect(result).toContain(question),
  },
  {
    tool: "read_memory", args: () => ({}),
    check: result => expect(result).toBe("caller memory"),
  },
  {
    tool: "consolidate_memories", args: () => ({ output_path: "notes.md" }),
    check: async result => {
      expect(result).toMatchObject({ project: basename(history), output_path: join(cwd, "notes.md") });
      expect(await readFile(join(cwd, "notes.md"), "utf8")).toContain(question);
    },
  },
  {
    tool: "analyze_project", args: () => ({ repo: `conversations/${basename(history)}` }),
    check: async result => {
      expect(result).toMatchObject({ profile_path: join(cwd, ".zuvo", "project-profile.json") });
      // A profile cached by conversation index alone would point back at the first caller.
      const other = join(daemon, "other");
      await mkdir(other);
      const next = await call("analyze_project", { repo: `conversations/${basename(history)}` }, other);
      expect(next).toMatchObject({ profile_path: join(other, ".zuvo", "project-profile.json") });
    },
  },
  {
    tool: "journal_append", args: () => ({ since: "2026-01-01" }),
    check: () => expect(runJournalAppend).toHaveBeenCalledWith(expect.objectContaining({
      cwd, outputDir: join(cwd, ".codesift", "wiki"),
    })),
  },
  {
    tool: "generate_wiki", args: () => ({ repo, output_dir: "docs", journal_mode: "append", journal_since_ref: "2026-01-01" }),
    check: () => expect(runJournalAppend).toHaveBeenCalledWith(expect.objectContaining({
      cwd, outputDir: join(cwd, "docs"),
    })),
  },
  {
    tool: "generate_claude_md", args: () => ({ repo, output_path: "overview.md" }),
    check: async () => {
      expect(await readFile(join(cwd, "overview.md"), "utf8")).toContain("Architecture Overview");
    },
  },
];

it.each(cases)("$tool uses the caller's project instead of the daemon directory", async ({ tool, args, check }) => {
  await check(await call(tool, args()));
});
