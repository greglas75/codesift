// A successful install that quietly removed a feature is the worst shape a failure can take: there
// is no exit code to notice, no log to read, and the first symptom arrives much later somewhere
// unrelated. onnxruntime-node's install step downloads a CUDA/GPU build on linux/x64 even with no
// GPU; when it fails npm drops it AND @huggingface/transformers, then exits 0 (measured on
// burst-i9 2026-08-12: 238 packages -> 207, `Error: socket hang up`).
import { describe, it, expect } from "vitest";
import { embeddingInstallNotice, repairArgs, repairLocalEmbeddings } from "../../src/install-check.js";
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

  it.each(["optional", "dev optional", "dev\noptional"])("respects an explicit npm omit list %s", (omit) => {
    expect(embeddingInstallNotice({ platform: "linux", arch: "x64", transformersResolved: false, omit })).toBeNull();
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
  it("confines a global install's retry to the locked CPU tree and skips dependency scripts", () => {
    const args = repairArgs("/tmp/example/dist");
    expect(args.slice(0, 3)).toEqual(["ci", "--prefix", "/tmp/example/dist"]);
    expect(args).toContain("--global=false");
    expect(args).toContain("--ignore-scripts");
  });

  it("does not accept a stale module after a failed repair", async () => {
    expect(await repairLocalEmbeddings({
      run: async () => 1,
      resolved: async () => true,
      runtimeRoot: "/tmp/example/dist",
    })).toBe(false);
  });

  it("reports success only when the package is importable afterwards", async () => {
    // npm exits 0 when it DROPS a failed optional package — that is the very behaviour that put us
    // here. Trusting the exit code would let the repair claim success on the exact failure it
    // exists to undo, so the verdict comes from resolving the module, not from npm.
    const repaired = await repairLocalEmbeddings({
      run: async () => 0,
      resolved: async () => false,
      runtimeRoot: "/tmp/example/dist",
    });
    expect(repaired).toBe(false);
  });

  it("reports success when the package resolves after the retry", async () => {
    const repaired = await repairLocalEmbeddings({
      run: async () => 0,
      resolved: async () => true,
      runtimeRoot: "/tmp/example/dist",
    });
    expect(repaired).toBe(true);
  });

  it("treats a spawn failure as unrepaired rather than throwing into the install", async () => {
    // Anything thrown here would surface as a failed `npm install -g codesift-mcp`. A diagnostic
    // that can break the install is worse than the problem it reports.
    const repaired = await repairLocalEmbeddings({
      run: async () => { throw new Error("npm not on PATH"); },
      resolved: async () => true,   // even so: no claim of success without a real attempt
      runtimeRoot: "/tmp/example/dist",
    });
    expect(repaired).toBe(false);
  });
});
