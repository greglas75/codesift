/**
 * Direct unit tests for tracePhpEvent + findPhpViews.
 * Both tools only read from sym.source in the indexed symbol set, so a
 * mocked getCodeIndex is enough — no filesystem access required.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Converted tools read through the narrow accessors (ADR-004 stage 2); the helper derives them all
// from this one getCodeIndex stub so the fixture cannot drift between shapes.
vi.mock("../../src/tools/index-tools.js", async () => {
  const { withDerivedIndexAccessors } = await import("../helpers/index-accessors-from-fixture.js");
  return withDerivedIndexAccessors({ getCodeIndex: vi.fn() });
});

import { getCodeIndex } from "../../src/tools/index-tools.js";
import { tracePhpEvent, findPhpViews } from "../../src/tools/php-tools.js";

function makeSym(opts: {
  id: string;
  name: string;
  kind: "class" | "method" | "function" | "constant";
  file: string;
  start_line: number;
  end_line: number;
  source: string;
  parent?: string;
}) {
  return {
    id: opts.id,
    repo: "test",
    name: opts.name,
    kind: opts.kind,
    file: opts.file,
    start_line: opts.start_line,
    end_line: opts.end_line,
    start_byte: 0,
    end_byte: 0,
    source: opts.source,
    tokens: [opts.name.toLowerCase()],
    ...(opts.parent ? { parent: opts.parent } : {}),
  };
}

function mockIndex(
  symbols: ReturnType<typeof makeSym>[],
  files: { path: string; language: string }[] = [],
  root = "/tmp/test",
) {
  vi.mocked(getCodeIndex).mockResolvedValue({
    repo: "test",
    root,
    symbols,
    files: files.map((f) => ({ ...f, symbol_count: 0, last_modified: 0 })),
    created_at: 0,
    updated_at: 0,
    symbol_count: symbols.length,
    file_count: files.length,
  });
}

describe("tracePhpEvent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("detects ->trigger('eventName') calls as triggers", async () => {
    const emitter = makeSym({
      id: "e1",
      name: "afterSave",
      kind: "method",
      file: "models/User.php",
      start_line: 10,
      end_line: 20,
      source: `public function afterSave($insert, $changedAttributes) {
    $this->trigger('userCreated', new Event(['sender' => $this]));
    parent::afterSave($insert, $changedAttributes);
}`,
    });
    mockIndex([emitter]);

    const r = await tracePhpEvent("test");
    expect(r.total).toBe(1);
    const event = r.events[0];
    expect(event?.event_name).toBe("userCreated");
    expect(event?.triggers).toHaveLength(1);
    expect(event?.triggers[0]?.file).toBe("models/User.php");
    expect(event?.triggers[0]?.line).toBeGreaterThanOrEqual(10);
    expect(event?.listeners).toHaveLength(0);
  });

  it("detects ->on('eventName', ...) registrations as listeners", async () => {
    const handler = makeSym({
      id: "h1",
      name: "init",
      kind: "method",
      file: "components/AuditComponent.php",
      start_line: 5,
      end_line: 25,
      source: `public function init() {
    parent::init();
    $this->on('userCreated', [$this, 'logUserCreation']);
    $this->on('orderPlaced', [$this, 'sendConfirmationEmail']);
}`,
    });
    mockIndex([handler]);

    const r = await tracePhpEvent("test");
    expect(r.total).toBe(2);
    const names = r.events.map((e) => e.event_name).sort();
    expect(names).toEqual(["orderPlaced", "userCreated"]);
    for (const e of r.events) {
      expect(e.listeners.length).toBe(1);
      expect(e.triggers.length).toBe(0);
    }
  });

  it("pairs triggers with listeners across files when event names match", async () => {
    const emitter = makeSym({
      id: "e2",
      name: "afterSave",
      kind: "method",
      file: "models/Order.php",
      start_line: 50,
      end_line: 60,
      source: `public function afterSave($insert, $changedAttributes) {
    $this->trigger('orderPlaced');
}`,
    });
    const listener = makeSym({
      id: "l2",
      name: "init",
      kind: "method",
      file: "components/Mailer.php",
      start_line: 10,
      end_line: 15,
      source: `public function init() {
    $this->on('orderPlaced', [$this, 'sendMail']);
}`,
    });
    mockIndex([emitter, listener]);

    const r = await tracePhpEvent("test");
    expect(r.total).toBe(1);
    const event = r.events[0];
    expect(event?.event_name).toBe("orderPlaced");
    expect(event?.triggers).toHaveLength(1);
    expect(event?.triggers[0]?.file).toBe("models/Order.php");
    expect(event?.listeners).toHaveLength(1);
    expect(event?.listeners[0]?.file).toBe("components/Mailer.php");
  });

  it("filters by event_name option", async () => {
    const emitter = makeSym({
      id: "e3",
      name: "doWork",
      kind: "method",
      file: "components/Worker.php",
      start_line: 1,
      end_line: 10,
      source: `public function doWork() {
    $this->trigger('jobStart');
    $this->trigger('jobEnd');
    $this->trigger('jobProgress');
}`,
    });
    mockIndex([emitter]);

    const r = await tracePhpEvent("test", { event_name: "jobEnd" });
    expect(r.total).toBe(1);
    expect(r.events[0]?.event_name).toBe("jobEnd");
  });

  it("returns empty result for non-PHP symbols", async () => {
    const jsSym = makeSym({
      id: "js1",
      name: "emit",
      kind: "method",
      file: "src/emitter.ts",
      start_line: 1,
      end_line: 5,
      source: `emit() { this.trigger('event1'); }`,
    });
    mockIndex([jsSym]);

    const r = await tracePhpEvent("test");
    expect(r.total).toBe(0);
  });
});

describe("findPhpViews", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps $this->render('viewName') in controller action to view file path", async () => {
    const ctrl = makeSym({
      id: "c1",
      name: "SiteController",
      kind: "class",
      file: "controllers/SiteController.php",
      start_line: 1,
      end_line: 50,
      source: `class SiteController extends Controller { }`,
    });
    const action = makeSym({
      id: "a1",
      name: "actionIndex",
      kind: "method",
      file: "controllers/SiteController.php",
      start_line: 10,
      end_line: 15,
      source: `public function actionIndex() {
    return $this->render('index', ['data' => $data]);
}`,
      parent: "c1",
    });
    mockIndex([ctrl, action], [{ path: "views/site/index.php", language: "php" }]);

    const r = await findPhpViews("test");
    expect(r.total).toBe(1);
    expect(r.mappings[0]?.controller).toBe("SiteController");
    expect(r.mappings[0]?.action).toBe("actionIndex");
    expect(r.mappings[0]?.view_name).toBe("index");
    expect(r.mappings[0]?.view_file).toBe("views/site/index.php");
  });

  it("handles renderPartial / renderAjax / renderAsJson variants", async () => {
    const ctrl = makeSym({
      id: "c2",
      name: "UserController",
      kind: "class",
      file: "controllers/UserController.php",
      start_line: 1,
      end_line: 60,
      source: `class UserController extends Controller { }`,
    });
    const action = makeSym({
      id: "a2",
      name: "actionView",
      kind: "method",
      file: "controllers/UserController.php",
      start_line: 10,
      end_line: 25,
      source: `public function actionView() {
    $partial = $this->renderPartial('_form');
    $ajax = $this->renderAjax('_panel');
    $json = $this->renderAsJson('data');
}`,
      parent: "c2",
    });
    mockIndex([ctrl, action]);

    const r = await findPhpViews("test");
    // All three render flavors detected
    const viewNames = r.mappings.map((m) => m.view_name).sort();
    expect(viewNames).toEqual(["_form", "_panel", "data"]);
    // view_file is null because fixture index has no matching view files
    for (const m of r.mappings) {
      expect(m.view_file).toBeNull();
    }
  });

  it("applies controller filter option", async () => {
    const siteCtrl = makeSym({
      id: "c3",
      name: "SiteController",
      kind: "class",
      file: "controllers/SiteController.php",
      start_line: 1,
      end_line: 20,
      source: `class SiteController extends Controller { }`,
    });
    const siteAction = makeSym({
      id: "a3",
      name: "actionIndex",
      kind: "method",
      file: "controllers/SiteController.php",
      start_line: 5,
      end_line: 10,
      source: `public function actionIndex() { return $this->render('home'); }`,
      parent: "c3",
    });
    const userCtrl = makeSym({
      id: "c4",
      name: "UserController",
      kind: "class",
      file: "controllers/UserController.php",
      start_line: 1,
      end_line: 20,
      source: `class UserController extends Controller { }`,
    });
    const userAction = makeSym({
      id: "a4",
      name: "actionList",
      kind: "method",
      file: "controllers/UserController.php",
      start_line: 5,
      end_line: 10,
      source: `public function actionList() { return $this->render('list'); }`,
      parent: "c4",
    });
    mockIndex([siteCtrl, siteAction, userCtrl, userAction]);

    // Unfiltered: both controllers mapped
    const all = await findPhpViews("test");
    expect(all.total).toBe(2);

    // Filtered: only UserController's mapping
    const filtered = await findPhpViews("test", { controller: "User" });
    expect(filtered.total).toBe(1);
    expect(filtered.mappings[0]?.controller).toBe("UserController");
    expect(filtered.mappings[0]?.view_name).toBe("list");
  });

  it("ignores non-action methods (those not starting with 'action')", async () => {
    const ctrl = makeSym({
      id: "c5",
      name: "HelperController",
      kind: "class",
      file: "controllers/HelperController.php",
      start_line: 1,
      end_line: 50,
      source: `class HelperController extends Controller { }`,
    });
    const helper = makeSym({
      id: "h5",
      name: "formatName",
      kind: "method",
      file: "controllers/HelperController.php",
      start_line: 10,
      end_line: 15,
      source: `private function formatName($u) {
    return $this->render('should-be-ignored');
}`,
      parent: "c5",
    });
    mockIndex([ctrl, helper]);

    const r = await findPhpViews("test");
    expect(r.total).toBe(0);
  });

  it("ignores non-Controller classes", async () => {
    const model = makeSym({
      id: "m1",
      name: "User",
      kind: "class",
      file: "models/User.php",
      start_line: 1,
      end_line: 20,
      source: `class User extends ActiveRecord { }`,
    });
    const method = makeSym({
      id: "mm1",
      name: "actionBogus",
      kind: "method",
      file: "models/User.php",
      start_line: 5,
      end_line: 10,
      source: `public function actionBogus() { return $this->render('x'); }`,
      parent: "m1",
    });
    mockIndex([model, method]);

    const r = await findPhpViews("test");
    expect(r.total).toBe(0);
  });
});

describe("tracePhpEvent — Sprint 3 class const resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves Class::CONST_NAME to its string literal value in trigger()", async () => {
    const userClass = makeSym({
      id: "uc",
      name: "User",
      kind: "class",
      file: "models/User.php",
      start_line: 1,
      end_line: 50,
      source: `class User extends ActiveRecord { const EVENT_AFTER_LOGIN = 'afterLogin'; }`,
    });
    const constSym = makeSym({
      id: "uc-const",
      name: "EVENT_AFTER_LOGIN",
      kind: "constant",
      file: "models/User.php",
      start_line: 2,
      end_line: 2,
      source: `const EVENT_AFTER_LOGIN = 'afterLogin'`,
      parent: "uc",
    });
    const emitter = makeSym({
      id: "em",
      name: "login",
      kind: "method",
      file: "models/User.php",
      start_line: 10,
      end_line: 15,
      source: `public function login() { $this->trigger(User::EVENT_AFTER_LOGIN); }`,
    });
    mockIndex([userClass, constSym, emitter]);

    const r = await tracePhpEvent("test");
    // The const value 'afterLogin' should be the resolved event name in the
    // chain, not the raw "User::EVENT_AFTER_LOGIN" string.
    const chain = r.events.find((e) => e.event_name === "afterLogin");
    expect(chain).toBeDefined();
    expect(chain!.triggers.length).toBe(1);
  });

  it("resolves Class::CONST_NAME in Event::on(SomeClass::class, SomeClass::EVENT, ...)", async () => {
    const userClass = makeSym({
      id: "uc2",
      name: "User",
      kind: "class",
      file: "models/User.php",
      start_line: 1,
      end_line: 50,
      source: `class User extends ActiveRecord { const EVENT_AFTER_INSERT = 'afterInsert'; }`,
    });
    const constSym = makeSym({
      id: "uc2-const",
      name: "EVENT_AFTER_INSERT",
      kind: "constant",
      file: "models/User.php",
      start_line: 2,
      end_line: 2,
      source: `const EVENT_AFTER_INSERT = 'afterInsert'`,
      parent: "uc2",
    });
    const bootstrap = makeSym({
      id: "boot",
      name: "bootstrap",
      kind: "method",
      file: "components/Bootstrap.php",
      start_line: 5,
      end_line: 12,
      source: `public function bootstrap() {
        Event::on(User::class, User::EVENT_AFTER_INSERT, [SomeListener::class, 'handle']);
      }`,
    });
    mockIndex([userClass, constSym, bootstrap]);

    const r = await tracePhpEvent("test");
    const chain = r.events.find((e) => e.event_name === "afterInsert");
    expect(chain).toBeDefined();
    expect(chain!.listeners.length).toBe(1);
  });

  it("falls back to raw Class::CONST when constant cannot be resolved (vendor const)", async () => {
    // No class symbol in the index — simulating a const defined in vendor/.
    const emitter = makeSym({
      id: "em3",
      name: "login",
      kind: "method",
      file: "models/User.php",
      start_line: 10,
      end_line: 15,
      source: `public function login() { $this->trigger(Vendor::EXTERNAL_EVENT); }`,
    });
    mockIndex([emitter]);

    const r = await tracePhpEvent("test");
    // Should NOT silently drop the trigger — surface it under the unresolved key.
    const chain = r.events.find((e) => e.event_name === "Vendor::EXTERNAL_EVENT");
    expect(chain).toBeDefined();
    expect(chain!.triggers.length).toBe(1);
  });

  it("resolves namespaced Class::CONST references in triggers and listeners", async () => {
    const userClass = makeSym({
      id: "uc-ns",
      name: "User",
      kind: "class",
      file: "models/User.php",
      start_line: 1,
      end_line: 50,
      source: `namespace App\\Models;
class User extends ActiveRecord { const EVENT_AFTER_LOGIN = 'afterLogin'; }`,
    });
    const constSym = makeSym({
      id: "uc-ns-const",
      name: "EVENT_AFTER_LOGIN",
      kind: "constant",
      file: "models/User.php",
      start_line: 2,
      end_line: 2,
      source: `const EVENT_AFTER_LOGIN = 'afterLogin'`,
      parent: "uc-ns",
    });
    const emitter = makeSym({
      id: "em-ns",
      name: "login",
      kind: "method",
      file: "models/User.php",
      start_line: 10,
      end_line: 15,
      source: `public function login() {
        $this->trigger(App\\Models\\User::EVENT_AFTER_LOGIN);
      }`,
    });
    const listener = makeSym({
      id: "li-ns",
      name: "bootstrap",
      kind: "method",
      file: "components/Bootstrap.php",
      start_line: 5,
      end_line: 12,
      source: `public function bootstrap() {
        Event::on(\\App\\Models\\User::class, \\App\\Models\\User::EVENT_AFTER_LOGIN, [$this, 'handle']);
      }`,
    });
    mockIndex([userClass, constSym, emitter, listener]);

    const r = await tracePhpEvent("test");
    const chain = r.events.find((e) => e.event_name === "afterLogin");
    expect(chain).toBeDefined();
    expect(chain!.triggers).toHaveLength(1);
    expect(chain!.listeners).toHaveLength(1);
  });

  it("resolves imported event constant aliases without using ambiguous short-class fallbacks", async () => {
    const appUser = makeSym({
      id: "app-user",
      name: "User",
      kind: "class",
      file: "models/User.php",
      start_line: 1,
      end_line: 50,
      source: `<?php namespace App\\Models;
class User { const EVENT_AFTER_LOGIN = 'afterLogin'; }`,
    });
    const appConst = makeSym({
      id: "app-user-const",
      name: "EVENT_AFTER_LOGIN",
      kind: "constant",
      file: "models/User.php",
      start_line: 2,
      end_line: 2,
      source: `const EVENT_AFTER_LOGIN = 'afterLogin'`,
      parent: "app-user",
    });
    const adminUser = makeSym({
      id: "admin-user",
      name: "User",
      kind: "class",
      file: "admin/User.php",
      start_line: 1,
      end_line: 50,
      source: `<?php namespace Admin\\Models;
class User { const EVENT_AFTER_LOGIN = 'adminLogin'; }`,
    });
    const adminConst = makeSym({
      id: "admin-user-const",
      name: "EVENT_AFTER_LOGIN",
      kind: "constant",
      file: "admin/User.php",
      start_line: 2,
      end_line: 2,
      source: `const EVENT_AFTER_LOGIN = 'adminLogin'`,
      parent: "admin-user",
    });
    const bootstrapClass = makeSym({
      id: "boot-class",
      name: "Bootstrap",
      kind: "class",
      file: "components/Bootstrap.php",
      start_line: 1,
      end_line: 20,
      source: `<?php
namespace App\\Components;
use App\\Models\\{User as LoginUser};
class Bootstrap {}`,
    });
    const listener = makeSym({
      id: "boot-method",
      name: "bootstrap",
      kind: "method",
      file: "components/Bootstrap.php",
      start_line: 5,
      end_line: 12,
      source: `public function bootstrap() {
        $this->trigger(LoginUser::EVENT_AFTER_LOGIN);
        $this->trigger(User::EVENT_AFTER_LOGIN);
      }`,
      parent: "boot-class",
    });
    mockIndex([appUser, appConst, adminUser, adminConst, bootstrapClass, listener]);

    const r = await tracePhpEvent("test");
    expect(r.events.find((e) => e.event_name === "afterLogin")?.triggers).toHaveLength(1);
    expect(r.events.find((e) => e.event_name === "adminLogin")).toBeUndefined();
    expect(r.events.find((e) => e.event_name === "User::EVENT_AFTER_LOGIN")?.triggers).toHaveLength(1);
  });

  it("reads file headers for imports when method symbols contain only method bodies", async () => {
    const root = await mkdtemp(join(tmpdir(), "codesift-php-events-"));
    try {
      await mkdir(join(root, "components"), { recursive: true });
      await writeFile(
        join(root, "components", "Bootstrap.php"),
        `<?php
namespace App\\Components;
use App\\Models\\User as LoginUser;
class Bootstrap {
    public function bootstrap() {
        $this->trigger(LoginUser::EVENT_AFTER_LOGIN);
    }
}`,
      );

      const appUser = makeSym({
        id: "file-app-user",
        name: "User",
        kind: "class",
        file: "models/User.php",
        start_line: 1,
        end_line: 50,
        source: `<?php namespace App\\Models;
class User { const EVENT_AFTER_LOGIN = 'afterLogin'; }`,
      });
      const appConst = makeSym({
        id: "file-app-user-const",
        name: "EVENT_AFTER_LOGIN",
        kind: "constant",
        file: "models/User.php",
        start_line: 2,
        end_line: 2,
        source: `const EVENT_AFTER_LOGIN = 'afterLogin'`,
        parent: "file-app-user",
      });
      const listener = makeSym({
        id: "file-boot-method",
        name: "bootstrap",
        kind: "method",
        file: "components/Bootstrap.php",
        start_line: 5,
        end_line: 8,
        source: `public function bootstrap() {
        $this->trigger(LoginUser::EVENT_AFTER_LOGIN);
      }`,
      });
      mockIndex(
        [appUser, appConst, listener],
        [{ path: "components/Bootstrap.php", language: "php" }],
        root,
      );

      const r = await tracePhpEvent("test");
      expect(r.events.find((e) => e.event_name === "afterLogin")?.triggers).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("resolves a real global class constant when a namespaced short-name collision exists", async () => {
    const globalUser = makeSym({
      id: "global-user",
      name: "User",
      kind: "class",
      file: "User.php",
      start_line: 1,
      end_line: 20,
      source: `<?php class User { const EVENT_SAVE = 'globalSave'; }`,
    });
    const globalConst = makeSym({
      id: "global-user-const",
      name: "EVENT_SAVE",
      kind: "constant",
      file: "User.php",
      start_line: 1,
      end_line: 1,
      source: `const EVENT_SAVE = 'globalSave'`,
      parent: "global-user",
    });
    const appUser = makeSym({
      id: "app-user-save",
      name: "User",
      kind: "class",
      file: "models/User.php",
      start_line: 1,
      end_line: 20,
      source: `<?php namespace App\\Models; class User { const EVENT_SAVE = 'appSave'; }`,
    });
    const appConst = makeSym({
      id: "app-user-save-const",
      name: "EVENT_SAVE",
      kind: "constant",
      file: "models/User.php",
      start_line: 1,
      end_line: 1,
      source: `const EVENT_SAVE = 'appSave'`,
      parent: "app-user-save",
    });
    const emitter = makeSym({
      id: "global-emitter",
      name: "emit",
      kind: "method",
      file: "Emitter.php",
      start_line: 1,
      end_line: 5,
      source: `public function emit() { $this->trigger(User::EVENT_SAVE); }`,
    });
    mockIndex([globalUser, globalConst, appUser, appConst, emitter]);

    const r = await tracePhpEvent("test");
    expect(r.events.find((e) => e.event_name === "globalSave")?.triggers).toHaveLength(1);
    expect(r.events.find((e) => e.event_name === "appSave")).toBeUndefined();
  });

  it("reports degraded import context when indexed PHP files cannot be read", async () => {
    const root = await mkdtemp(join(tmpdir(), "codesift-php-events-missing-"));
    try {
      const emitter = makeSym({
        id: "missing-file-emitter",
        name: "emit",
        kind: "method",
        file: "missing/Emitter.php",
        start_line: 1,
        end_line: 5,
        source: `public function emit() { $this->trigger('eventName'); }`,
      });
      mockIndex([emitter], [{ path: "missing/Emitter.php", language: "php" }], root);

      const r = await tracePhpEvent("test");
      expect(r.events.find((e) => e.event_name === "eventName")?.triggers).toHaveLength(1);
      expect(r.warnings).toContain("Unable to read PHP file for import context: missing/Emitter.php");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("detects mixed-case PHP constant names in event references", async () => {
    const userClass = makeSym({
      id: "mixed-user",
      name: "User",
      kind: "class",
      file: "User.php",
      start_line: 1,
      end_line: 20,
      source: `<?php class User { const eventAfterLogin = 'afterLogin'; }`,
    });
    const constSym = makeSym({
      id: "mixed-user-const",
      name: "eventAfterLogin",
      kind: "constant",
      file: "User.php",
      start_line: 1,
      end_line: 1,
      source: `const eventAfterLogin = 'afterLogin'`,
      parent: "mixed-user",
    });
    const emitter = makeSym({
      id: "mixed-emitter",
      name: "emit",
      kind: "method",
      file: "Emitter.php",
      start_line: 1,
      end_line: 5,
      source: `public function emit() { $this->trigger(User::eventAfterLogin); }`,
    });
    mockIndex([userClass, constSym, emitter]);

    const r = await tracePhpEvent("test");
    expect(r.events.find((e) => e.event_name === "afterLogin")?.triggers).toHaveLength(1);
  });

  it("resolves relative qualified event class names and namespace aliases", async () => {
    const localEventClass = makeSym({
      id: "local-event-user",
      name: "User",
      kind: "class",
      file: "controllers/Events/User.php",
      start_line: 1,
      end_line: 20,
      source: `<?php namespace App\\Controllers\\Events; class User { const EVENT_LOGIN = 'localLogin'; }`,
    });
    const localConst = makeSym({
      id: "local-event-user-const",
      name: "EVENT_LOGIN",
      kind: "constant",
      file: "controllers/Events/User.php",
      start_line: 1,
      end_line: 1,
      source: `const EVENT_LOGIN = 'localLogin'`,
      parent: "local-event-user",
    });
    const modelUser = makeSym({
      id: "model-user-alias",
      name: "User",
      kind: "class",
      file: "models/User.php",
      start_line: 1,
      end_line: 20,
      source: `<?php namespace App\\Models; class User { const EVENT_LOGIN = 'modelLogin'; }`,
    });
    const modelConst = makeSym({
      id: "model-user-alias-const",
      name: "EVENT_LOGIN",
      kind: "constant",
      file: "models/User.php",
      start_line: 1,
      end_line: 1,
      source: `const EVENT_LOGIN = 'modelLogin'`,
      parent: "model-user-alias",
    });
    const controllerClass = makeSym({
      id: "auth-controller",
      name: "AuthController",
      kind: "class",
      file: "controllers/AuthController.php",
      start_line: 1,
      end_line: 30,
      source: `<?php
namespace App\\Controllers;
use App\\Models as M;
class AuthController {}`,
    });
    const action = makeSym({
      id: "auth-action",
      name: "actionLogin",
      kind: "method",
      file: "controllers/AuthController.php",
      start_line: 5,
      end_line: 10,
      source: `public function actionLogin() {
        $this->trigger(Events\\User::EVENT_LOGIN);
        $this->trigger(M\\User::EVENT_LOGIN);
      }`,
      parent: "auth-controller",
    });
    mockIndex([localEventClass, localConst, modelUser, modelConst, controllerClass, action]);

    const r = await tracePhpEvent("test");
    expect(r.events.find((e) => e.event_name === "localLogin")?.triggers).toHaveLength(1);
    expect(r.events.find((e) => e.event_name === "modelLogin")?.triggers).toHaveLength(1);
  });
});

describe("findPhpViews — Sprint 8 extensions (kind, layout, widgets, asset bundles, aliases)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("captures render kind for Partial / Ajax / AsJson / File flavors", async () => {
    const ctrl = makeSym({
      id: "ctrl-rk",
      name: "RKController",
      kind: "class",
      file: "controllers/RKController.php",
      start_line: 1,
      end_line: 60,
      source: `class RKController extends Controller { }`,
    });
    const action = makeSym({
      id: "act-rk",
      name: "actionMixed",
      kind: "method",
      file: "controllers/RKController.php",
      start_line: 10,
      end_line: 20,
      source: `public function actionMixed() {
        $a = $this->render('full-view');
        $b = $this->renderPartial('_partial');
        $c = $this->renderAjax('_panel');
        $d = $this->renderAsJson('payload-template');
        $e = $this->renderFile('@app/views/raw.php');
      }`,
      parent: "ctrl-rk",
    });
    mockIndex([ctrl, action]);

    const r = await findPhpViews("test");
    const kinds = r.mappings.map((m) => m.render_kind).sort();
    // 'json' captures the AsJson form regardless of arg shape
    expect(kinds).toContain("full");
    expect(kinds).toContain("partial");
    expect(kinds).toContain("ajax");
    expect(kinds).toContain("json");
    expect(kinds).toContain("file");
  });

  it("captures path_alias when render uses @alias prefix", async () => {
    const ctrl = makeSym({
      id: "ctrl-al",
      name: "AliasController",
      kind: "class",
      file: "controllers/AliasController.php",
      start_line: 1,
      end_line: 30,
      source: `class AliasController extends Controller { }`,
    });
    const action = makeSym({
      id: "act-al",
      name: "actionShared",
      kind: "method",
      file: "controllers/AliasController.php",
      start_line: 5,
      end_line: 8,
      source: `public function actionShared() { return $this->render('@app/views/shared/banner'); }`,
      parent: "ctrl-al",
    });
    mockIndex([ctrl, action]);

    const r = await findPhpViews("test");
    expect(r.mappings).toHaveLength(1);
    expect(r.mappings[0]!.path_alias).toBe("@app");
  });

  it("resolves Yii absolute view names under views/", async () => {
    const ctrl = makeSym({
      id: "ctrl-abs-view",
      name: "SiteController",
      kind: "class",
      file: "controllers/SiteController.php",
      start_line: 1,
      end_line: 30,
      source: `class SiteController extends Controller { }`,
    });
    const action = makeSym({
      id: "act-abs-view",
      name: "actionIndex",
      kind: "method",
      file: "controllers/SiteController.php",
      start_line: 5,
      end_line: 8,
      source: `public function actionIndex() { return $this->render('/site/index'); }`,
      parent: "ctrl-abs-view",
    });
    mockIndex([ctrl, action], [{ path: "views/site/index.php", language: "php" }]);

    const r = await findPhpViews("test");
    expect(r.mappings).toHaveLength(1);
    expect(r.mappings[0]!.view_file).toBe("views/site/index.php");
  });

  it("returns the indexed file path when a view candidate matches by suffix", async () => {
    const ctrl = makeSym({
      id: "ctrl-nested-app-view",
      name: "SiteController",
      kind: "class",
      file: "frontend/controllers/SiteController.php",
      start_line: 1,
      end_line: 30,
      source: `class SiteController extends Controller { }`,
    });
    const action = makeSym({
      id: "act-nested-app-view",
      name: "actionIndex",
      kind: "method",
      file: "frontend/controllers/SiteController.php",
      start_line: 5,
      end_line: 8,
      source: `public function actionIndex() { return $this->render('/site/index'); }`,
      parent: "ctrl-nested-app-view",
    });
    mockIndex([ctrl, action], [{ path: "frontend/views/site/index.php", language: "php" }]);

    const r = await findPhpViews("test");
    expect(r.mappings).toHaveLength(1);
    expect(r.mappings[0]!.view_file).toBe("frontend/views/site/index.php");
  });

  it("prefers module view roots for single-slash absolute view names", async () => {
    const ctrl = makeSym({
      id: "ctrl-module-view",
      name: "ReportController",
      kind: "class",
      file: "modules/admin/controllers/ReportController.php",
      start_line: 1,
      end_line: 30,
      source: `class ReportController extends Controller { }`,
    });
    const action = makeSym({
      id: "act-module-view",
      name: "actionIndex",
      kind: "method",
      file: "modules/admin/controllers/ReportController.php",
      start_line: 5,
      end_line: 8,
      source: `public function actionIndex() { return $this->render('/report/index'); }`,
      parent: "ctrl-module-view",
    });
    mockIndex(
      [ctrl, action],
      [
        { path: "views/report/index.php", language: "php" },
        { path: "modules/admin/views/report/index.php", language: "php" },
      ],
    );

    const r = await findPhpViews("test");
    expect(r.mappings).toHaveLength(1);
    expect(r.mappings[0]!.view_file).toBe("modules/admin/views/report/index.php");
  });

  it("resolves single-segment module absolute view names against the module root", async () => {
    const ctrl = makeSym({
      id: "ctrl-module-index",
      name: "ReportController",
      kind: "class",
      file: "modules/admin/controllers/ReportController.php",
      start_line: 1,
      end_line: 30,
      source: `class ReportController extends Controller { }`,
    });
    const action = makeSym({
      id: "act-module-index",
      name: "actionIndex",
      kind: "method",
      file: "modules/admin/controllers/ReportController.php",
      start_line: 5,
      end_line: 8,
      source: `public function actionIndex() { return $this->render('/index'); }`,
      parent: "ctrl-module-index",
    });
    mockIndex([ctrl, action], [{ path: "modules/admin/views/index.php", language: "php" }]);

    const r = await findPhpViews("test");
    expect(r.mappings).toHaveLength(1);
    expect(r.mappings[0]!.view_file).toBe("modules/admin/views/index.php");
  });

  it("resolves the longest configured Yii path alias prefix", async () => {
    const root = await mkdtemp(join(tmpdir(), "codesift-php-views-"));
    try {
      await mkdir(join(root, "config"), { recursive: true });
      await writeFile(
        join(root, "config", "web.php"),
        `<?php return ['aliases' => ['@frontend/views' => 'frontend/views']];`,
      );

      const ctrl = makeSym({
        id: "ctrl-al-long",
        name: "AliasController",
        kind: "class",
        file: "controllers/AliasController.php",
        start_line: 1,
        end_line: 30,
        source: `class AliasController extends Controller { }`,
      });
      const action = makeSym({
        id: "act-al-long",
        name: "actionShared",
        kind: "method",
        file: "controllers/AliasController.php",
        start_line: 5,
        end_line: 8,
        source: `public function actionShared() { return $this->render('@frontend/views/site/index'); }`,
        parent: "ctrl-al-long",
      });
      mockIndex(
        [ctrl, action],
        [
          { path: "config/web.php", language: "php" },
          { path: "frontend/views/site/index.php", language: "php" },
        ],
        root,
      );

      const r = await findPhpViews("test");
      expect(r.mappings).toHaveLength(1);
      expect(r.mappings[0]!.path_alias).toBe("@frontend/views");
      expect(r.mappings[0]!.view_file).toBe("frontend/views/site/index.php");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("captures controller-wide $layout property and per-action override", async () => {
    const ctrl = makeSym({
      id: "ctrl-lay",
      name: "AdminController",
      kind: "class",
      file: "controllers/AdminController.php",
      start_line: 1,
      end_line: 30,
      source: `class AdminController extends Controller {
        public $layout = 'admin';
        public function actionSettings() {
          $this->layout = '@app/views/layouts/wide';
          return $this->render('settings');
        }
      }`,
    });
    const action = makeSym({
      id: "act-lay",
      name: "actionSettings",
      kind: "method",
      file: "controllers/AdminController.php",
      start_line: 4,
      end_line: 7,
      source: `public function actionSettings() {
          $this->layout = '@app/views/layouts/wide';
          return $this->render('settings');
        }`,
      parent: "ctrl-lay",
    });
    mockIndex([ctrl, action]);

    const r = await findPhpViews("test");
    expect(r.layouts).toHaveLength(2);
    const propLayout = r.layouts.find((l) => l.action === null);
    const actionLayout = r.layouts.find((l) => l.action === "actionSettings");
    expect(propLayout!.layout).toBe("admin");
    expect(actionLayout!.layout).toBe("@app/views/layouts/wide");
  });

  it("collects widget references with caller class + method", async () => {
    const ctrl = makeSym({
      id: "ctrl-w",
      name: "PostController",
      kind: "class",
      file: "controllers/PostController.php",
      start_line: 1,
      end_line: 30,
      source: `class PostController extends Controller { }`,
    });
    const action = makeSym({
      id: "act-w",
      name: "actionList",
      kind: "method",
      file: "controllers/PostController.php",
      start_line: 5,
      end_line: 10,
      source: `public function actionList() {
        $form = ActiveForm::begin();
        echo GridView::widget(['dataProvider' => $dp]);
        ActiveForm::end();
      }`,
      parent: "ctrl-w",
    });
    mockIndex([ctrl, action]);

    const r = await findPhpViews("test");
    expect(r.widgets.length).toBeGreaterThanOrEqual(2);
    const af = r.widgets.find((w) => w.widget === "ActiveForm" && w.kind === "begin");
    const gv = r.widgets.find((w) => w.widget === "GridView" && w.kind === "widget");
    expect(af).toBeDefined();
    expect(gv).toBeDefined();
    expect(af!.caller_class).toBe("PostController");
    expect(af!.caller_method).toBe("actionList");
  });

  it("collects AssetBundle::register() call sites", async () => {
    const view = makeSym({
      id: "view-fn",
      name: "_renderTopOfFile",
      kind: "function",
      file: "views/site/index.php",
      start_line: 1,
      end_line: 5,
      source: `<?php
        AppAsset::register($this);
        AdminAsset::register($this);
      `,
    });
    mockIndex([view]);

    const r = await findPhpViews("test");
    expect(r.asset_bundles.length).toBe(2);
    expect(r.asset_bundles.map((a) => a.bundle).sort()).toEqual([
      "AdminAsset",
      "AppAsset",
    ]);
  });

  it("collects widgets and asset bundles from raw view files with no symbols", async () => {
    const root = await mkdtemp(join(tmpdir(), "codesift-raw-php-views-"));
    try {
      await mkdir(join(root, "views", "site"), { recursive: true });
      await writeFile(
        join(root, "views", "site", "index.php"),
        `<?php
        ActiveForm::begin();
        AppAsset::register($this);
        ActiveForm::end();
        `,
      );
      mockIndex([], [{ path: "views/site/index.php", language: "php" }], root);

      const r = await findPhpViews("test");
      expect(r.widgets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            widget: "ActiveForm",
            file: "views/site/index.php",
            kind: "begin",
          }),
        ]),
      );
      expect(r.asset_bundles).toEqual([
        expect.objectContaining({
          bundle: "AppAsset",
          file: "views/site/index.php",
        }),
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("respects include_widgets=false / include_asset_bundles=false flags", async () => {
    const ctrl = makeSym({
      id: "ctrl-skip",
      name: "SkipController",
      kind: "class",
      file: "controllers/SkipController.php",
      start_line: 1,
      end_line: 20,
      source: `class SkipController extends Controller { }`,
    });
    const action = makeSym({
      id: "act-skip",
      name: "actionFoo",
      kind: "method",
      file: "controllers/SkipController.php",
      start_line: 5,
      end_line: 10,
      source: `public function actionFoo() {
        ActiveForm::begin();
        AppAsset::register($this);
      }`,
      parent: "ctrl-skip",
    });
    mockIndex([ctrl, action]);

    const r = await findPhpViews("test", {
      include_widgets: false,
      include_asset_bundles: false,
    });
    expect(r.widgets).toHaveLength(0);
    expect(r.asset_bundles).toHaveLength(0);
  });
});
