import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { indexFolder } from "../../src/tools/index-tools.js";
import { traceRoute } from "../../src/tools/route-tools.js";
import { resetConfigCache } from "../../src/config.js";
import type { RouteTraceResult } from "../../src/tools/route-tools/types.js";

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "route-forms-"));
  process.env["CODESIFT_DATA_DIR"] = join(tmp, ".codesift");
  resetConfigCache();
});

afterEach(async () => {
  delete process.env["CODESIFT_DATA_DIR"];
  resetConfigCache();
  await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function trace(files: Record<string, string>, path: string): Promise<RouteTraceResult> {
  const dir = join(tmp, "app-under-test");
  for (const [file, source] of Object.entries(files)) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), source);
  }
  await indexFolder(dir, { watch: false });
  return await traceRoute("local/app-under-test", path) as RouteTraceResult;
}

const spring = (body: string): Record<string, string> => ({
  "Users.kt": `@RestController\n// @RequestMapping("/old")\n@RequestMapping(path = "/users")\nclass Users {\n${body}\n}\n`,
});

// Each row is a wrong answer trace_route gave: a commented-out route reported, or a real one missed.
describe("trace_route real-world route forms", () => {
  it.each<[string, Record<string, string>, string, string[]]>([
    ["commented-out Express route", {
      "src/a.ts": "export function routes(app: any) {\n  // app.get('/old', gone);\n  /* app.get('/old', gone) */\n  app.get('/new', h);\n}\n",
    }, "/old", []],
    ["live Express route beside a commented one", {
      "src/a.ts": "export function routes(app: any) {\n  // app.get('/old', gone);\n  app.get('/new', h);\n}\n",
    }, "/new", ["routes"]],
    ["object-form Nest @Controller", {
      "u.controller.ts": "@Controller({ path: 'users', version: '1' })\nexport class U {\n  @Get('me')\n  me() {}\n}\n",
    }, "/users/me", ["me"]],
    ["object-form Nest @Controller without its prefix", {
      "u.controller.ts": "@Controller({ path: 'users' })\nexport class U {\n  @Get('me')\n  me() {}\n}\n",
    }, "/me", []],
    ["a directory merely ending in app", { "src/myapp/route.ts": "export function GET() {}\n" }, "/", []],
    ["keyword-path FastAPI decorator", {
      "api.py": "from fastapi import APIRouter\nrouter = APIRouter()\n\n@router.get(path=\"/items\")\ndef items():\n    return []\n",
    }, "/items", ["items"]],
    ["keyword-rule Flask decorator stacked on a second route", {
      "web.py": "from flask import Flask\napp = Flask(__name__)\n\n@app.route(rule=\"/a\")\n@app.route(\"/b\")\ndef page():\n    return ''\n",
    }, "/a", ["page"]],
    ["Spring argument-less mapping under a path= prefix", spring("  @GetMapping\n  fun list() = 1"), "/users", ["list"]],
    ["Spring path= mapping", spring("  @GetMapping(path = \"/me\")\n  fun me() = 1"), "/users/me", ["me"]],
    ["commented-out Spring class prefix", spring("  @GetMapping(\"/me\")\n  fun me() = 1"), "/old/me", []],
    ["commented-out Yii2 URL rule", {
      "config/web.php": "<?php\nreturn ['rules' => [\n  // 'GET legacy' => 'user/list',\n  /* 'GET legacy' => 'user/list', */\n]];\n",
      "controllers/UserController.php": "<?php\nclass UserController {\n  public function actionList() {}\n}\n",
    }, "/legacy", []],
  ])("handles %s", async (_case, files, path, handlers) => {
    const result = await trace(files, path);
    expect(result.handlers.map((h) => h.symbol.name)).toEqual(handlers);
  });

  // Bug caught: an unindexed repository answering "no handlers" reads as "no such route".
  it("refuses to trace in a repository that is not indexed", async () => {
    await expect(traceRoute("local/never-indexed", "/x")).rejects.toThrow('Repository "local/never-indexed" not found');
  });

  // Bug caught: a multi-line match put raw newlines into the diagram and the one-line-per-call text.
  it("reports a multi-line database call on one line", async () => {
    const result = await trace({
      "R.kt": "@RestController\nclass R {\n  @GetMapping(\"/r\")\n  fun r() = transaction {\n    Users\n      .selectAll()\n  }\n}\n",
    }, "/r");
    expect(result.db_calls.map((c) => c.operation)).toEqual(["transaction { Users .select"]);
  });
});
