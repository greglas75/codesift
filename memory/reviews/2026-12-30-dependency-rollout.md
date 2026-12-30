# Dependency reduction and packaged installation review

**Target**  `develop` at `54fac0d1`
**Candidate**  `6f1069fc` on `dependency-audit/develop-20261230`
**Scope**  33 files. The dependency baseline in [the audit](../../docs/dependency-audit.md) is `a8bd4a1b`. The two intervening upstream commits changed only documentation and backlog notes.

## Verdict

The reproduced failures below are fixed. No outstanding merge blocker was found in the reviewed code. Platform checks on the PR remain a condition of integration. This review covers the source and the locally packed archive. It does not certify a future npm resolution.

## Findings resolved in this branch

**R-1 -- [MUST-FIX] A missing optional watcher made a completed index look like a failure**

File: src/tools/index-tools/watcher.ts:124-140
Confidence: 100/100
Verified-against: 6f1069f

The default call failed in an install made with `--omit=optional`. Passing `watch: false` in the smoke test had hidden this. `7a76847b` keeps the saved index and propagates other errors. `6f1069fc` also returns a hint through stdio and the daemon. An explicit CLI `--watch` must obtain a real subscription. The packed check exercises each case in `scripts/check-installed.mjs:29–34,65–90`.

**R-2 -- [MUST-FIX] Linked script paths could skip the package and grammar checks**

File: scripts/check-package.mjs:177-178
Confidence: 100/100
Verified-against: 6f1069f

Both commands could exit successfully without running. `1001cdb6` checks the entry point and rejects non-file grammar cache entries without removing them. Three regression cases failed before the fix. The package and grammar test files then passed separately with 26 and 11 tests.

**R-3 -- [MUST-FIX] npm could request optional packages and still suppress model repair**

File: src/install-check.ts:17-21
Confidence: 100/100
Verified-against: 6f1069f

An npm lifecycle probe delivered `optional` in both the omit and include lists. `38f8835f` respects include precedence and bounds native import probes. The consumer check runs the packaged postinstall with isolated editor and Git configuration. It loads the model offline and verifies the CPU versions against the private lockfile.

**R-4 -- [MUST-FIX] Missing optional journal SDKs stopped the build on Node 20**

File: src/tools/journal-llm-client.ts:12-15
Confidence: 100/100
Verified-against: 6f1069f

Node 20.20.2 reproduced TS2307 for OpenAI. Compiling the journal alone reproduced it for both optional providers. `4155c80f` defers SDK resolution to provider selection and declares Node types in `tsconfig.json:7`. A full build and the packed check passed on Node 20.20.2. OpenAI's own engine requirement remains in effect.

**R-5 -- [RECOMMENDED] The audit overstated the required scope of three packages**

File: docs/dependency-audit.md:882-886
Confidence: 100/100
Verified-against: 6f1069f

After the SDK move, `es-define-property`, `es-errors` and `gopd` remain reachable through the optional model. The corrected table matches all 349 transitive rows. The review also corrected the SPDX reference, reproduced the 86 consumer-path differences and separated the reduction forecast from the implemented result.

## Evidence and limits

- The full Node 24 suite on `6f1069fc` passed 7,521 tests in 569 files with seven skips. Rust passed 69 tests, formatting and Clippy. The forced native and storage run passed 913 tests with one skip. Node 22.16 with `CODESIFT_NATIVE=0` exercised the SQLite overlay decline case separately. The CLI and watcher checks passed with the default index options and with a real child process. Where an index is partial, the existing warning about coverage takes priority over the watcher hint.
- The baseline and candidate have 21 npm manifests each. Graph walks reproduced 379 → 373 root lockfile entries, 247 → 146 production entries and 135 → 35 required entries. Cargo has 87 external packages after the change.
- The in-repo and clean-consumer production checks reported `checkout=0 consumer=0`. The local parser inventory and separate CPU lock were checked as well. The user-facing smoke check exercises all 13 grammars, a Prisma relation, real SDK v1 stdio and offline inference.
- The earlier claim that plain Node ran the TypeScript package preparation was contradicted by `package.json:22`. The build uses `tsx`. The ONNX versions are intentionally separate. The published package resolves the upstream version, while the repository and the CPU fallback use the pinned native runtime. `cargo tree -i indexmap` confirmed a build-only path through tree-sitter in the baseline.
- The review included independent behavior, structure, quality and coverage passes, a confidence check and cross-model review. One reviewer timed out on the first code chunk. Two completed that chunk. Every file was also checked against the actual Git diff. Symbol analysis did not cover the configuration and MJS files. Some repository-wide pattern and dead-code queries timed out, so the corresponding changes were checked directly with Git, TypeScript and Biome. The secret scanner flagged model vocabulary labels and unchanged lines. A history scan with Gitleaks found no secrets.
- Residual limits include a writable `dist` for CPU repair and the availability of the npm registry. A failed repair leaves lexical search available. Concurrent manual repairs to one installed prefix and an extremely slow native import were not simulated. The release matrix is responsible for physical macOS and Windows execution. No version or release tag is part of the change.
