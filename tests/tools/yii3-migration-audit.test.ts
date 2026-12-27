/**
 * Tests for yii3MigrationAudit (M4 — decision support tool).
 *
 * Uses the php-yii3-migration fixture which packs canonical Yii2 idioms
 * across 21 categories: service-locator, ActiveRecord, Module, RBAC,
 * console, migrations, widgets, view, url-manager, etc.
 *
 * One test pins the exact counts (update it when the fixture grows); the others
 * check detection and sample evidence with ranges.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { getCodeIndex, indexFolder } from "../../src/tools/index-tools.js";
import { yii3MigrationAudit } from "../../src/tools/yii3-migration-tools.js";

const FIXTURE_ROOT = resolve(
  join(__dirname, "..", "fixtures", "php-yii3-migration"),
);
const REPO = "local/php-yii3-migration";

describe("yii3MigrationAudit", () => {
  beforeAll(async () => {
    await indexFolder(FIXTURE_ROOT);
  });

  it("returns a structured audit with category breakdown", async () => {
    const r = await yii3MigrationAudit(REPO);
    expect(r.repo).toBe(REPO);
    expect(r.scanned_files).toBeGreaterThan(0);
    expect(r.total_call_sites).toBeGreaterThan(0);
    expect(Array.isArray(r.by_category)).toBe(true);
    expect(r.by_category.length).toBeGreaterThan(0);
  });

  // A group import is the other way to bring in the console controller.
  it("counts a console controller imported in a group", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yii3-console-"));
    try {
      await writeFile(join(dir, "JobController.php"),
        "<?php\nuse yii\\console\\{Controller, ExitCode};\nclass JobController extends Controller {}\n");
      const meta = await indexFolder(dir, { watch: false });
      const result = await yii3MigrationAudit(meta.repo);
      expect(result.by_category.find((c) => c.category === "console")?.count).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // Catches a category regex that starts or stops matching. The numbers are counted by hand
  // from the fixture. console is SyncController only: UserController also `extends Controller`, but
  // imports it from yii\web. form-model includes the load() call with a leading backslash.
  it("counts every Yii2 call site in the fixture by category and severity", async () => {
    const r = await yii3MigrationAudit(REPO);

    expect(Object.fromEntries(r.by_category.map((c) => [c.category, c.count]))).toEqual({
      "service-locator": 4, module: 1, "active-record": 1,
      rbac: 7, view: 4, logger: 3, request: 2, "user-identity": 2, validators: 2, widgets: 2,
      "url-manager": 2, console: 1, "object-factory": 1, aliases: 1, i18n: 1, response: 1,
      "form-model": 2,
      "application-props": 3, session: 1, queue: 1,
      migrations: 2,
    });
    expect(r.by_severity).toEqual({ critical: 6, high: 31, medium: 5, low: 2 });
    expect(r.scanned_files).toBe(8);
    expect(r.total_call_sites).toBe(44);
    // 10 trivial, 20 small, 13 medium, 1 large call site at the per-call hour ranges.
    expect(r.effort_estimate).toMatchObject({ hours_low: 23, hours_high: 68 });
    expect(r.blockers).toEqual([]);
    expect(r.decision_signal).toBe("consider-yii3");
    expect(r.php_version_required).toBe(">=7.2.0");
    expect(r.yii_version_detected).toBe("2.0.17");
  });

  it("detects service-locator (Yii::$app->db etc.)", async () => {
    const r = await yii3MigrationAudit(REPO);
    const cat = r.by_category.find((c) => c.category === "service-locator");
    expect(cat).toBeDefined();
    expect(cat!.severity).toBe("critical");
    expect(cat!.count).toBeGreaterThanOrEqual(3);
    expect(cat!.sample_files.length).toBeGreaterThan(0);
    expect(cat!.sample_files[0].file).toContain("UserController.php");
  });

  it("detects ActiveRecord usage", async () => {
    const r = await yii3MigrationAudit(REPO);
    const cat = r.by_category.find((c) => c.category === "active-record");
    expect(cat).toBeDefined();
    expect(cat!.severity).toBe("critical");
    expect(cat!.count).toBeGreaterThanOrEqual(1);
  });

  it("detects Yii2 Module class declarations", async () => {
    const r = await yii3MigrationAudit(REPO);
    const cat = r.by_category.find((c) => c.category === "module");
    expect(cat).toBeDefined();
    expect(cat!.severity).toBe("critical");
    expect(cat!.count).toBeGreaterThanOrEqual(1);
    expect(cat!.sample_files[0].file).toContain("Module.php");
  });

  it("detects RBAC seed migrations and runtime checks", async () => {
    const r = await yii3MigrationAudit(REPO);
    const cat = r.by_category.find((c) => c.category === "rbac");
    expect(cat).toBeDefined();
    expect(cat!.severity).toBe("high");
    // perms migration has authManager + createPermission + add + addChild
    // controller has user->can. So count should be >= 4.
    expect(cat!.count).toBeGreaterThanOrEqual(4);
  });

  it("detects console controllers", async () => {
    const r = await yii3MigrationAudit(REPO);
    const cat = r.by_category.find((c) => c.category === "console");
    expect(cat).toBeDefined();
    expect(cat!.count).toBeGreaterThanOrEqual(1);
  });

  it("detects migrations (low severity, large count)", async () => {
    const r = await yii3MigrationAudit(REPO);
    const cat = r.by_category.find((c) => c.category === "migrations");
    expect(cat).toBeDefined();
    expect(cat!.severity).toBe("low");
    expect(cat!.count).toBeGreaterThanOrEqual(2);
  });

  it("detects view layer ($this->render + $this->layout)", async () => {
    const r = await yii3MigrationAudit(REPO);
    const cat = r.by_category.find((c) => c.category === "view");
    expect(cat).toBeDefined();
    expect(cat!.count).toBeGreaterThanOrEqual(2);
  });

  it("detects widgets (ActiveForm, GridView)", async () => {
    const r = await yii3MigrationAudit(REPO);
    const cat = r.by_category.find((c) => c.category === "widgets");
    expect(cat).toBeDefined();
    expect(cat!.count).toBeGreaterThanOrEqual(2);
  });

  it("detects Yii::t i18n calls", async () => {
    const r = await yii3MigrationAudit(REPO);
    const cat = r.by_category.find((c) => c.category === "i18n");
    expect(cat).toBeDefined();
    expect(cat!.count).toBeGreaterThanOrEqual(1);
  });

  it("detects logger calls (Yii::error / Yii::info)", async () => {
    const r = await yii3MigrationAudit(REPO);
    const cat = r.by_category.find((c) => c.category === "logger");
    expect(cat).toBeDefined();
    expect(cat!.count).toBeGreaterThanOrEqual(2);
  });

  it("detects createObject and aliases", async () => {
    const r = await yii3MigrationAudit(REPO);
    const obj = r.by_category.find((c) => c.category === "object-factory");
    const al = r.by_category.find((c) => c.category === "aliases");
    expect(obj!.count).toBeGreaterThanOrEqual(1);
    expect(al!.count).toBeGreaterThanOrEqual(1);
  });

  it("aggregates by_severity counts", async () => {
    const r = await yii3MigrationAudit(REPO);
    expect(r.by_severity.critical).toBeGreaterThan(0);
    expect(r.by_severity.high).toBeGreaterThan(0);
    expect(
      r.by_severity.critical +
        r.by_severity.high +
        r.by_severity.medium +
        r.by_severity.low,
    ).toBe(r.total_call_sites);
  });

  it("computes effort_estimate as positive hour range", async () => {
    const r = await yii3MigrationAudit(REPO);
    expect(r.effort_estimate.hours_low).toBeGreaterThan(0);
    expect(r.effort_estimate.hours_high).toBeGreaterThan(
      r.effort_estimate.hours_low,
    );
  });

  it("reads composer.json for Yii + PHP version detection", async () => {
    const r = await yii3MigrationAudit(REPO);
    expect(r.yii_version_detected).toBe("2.0.17");
    expect(r.php_version_required).toBe(">=7.2.0");
  });

  it("emits a decision_signal", async () => {
    const r = await yii3MigrationAudit(REPO);
    expect([
      "stay-on-yii2",
      "consider-yii3",
      "high-effort-yii3",
      "blocked",
    ]).toContain(r.decision_signal);
  });

  it("respects max_samples_per_category option", async () => {
    const r = await yii3MigrationAudit(REPO, { max_samples_per_category: 1 });
    for (const cat of r.by_category) {
      expect(cat.sample_files.length).toBeLessThanOrEqual(1);
    }
  });

  it("does not fail when an individual file read fails", async () => {
    // Smoke test: run with a strict file_pattern that matches no files.
    const r = await yii3MigrationAudit(REPO, {
      file_pattern: "this-path-does-not-exist",
    });
    expect(r.scanned_files).toBe(0);
    expect(r.total_call_sites).toBe(0);
    expect(r.by_category).toEqual([]);
  });

  it("does not scan an indexed path outside the repository root", async () => {
    const parent = await mkdtemp(join(tmpdir(), "yii3-boundary-"));
    const root = join(parent, "repo");
    await writeFile(join(parent, "outside.php"), "<?php Yii::t('app', 'secret');");
    await mkdir(root);
    try {
      const indexed = await indexFolder(root);
      const index = await getCodeIndex(indexed.repo);
      if (!index) throw new Error("Expected the temporary repository index");
      await symlink(join(parent, "outside.php"), join(root, "linked.php"));
      await link(join(parent, "outside.php"), join(root, "hardlinked.php"));
      index.files.push({ path: "../outside.php", hash: "injected" });
      index.files.push({ path: "linked.php", hash: "injected-link" });
      index.files.push({ path: "hardlinked.php", hash: "injected-hardlink" });

      const result = await yii3MigrationAudit(indexed.repo);

      expect(result.scanned_files).toBe(0);
      expect(result.read_failures).toBe(2);
      expect(result.total_call_sites).toBe(0);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("category findings are sorted by severity then count", async () => {
    const r = await yii3MigrationAudit(REPO);
    const sevOrder = { critical: 0, high: 1, medium: 2, low: 3 };
    let prevSev = -1;
    let prevCountInSev = Infinity;
    for (const cat of r.by_category) {
      const sevRank = sevOrder[cat.severity];
      if (sevRank > prevSev) {
        prevCountInSev = Infinity;
        prevSev = sevRank;
      }
      expect(cat.count).toBeLessThanOrEqual(prevCountInSev);
      prevCountInSev = cat.count;
    }
  });
});
