import { describe, expect, it } from "vitest";
import { checkBundledDependencies, compareProductionAudits, packedCli } from "../../scripts/check-package.mjs";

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

describe("npm pack receipts", () => {
  const cli = { name: "codesift-mcp", filename: "codesift-mcp-1.0.0.tgz", files: [] };

  it("identifies the same archive in the npm 11 array and npm 12 package map", () => {
    expect(packedCli([cli]).filename).toBe(cli.filename);
    expect(packedCli({ "codesift-mcp": cli }).filename).toBe(cli.filename);
  });

  it.each([
    { receipt: [] },
    { receipt: [cli, cli] },
    { receipt: [{ ...cli, filename: "../codesift-mcp-1.0.0.tgz" }] },
  ])("rejects an ambiguous or misplaced archive %j", ({ receipt }) => {
    expect(() => packedCli(receipt)).toThrow(/tarball/);
  });
});

describe("production advisories in a packed CLI", () => {
  it("blocks an advisory for code bundled from a build dependency", () => {
    const bundled = [{ name: "lodash-es", version: "4.18.1" }];
    expect(() => checkBundledDependencies(audit("lodash-es", [22]), bundled)).toThrow(/lodash-es#22/);
    expect(() => checkBundledDependencies(audit("test-only", [23]), bundled)).not.toThrow();
  });

  it("refuses to treat a missing bundle inventory as a clean audit", () => {
    expect(() => checkBundledDependencies(clean, [])).toThrow(/inventory/);
  });

  it("catches a new advisory even when the consumer reports fewer issues than the checkout", () => {
    expect(compareProductionAudits(audit("tar", [1, 2, 3]), audit("tar", [1, 4]))).toEqual({
      repository: 3,
      consumer: 2,
      blocked: ["tar#4"],
    });
  });

  it("blocks a high-severity issue even when present in both dependency trees", () => {
    const shared = audit("sharp", [77], "high");
    expect(compareProductionAudits(shared, shared).blocked).toEqual(["sharp#77"]);
  });

  it("permits a cleaner consumer without counting parent references as advisories", () => {
    expect(compareProductionAudits(audit("hono", [2]), clean)).toEqual({
      repository: 1,
      consumer: 0,
      blocked: [],
    });
  });

  it.each([
    ["failed registry", { error: { code: "EAI_AGAIN" } }],
    ["incomplete results", { ...clean, metadata: { vulnerabilities: { total: 1 } } }],
    ["unidentified advisory", audit("tar", [])],
    ["unknown severity", audit("tar", [1], "missing")],
  ])("never reports %s as a clean installation", (_label, invalid) => {
    expect(() => compareProductionAudits(clean, invalid)).toThrow(/audit/i);
  });
});
