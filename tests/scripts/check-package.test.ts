import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkBundledDependencies, checkRepairAudit, compareProductionAudits, packedCli,
} from "../../scripts/check-package.mjs";

function audit(name: string, sources: number[], severity = "moderate") {
  return {
    auditReportVersion: 2,
    vulnerabilities: {
      [name]: { severity, via: sources.map((source) => ({ source, severity })) },
      parent: { severity, via: [name] },
    },
    metadata: { vulnerabilities: { total: 2 } },
  };
}

const clean = {
  auditReportVersion: 2,
  vulnerabilities: {},
  metadata: { vulnerabilities: { total: 0 } },
};

it("does not report a successful package check when invoked through a directory link without npm", () => {
  const dir = mkdtempSync(join(tmpdir(), "codesift-linked-check-"));
  try {
    symlinkSync(resolve("scripts"), join(dir, "scripts"), "junction");
    const result = spawnSync(process.execPath, [join(dir, "scripts/check-package.mjs")], {
      env: { ...process.env, npm_execpath: "" }, encoding: "utf8", timeout: 10_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Run via npm run check:package");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("npm pack receipts", () => {
  const cli = { name: "codesift-mcp", filename: "codesift-mcp-1.0.0.tgz", files: [] };

  it("identifies the same archive in the npm 11 array and npm 12 package map", () => {
    expect(packedCli([cli]).filename).toBe(cli.filename);
    expect(packedCli({ "codesift-mcp": cli }).filename).toBe(cli.filename);
  });

  it.each([
    { receipt: [] },
    { receipt: [cli, cli] },
    { receipt: [{ ...cli, name: "wrong-package" }] },
    { receipt: [{ name: cli.name, filename: cli.filename }] },
    { receipt: [{ ...cli, filename: "../codesift-mcp-1.0.0.tgz" }] },
  ])("rejects an ambiguous or misplaced archive %j", ({ receipt }) => {
    expect(() => packedCli(receipt)).toThrow(new Error("Expected one codesift-mcp tarball from npm pack"));
  });
});

describe("production advisories in a packed CLI", () => {
  const lock = { "node_modules/lodash-es": { version: "4.18.1" } };

  it("blocks an advisory for code bundled from a build dependency", () => {
    const bundled = [{ name: "lodash-es", version: "4.18.1" }];
    expect(() => checkBundledDependencies(audit("lodash-es", [22]), bundled, lock))
      .toThrow(new Error("Advisory in bundled dependency: lodash-es#22"));
    expect(() => checkBundledDependencies(audit("test-only", [23]), bundled, lock)).not.toThrow();
  });

  it("does not approve an old parser bundle against a newly patched lockfile", () => {
    const stale = [{ name: "lodash-es", version: "4.17.23" }];
    expect(() => checkBundledDependencies(clean, stale, lock))
      .toThrow(new Error("Stale bundle: lodash-es@4.17.23. Run npm run build."));
  });

  it.each([
    { inventory: [] },
    { inventory: [{ name: "lodash-es" }] },
    { inventory: [{ name: ["lodash-es"], version: "4.18.1" }] },
  ])("rejects an incomplete bundle inventory %j", ({ inventory }) => {
    expect(() => checkBundledDependencies(clean, inventory, lock)).toThrow(new Error("Invalid bundle inventory"));
  });

  it("catches a new advisory even when the consumer reports fewer issues than the checkout", () => {
    expect(compareProductionAudits(audit("tar", [1, 2, 3]), audit("tar", [1, 4]))).toEqual({
      repository: 3,
      consumer: 2,
      blocked: ["tar#4"],
    });
  });

  it.each(["high", "critical"])("blocks a %s issue shared by both dependency trees", (severity) => {
    const shared = audit("sharp", [77], severity);
    expect(compareProductionAudits(shared, shared).blocked).toEqual(["sharp#77"]);
  });

  it("blocks even a low-severity advisory in the separately installed CPU runtime", () => {
    expect(() => checkRepairAudit(audit("adm-zip", [13], "low")))
      .toThrow(new Error("Advisories in CPU repair lock: adm-zip#13"));
    expect(() => checkRepairAudit(clean)).not.toThrow();
  });

  it("catches an unexplained cycle even alongside a known low-severity advisory", () => {
    const known = audit("known", [1], "low");
    const mixed = {
      ...known,
      metadata: { vulnerabilities: { total: 4 } },
      vulnerabilities: {
        ...known.vulnerabilities,
        a: { severity: "high", via: ["b"] },
        b: { severity: "high", via: ["a"] },
      },
    };
    expect(() => compareProductionAudits(known, mixed)).toThrow(new Error("Unresolved npm audit references"));
  });

  it("counts a real advisory once when a cycle also leads to the affected package", () => {
    const valid = {
      ...clean,
      metadata: { vulnerabilities: { total: 2 } },
      vulnerabilities: {
        a: { severity: "low", via: ["b"] },
        b: { severity: "low", via: ["a", { source: 9, severity: "low" }] },
      },
    };
    expect(compareProductionAudits(clean, valid)).toEqual({ repository: 0, consumer: 1, blocked: ["b#9"] });
  });

  it.each([
    { via: ["absent"] },
    { via: [{ source: "bad", severity: "low" }] },
    { via: [{ source: 17, severity: "unknown" }] },
  ])("rejects malformed advisory references %j", ({ via }) => {
    const invalid = {
      ...clean,
      metadata: { vulnerabilities: { total: 1 } },
      vulnerabilities: { child: { severity: "high", via } },
    };
    expect(() => compareProductionAudits(clean, invalid)).toThrow(new Error("Invalid npm audit advisory"));
  });

  it("permits a cleaner consumer without counting parent references as advisories", () => {
    expect(compareProductionAudits(audit("hono", [2]), clean)).toEqual({
      repository: 1,
      consumer: 0,
      blocked: [],
    });
  });

  it.each([
    ["failed registry", { error: { code: "EAI_AGAIN" } }, "Incomplete npm audit report"],
    ["incomplete results", { ...clean, metadata: { vulnerabilities: { total: 1 } } }, "Incomplete npm audit report"],
    ["unidentified advisory", audit("tar", []), "Invalid npm audit entry"],
    ["unknown severity", audit("tar", [1], "missing"), "Invalid npm audit entry"],
  ] as const)("never reports %s as a clean installation", (_label, invalid, message) => {
    expect(() => compareProductionAudits(clean, invalid)).toThrow(new Error(message));
  });
});
