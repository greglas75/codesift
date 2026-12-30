import { describe, expect, it } from "vitest";
import { compareProductionAudits } from "../../scripts/check-package.mjs";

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

describe("production advisories in a packed CLI", () => {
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
