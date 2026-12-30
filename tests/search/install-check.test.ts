// A successful install that quietly removed a feature is the worst shape a failure can take: there
// is no exit code to notice, no log to read, and the first symptom arrives much later somewhere
// unrelated. onnxruntime-node's install step downloads a CUDA/GPU build on linux/x64 even with no
// GPU; when it fails npm drops it AND @huggingface/transformers, then exits 0 (measured on
// burst-i9 2026-08-12: 238 packages -> 207, `Error: socket hang up`).
import { describe, it, expect, vi } from "vitest";
import { embeddingInstallNotice, type RepairDeps, repairLocalEmbeddings } from "../../src/install-check.js";
import { localEmbeddingRemedy } from "../../src/search/optional-transformers.js";

describe("embeddingInstallNotice", () => {
  it("fires on linux/x64 when the package is gone", () => {
    const notice = embeddingInstallNotice({
      platform: "linux",
      arch: "x64",
      transformersResolved: false,
    });
    expect(notice).toBeTruthy();
    expect(notice).toContain("ONNXRUNTIME_NODE_INSTALL_CUDA=skip");
    expect(notice).toMatch(/semantic search and local reranking/i);
  });

  it("stays silent when the package is present", () => {
    expect(
      embeddingInstallNotice({ platform: "linux", arch: "x64", transformersResolved: true }),
    ).toBeNull();
  });

  it("points Intel Macs with a missing binary to the CPU repair, never to CUDA", () => {
    const notice = embeddingInstallNotice({ platform: "darwin", arch: "x64", transformersResolved: false });
    expect(notice).toContain("Intel");
    expect(notice).toContain("install-check.js");
    expect(notice).not.toContain("CUDA");
    expect(localEmbeddingRemedy("darwin", "x64")).toContain("install-check.js");
  });

  it.each(["optional", "dev optional", "dev\n\noptional"])("respects an explicit npm omit list %s", (omit) => {
    expect(embeddingInstallNotice({ platform: "linux", arch: "x64", transformersResolved: false, omit })).toBeNull();
  });

  it("still offers CPU repair when npm includes optional packages despite an omit setting", () => {
    expect(embeddingInstallNotice({
      platform: "darwin", arch: "x64", transformersResolved: false,
      omit: "dev\n\noptional", include: "peer\n\noptional",
    })).toContain("install-check.js");
  });

  it.each([
    ["darwin", "arm64"],
    ["win32", "x64"],
    ["linux", "arm64"],
  ])("stays silent on %s/%s, where the CUDA download is never attempted", (platform, arch) => {
    // onnxruntime's own guard is `IS_LINUX_X64`. Warning anywhere else would be a false alarm, and
    // a warning that cries wolf is how real ones get ignored.
    expect(embeddingInstallNotice({ platform, arch, transformersResolved: false })).toBeNull();
  });
});

describe("localEmbeddingRemedy", () => {
  it("tells linux/x64 to skip the CUDA download rather than to retry the install", () => {
    const remedy = localEmbeddingRemedy("linux", "x64");
    expect(remedy).toContain("ONNXRUNTIME_NODE_INSTALL_CUDA=skip");
    // The old message said "Install @huggingface/transformers" on every platform. On linux/x64 a
    // plain install re-runs the same postinstall and drops the package again, so that sentence was
    // instructions to reproduce the bug.
    expect(remedy).not.toMatch(/^Install @huggingface\/transformers/);
  });

  it("keeps the plain advice where the plain advice works", () => {
    expect(localEmbeddingRemedy("darwin", "arm64")).toContain("Install @huggingface/transformers");
  });

  it("always offers the remote provider as the way out", () => {
    for (const [p, a] of [["linux", "x64"], ["darwin", "arm64"]] as const) {
      expect(localEmbeddingRemedy(p, a)).toContain("CODESIFT_VOYAGE_API_KEY");
    }
  });
});

describe("repairLocalEmbeddings", () => {
  const runtimeRoot = "/tmp/example/dist";

  it("confines the install to the CPU project and skips package scripts", async () => {
    let installed = false;
    const run = vi.fn<RepairDeps["run"]>(async () => {
      await Promise.resolve();
      installed = true;
      return 0;
    });
    const repaired = await repairLocalEmbeddings({ runtimeRoot, run, resolved: async () => installed });
    expect(repaired).toBe(true);
    expect(run).toHaveBeenCalledExactlyOnceWith([
      "ci", "--prefix", runtimeRoot, "--global=false", "--include=optional",
      "--ignore-scripts", "--no-audit", "--no-fund",
    ], runtimeRoot);
  });

  it.each([
    { failure: "npm silently omitted the package", status: 0, importable: false },
    { failure: "npm failed but a stale package imports", status: 1, importable: true },
  ])("reports no repair when $failure", async ({ status, importable }) => {
    const repaired = await repairLocalEmbeddings({
      runtimeRoot,
      run: async () => status,
      resolved: async () => importable,
    });
    expect(repaired).toBe(false);
  });

  it("keeps a missing npm executable from aborting the outer installation", async () => {
    const repaired = await repairLocalEmbeddings({
      runtimeRoot,
      run: async () => { throw new Error("npm not on PATH"); },
      resolved: async () => true,
    });
    expect(repaired).toBe(false);
  });
});
