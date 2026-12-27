import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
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
  vi.stubEnv("CODESIFT_DATA_DIR", join(tmp, ".codesift"));
  resetConfigCache();
});

afterEach(async () => {
  vi.unstubAllEnvs();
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
    ["Nest @Controller with a constant from another file", {
      "paths.ts": "export const USERS = 'users';\n",
      "u.controller.ts": "import { USERS } from './paths';\n@Controller(USERS)\nexport class U {\n  @Get('me')\n  me() {}\n}\n",
    }, "/users/me", ["me"]],
    ["Nest @Controller with an unreadable prefix", {
      "u.controller.ts": "@Controller(paths.users)\nexport class U {\n  @Get('me')\n  me() {}\n}\n",
    }, "/me", []],
    ["Nest @Controller with a computed constant", {
      "u.controller.ts": "const BASE = 'users' + VERSION;\n@Controller(BASE)\nexport class U {\n  @Get('me')\n  me() {}\n}\n",
    }, "/users/me", []],
    ["Nest @All with an array of paths", {
      "u.controller.ts": "@Controller('u')\nexport class U {\n  @All(['a', 'b'])\n  any() {}\n}\n",
    }, "/u/b", ["any"]],
    ["a directory merely ending in app", { "src/myapp/route.ts": "export function GET() {}\n" }, "/", []],
    ["keyword-path FastAPI decorator", {
      "api.py": "from fastapi import APIRouter\nrouter = APIRouter()\n\n@router.get(path=\"/items\")\ndef items():\n    return []\n",
    }, "/items", ["items"]],
    ["keyword-rule Flask decorator stacked on a second route", {
      "web.py": "from flask import Flask\napp = Flask(__name__)\n\n@app.route(rule=\"/a\")\n@app.route(\"/b\")\ndef page():\n    return ''\n",
    }, "/a", ["page"]],
    ["FastAPI route under an APIRouter prefix", {
      "api.py": "from fastapi import APIRouter\nrouter = APIRouter(\n    dependencies=[Depends(auth(prefix=\"/no\"))],  # prefix=\"/old\"\n    prefix=\"/users\",\n)\n\n@router.get(\"/me\")\ndef me():\n    return 1\n",
    }, "/users/me", ["me"]],
    ["FastAPI route asked for without its APIRouter prefix", {
      "api.py": "from fastapi import APIRouter\nrouter = APIRouter(prefix=\"/users\")\n\n@router.get(\"/me\")\ndef me():\n    return 1\n",
    }, "/me", []],
    ["FastAPI prefix beside a misleading description and a nested router", {
      "api.py": 'from fastapi import APIRouter\nrouter = APIRouter(description="""say "hi" (now, prefix=\'/no\' """, prefix="/users/")\n\n@router.get("/me")\ndef me():\n    return 1\n\ndef make():\n    router = APIRouter(prefix="/other")\n    return router\n',
    }, "/users/me", ["me"]],
    ["Flask route under a Blueprint url_prefix", {
      "web.py": "from flask import Blueprint\nbp = Blueprint(\"admin\", __name__, url_prefix=\"/admin\")\n\n@bp.route(\"/users\")\ndef users():\n    return ''\n",
    }, "/admin/users", ["users"]],
    ["Spring argument-less mapping under a path= prefix", spring("  @GetMapping\n  fun list() = 1"), "/users", ["list"]],
    ["Spring path= mapping", spring("  @GetMapping(path = \"/me\")\n  fun me() = 1"), "/users/me", ["me"]],
    ["Spring mapping with only a comment in the parentheses", spring("  @GetMapping(/* the list */)\n  fun list() = 1"), "/users", ["list"]],
    ["Spring controller with a list of prefixes", {
      "L.kt": "@RestController\n@RequestMapping(path = [\"/v1\", \"/v2\"])\nclass L {\n  @GetMapping(\"/x\")\n  fun lx() = 1\n}\n",
    }, "/v2/x", ["lx"]],
    // Bug caught: exponential backtracking on a malformed list hung the scan.
    ["Spring prefix list without commas", {
      "L.kt": `@RestController\n@RequestMapping([${'"" '.repeat(40)}x])\nclass L {\n  @GetMapping("/x")\n  fun lx() = 1\n}\n`,
    }, "/x", []],
    ["Spring controller with an unreadable prefix", {
      "L.kt": "@RestController\n@RequestMapping(BASE)\nclass L {\n  @GetMapping(\"/x\")\n  fun lx() = 1\n}\n",
    }, "/x", []],
    ["second Spring controller in one file", {
      "All.kt": "@RestController\n@RequestMapping(\"/a\")\nclass A {\n  @GetMapping(\"/x\")\n  fun ax() = 1\n}\n\n@RestController\n@RequestMapping(\"/b\")\nclass B(val s: S) {\n  @GetMapping(\"/x\")\n  fun bx() = 1\n}\n",
    }, "/b/x", ["bx"]],
    ["commented-out Spring class prefix", spring("  @GetMapping(\"/me\")\n  fun me() = 1"), "/old/me", []],
    ["commented-out Yii2 URL rule", {
      "config/web.php": "<?php\nreturn ['rules' => [\n  // 'GET legacy' => 'user/list',\n  /* 'GET legacy' => 'user/list', */\n]];\n",
      "controllers/UserController.php": "<?php\nclass UserController {\n  public function actionList() {}\n}\n",
    }, "/legacy", []],
  ])("handles %s", async (_case, files, path, handlers) => {
    const result = await trace(files, path);
    expect(result.handlers.map((h) => h.symbol.name)).toEqual(handlers);
  });

  // Bug caught: both routes were answered with the first function of that name.
  it("tells apart two Spring controllers with a function of the same name", async () => {
    const result = await trace({
      "All.kt": "@RestController\n@RequestMapping(\"/a\")\nclass A {\n  @GetMapping\n  fun list() = 1\n}\n\n@RestController\n@RequestMapping(\"/b\")\nclass B {\n  @GetMapping\n  fun list() = 2\n}\n",
    }, "/b");
    expect(result.handlers.map((h) => h.symbol.start_line)).toEqual([11]);
  });

  // Bug caught: Flask's @app.get shortcut was reported as a FastAPI route.
  it("labels a verb decorator on a Flask app as flask", async () => {
    const result = await trace({
      "web.py": "from flask import Flask\napp = Flask(__name__)\n\n@app.get(\"/a\")\ndef page():\n    return ''\n",
    }, "/a");
    expect(result.handlers.map((h) => [h.symbol.name, h.framework, h.method])).toEqual([["page", "flask", "GET"]]);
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
