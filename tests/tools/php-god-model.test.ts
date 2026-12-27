import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the two modules that findPhpGodModel depends on so we can feed
// fabricated models + a matching symbol index without touching the filesystem.
// Converted tools read through the narrow accessors (ADR-004 stage 2); the helper derives them all
// from this one getCodeIndex stub so the fixture cannot drift between shapes.
vi.mock("../../src/tools/index-tools.js", async () => {
  const { withDerivedIndexAccessors } = await import("../helpers/index-accessors-from-fixture.js");
  return withDerivedIndexAccessors({ getCodeIndex: vi.fn() });
});

import { getCodeIndex } from "../../src/tools/index-tools.js";
import { findPhpGodModel, } from "../../src/tools/php-tools.js";

function makeClassSym(name: string, file: string, startLine: number, endLine: number, source?: string) {
  return {
    id: `${file}:${name}:${startLine}`,
    repo: "test",
    name,
    kind: "class" as const,
    file,
    start_line: startLine,
    end_line: endLine,
    start_byte: 0,
    end_byte: 0,
    source: source ?? `class ${name} extends ActiveRecord {}`,
    tokens: [name.toLowerCase()],
  };
}

function makePlainClassSym(name: string, file: string, startLine: number, endLine: number) {
  // Non-AR service/component class — no `extends ActiveRecord` anywhere.
  return makeClassSym(name, file, startLine, endLine, `class ${name} { public function hello() {} }`);
}

function makeMethodSym(name: string, parent: string, file: string, startLine: number) {
  return {
    id: `${file}:${name}:${startLine}`,
    repo: "test",
    name,
    kind: "method" as const,
    file,
    start_line: startLine,
    end_line: startLine + 3,
    start_byte: 0,
    end_byte: 0,
    source: `public function ${name}() {}`,
    tokens: [name.toLowerCase()],
    parent,
  };
}

describe("findPhpGodModel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("flags models over method threshold", async () => {
    const classA = makeClassSym("ModelA", "models/ModelA.php", 1, 401);
    const methodsA = Array.from({ length: 60 }, (_, i) =>
      makeMethodSym(`method${i}`, classA.id, "models/ModelA.php", 10 + i),
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp/test",
      symbols: [classA, ...methodsA],
      files: [{ path: "models/ModelA.php", language: "php", symbol_count: 61, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 61,
      file_count: 1,
    });

    const r = await findPhpGodModel("test");
    expect(r.total).toBeGreaterThanOrEqual(1);
    const a = r.models.find((m) => m.name === "ModelA");
    expect(a).toBeDefined();
    expect(a!.method_count).toBe(60);
    expect(a!.reasons.some((x) => x.includes("methods"))).toBe(true);
  });

  it("flags models over line threshold even with few methods", async () => {
    const bigClass = makeClassSym("BigModel", "models/BigModel.php", 1, 650);
    const fewMethods = Array.from({ length: 10 }, (_, i) =>
      makeMethodSym(`small${i}`, bigClass.id, "models/BigModel.php", 10 + i),
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp/test",
      symbols: [bigClass, ...fewMethods],
      files: [{ path: "models/BigModel.php", language: "php", symbol_count: 11, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 11,
      file_count: 1,
    });

    const r = await findPhpGodModel("test");
    const big = r.models.find((m) => m.name === "BigModel");
    expect(big).toBeDefined();
    expect(big!.line_count).toBe(649);
    expect(big!.reasons.some((x) => x.includes("lines"))).toBe(true);
  });

  it("does not flag healthy models", async () => {
    const okClass = makeClassSym("OkModel", "models/OkModel.php", 1, 150);
    const okMethods = Array.from({ length: 10 }, (_, i) =>
      makeMethodSym(`ok${i}`, okClass.id, "models/OkModel.php", 10 + i),
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp/test",
      symbols: [okClass, ...okMethods],
      files: [{ path: "models/OkModel.php", language: "php", symbol_count: 11, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 11,
      file_count: 1,
    });

    const r = await findPhpGodModel("test");
    expect(r.models.find((m) => m.name === "OkModel")).toBeUndefined();
  });

  it("respects custom thresholds", async () => {
    const cls = makeClassSym("Small", "models/Small.php", 1, 60);
    const methods = Array.from({ length: 12 }, (_, i) =>
      makeMethodSym(`m${i}`, cls.id, "models/Small.php", 5 + i),
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp/test",
      symbols: [cls, ...methods],
      files: [{ path: "models/Small.php", language: "php", symbol_count: 13, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 13,
      file_count: 1,
    });

    // Default thresholds → not flagged
    const defaultR = await findPhpGodModel("test");
    expect(defaultR.models.find((m) => m.name === "Small")).toBeUndefined();

    // Lowered threshold → flagged
    const tightR = await findPhpGodModel("test", { min_methods: 10 });
    const hit = tightR.models.find((m) => m.name === "Small");
    expect(hit).toBeDefined();
    expect(hit!.reasons.some((x) => x.includes("methods: 12 > 10"))).toBe(true);
  });

  it("reports duplicate class names in different files separately", async () => {
    const survey1 = makeClassSym("Survey", "models/Survey.php", 1, 700);
    const survey2 = makeClassSym("Survey", "models/Survey copy.php", 1, 700);
    const ms1 = Array.from({ length: 60 }, (_, i) =>
      makeMethodSym(`m${i}`, survey1.id, "models/Survey.php", 10 + i),
    );
    const ms2 = Array.from({ length: 60 }, (_, i) =>
      makeMethodSym(`m${i}`, survey2.id, "models/Survey copy.php", 10 + i),
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp/test",
      symbols: [survey1, survey2, ...ms1, ...ms2],
      files: [
        { path: "models/Survey.php", language: "php", symbol_count: 61, last_modified: 0 },
        { path: "models/Survey copy.php", language: "php", symbol_count: 61, last_modified: 0 },
      ],
      created_at: 0,
      updated_at: 0,
      symbol_count: 122,
      file_count: 2,
    });

    const r = await findPhpGodModel("test");
    const surveys = r.models.filter((m) => m.name === "Survey");
    expect(surveys).toHaveLength(2);
    const paths = surveys.map((s) => s.file).sort();
    expect(paths).toEqual(["models/Survey copy.php", "models/Survey.php"]);
  });
});

describe("findPhpGodModel — scope: 'all'", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("flags non-AR service class with too many methods when scope=all", async () => {
    const svc = makePlainClassSym("ReportService", "services/ReportService.php", 1, 801);
    const methods = Array.from({ length: 60 }, (_, i) =>
      makeMethodSym(`process${i}`, svc.id, "services/ReportService.php", 10 + i),
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp/test",
      symbols: [svc, ...methods],
      files: [{ path: "services/ReportService.php", language: "php", symbol_count: 61, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 61,
      file_count: 1,
    });

    const r = await findPhpGodModel("test", { scope: "all" });
    const hit = r.models.find((m) => m.name === "ReportService");
    expect(hit).toBeDefined();
    expect(hit!.method_count).toBe(60);
    expect(hit!.line_count).toBe(800);
    expect(hit!.relation_count).toBe(0); // non-AR
    expect(hit!.reasons.some((x) => x.includes("methods: 60 > 50"))).toBe(true);
    expect(hit!.reasons.some((x) => x.includes("lines: 800 > 500"))).toBe(true);
  });

  it("does NOT flag the same non-AR service under default scope (activerecord-only)", async () => {
    const svc = makePlainClassSym("ReportService", "services/ReportService.php", 1, 801);
    const methods = Array.from({ length: 60 }, (_, i) =>
      makeMethodSym(`process${i}`, svc.id, "services/ReportService.php", 10 + i),
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp/test",
      symbols: [svc, ...methods],
      files: [{ path: "services/ReportService.php", language: "php", symbol_count: 61, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 61,
      file_count: 1,
    });

    const r = await findPhpGodModel("test"); // default scope
    expect(r.models.find((m) => m.name === "ReportService")).toBeUndefined();
  });

  it("respects custom min_methods threshold in scope=all", async () => {
    const svc = makePlainClassSym("SmallService", "services/Small.php", 1, 100);
    const methods = Array.from({ length: 12 }, (_, i) =>
      makeMethodSym(`m${i}`, svc.id, "services/Small.php", 5 + i),
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp/test",
      symbols: [svc, ...methods],
      files: [{ path: "services/Small.php", language: "php", symbol_count: 13, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 13,
      file_count: 1,
    });

    // Default thresholds → not flagged
    const defaultR = await findPhpGodModel("test", { scope: "all" });
    expect(defaultR.models.find((m) => m.name === "SmallService")).toBeUndefined();

    // Lowered threshold → flagged
    const tightR = await findPhpGodModel("test", { scope: "all", min_methods: 10 });
    const hit = tightR.models.find((m) => m.name === "SmallService");
    expect(hit).toBeDefined();
    expect(hit!.reasons.some((x) => x.includes("methods: 12 > 10"))).toBe(true);
  });

  it("does NOT flag tiny non-AR class even with scope=all", async () => {
    const svc = makePlainClassSym("TinyHelper", "helpers/Tiny.php", 1, 50);
    const methods = Array.from({ length: 3 }, (_, i) =>
      makeMethodSym(`m${i}`, svc.id, "helpers/Tiny.php", 5 + i),
    );

    vi.mocked(getCodeIndex).mockResolvedValue({
      repo: "test",
      root: "/tmp/test",
      symbols: [svc, ...methods],
      files: [{ path: "helpers/Tiny.php", language: "php", symbol_count: 4, last_modified: 0 }],
      created_at: 0,
      updated_at: 0,
      symbol_count: 4,
      file_count: 1,
    });

    const r = await findPhpGodModel("test", { scope: "all" });
    expect(r.models.find((m) => m.name === "TinyHelper")).toBeUndefined();
  });
});
