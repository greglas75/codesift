# CI and npm release review

**Conditional approval for the pull request.** Review covers `54fac0d..c3888cf` (26 files).
This is a Tier 3 self-review with separate behavior, structure, quality and confidence reviews.
The initial review covered `a8bd4a1..61fe0d7`. A second pass checked the fixes and the
documentation resolution after incorporating the latest main branch.

The release is still subject to repository and npm settings. No production registry write
was performed. The next release needs a successful main push with the new aggregate check.

## Findings and verification

### R-5 [NIT] Existing release controls require repository configuration

Verified-against: c3888cf8c186686e46e512349afe47466f2e01cf
The tag selects the publishing workflow at `.github/workflows/release.yml:6`. The original
workflow already published on tags with OIDC. The corresponding authorization is a release
prerequisite, outside the YAML changes. The live repository had no enforced rulesets for
tags or branches at review time. See `docs/release-native.md:9` and `docs/release-native.md:12`
for the owner actions. Check the separate npm permission at `docs/release-native.md:19`.

### R-12 [FIXED] Invoking the downloader by symlink could silently skip verification

Verified-against: c3888cf8c186686e46e512349afe47466f2e01cf
`scripts/download-wasm.ts:86` resolves the invocation path before comparing it to the module
path. The isolated symlink regression in `tests/scripts/download-wasm.test.ts:55` previously
produced no verification output. Direct and linked execution now verify the offline fixture.

### R-16 [FIXED] A failed installation gave no registry error code

Verified-against: c3888cf8c186686e46e512349afe47466f2e01cf
`scripts/release-smoke.sh:32` reports the npm exit status and a short normalized error code.
`tests/scripts/release-smoke.test.ts:53` exercises exhausted retries with a simulated ETARGET
and checks that the additional registry response stays private.

### R-17 [FIXED] A diagnostic naming the file could pass an empty search

Verified-against: c3888cf8c186686e46e512349afe47466f2e01cf
`scripts/release-smoke.sh:67` checks the JSON result for the expected file, line and function.
`tests/scripts/release-smoke.test.ts:41` failed on the original version with a diagnostic on
stderr and an empty array on stdout. A real hit alongside the same diagnostic is accepted.

### R-21 [FIXED] The cached grammar could be a link to a file outside the package

Verified-against: c3888cf8c186686e46e512349afe47466f2e01cf
`scripts/download-wasm.ts:20` verifies regular files. Replacement uses a rename at
`scripts/download-wasm.ts:33`. The original build could produce a broken link after a
recursive copy. The regression at `tests/scripts/download-wasm.test.ts:44` removes the
external target and reads back the verified bytes.

## Evidence

| Check | Result |
| --- | --- |
| Vitest with the native addon | 572 files, 7528 passed and 7 skipped |
| Vitest without the addon | 7374 passed and 161 skipped |
| Cargo format, locked Clippy and workspace tests | 69 passed |
| Release build of the addon and native/storage integration | 913 passed and 1 skipped |
| Changed script tests | 49 passed separately and shuffled |
| Lint and type checking | 1345 files linted, project and changed TypeScript checked |
| Package installation | Node 20.19.0 and 22.24.0 fallback, Node 24 native with published 0.26.16 |
| Older SQLite | Node 22.16.0 without the addon, one matching refusal test passed |
| Workflows | actionlint and ShellCheck passed, 560 aggregate and publication scenarios evaluated |

The package contained 13 WASM files. The review also tested the annotated tag, main ancestry,
workflow selection and registry operations against isolated fixtures. No release tag was pushed.
`B-20261230-SEED-DECLINE-TEST-CI` stays open pending merge. The new check inspects the JSON
report so a skipped case cannot silently pass.

## Rejected claims and remaining reliability notes

- A reviewer predicted an empty successful npm response for unpublished versions.
  npm 11.21.3 returned exit 1 with JSON E404 for absent versions of both the CLI and a platform
  package. Exact queries for 0.26.15 and 0.26.16 returned both gitHead and dist-tags.
- All 100 sampled main push runs used the expected workflow path. All four jobs in the baseline
  run matched its attempt and SHA. The existing baseline has no ci-ok job and cannot be released
  through this gate.
- GitHub documents the [queue setting](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency).
  The actionlint exception is confined to that key in the release workflow.
- Omitting a failed optional target is intentional. Both mandatory platforms still require
  matching archives. The Cargo update group covers the native crates. The WASM package pins
  are maintained separately.
- Transient service errors fail closed. Three nonblocking retry observations were recorded
  in the findings ledger (F-07bd9f7bddac, F-214f96e89430, F-f838a7f98847).
  Rerunning the failed job with the same artifacts is the recovery path.

## Quality checks

The original Codex assessment and the separate Luna quality review agreed on the high
number of inapplicable server checks. These files implement command-line jobs with bounded
subprocesses. They have no tenant, database, currency or cookie-session interface. Stack-only
concurrency checks for other languages are excluded. The CLI helpers have no caller-supplied
cancellation handle. The remaining deductions concern missing explicit JavaScript return types,
process-level cancellation and the runner-supplied ShellCheck version. Biome now includes MJS.
The owner tests behavior, so no tests were added solely for wrapper branches or coverage scores.
No mutation runner is configured. The scripts tests use the default Vitest suite. Four files use top-level cases and the suite is not split by unit and integration levels. All five files passed in shuffled order with seed 30122026.


<details>
<summary>Per-file assessment after fixes</summary>

```text
CQ EVAL: scripts/download-wasm.ts (91L) | CQ1=1 CQ2=1 CQ3=1 CQ4=N/A CQ5=1 CQ6=1 CQ7=N/A CQ8=1 CQ9=N/A CQ10=1 CQ11=1 CQ12=1 CQ13=1 CQ14=1 CQ15=1 CQ16=N/A CQ17=1 CQ18=N/A CQ19=1 CQ20=N/A CQ21=N/A CQ22=N/A CQ23=1 CQ24=N/A CQ25=1 CQ26=N/A CQ27=N/A CQ28=1 CQ29=N/A CQ30=N/A CQ31=1 CQ32=1 CQ33=1 CQ34=N/A CQ35=0 CQ36=out-of-scope CQ37=out-of-scope CQ38=out-of-scope CQ39=N/A CQ40=1 | Score: 21/22 | N/A 15, out of scope 3 | Critical gates pass
CQ EVAL: scripts/build-native.mjs (130L) | CQ1=1 CQ2=0 CQ3=1 CQ4=N/A CQ5=1 CQ6=1 CQ7=N/A CQ8=1 CQ9=N/A CQ10=1 CQ11=1 CQ12=1 CQ13=1 CQ14=1 CQ15=1 CQ16=N/A CQ17=1 CQ18=N/A CQ19=1 CQ20=N/A CQ21=1 CQ22=N/A CQ23=N/A CQ24=N/A CQ25=1 CQ26=N/A CQ27=N/A CQ28=N/A CQ29=N/A CQ30=N/A CQ31=1 CQ32=1 CQ33=N/A CQ34=N/A CQ35=0 CQ36=out-of-scope CQ37=out-of-scope CQ38=out-of-scope CQ39=N/A CQ40=1 | Score: 18/20 | N/A 17, out of scope 3 | Critical gates pass
CQ EVAL: scripts/publish-native-packages.mjs (118L) | CQ1=1 CQ2=1 CQ3=1 CQ4=N/A CQ5=1 CQ6=1 CQ7=N/A CQ8=1 CQ9=N/A CQ10=1 CQ11=1 CQ12=1 CQ13=1 CQ14=1 CQ15=1 CQ16=N/A CQ17=1 CQ18=1 CQ19=1 CQ20=N/A CQ21=1 CQ22=1 CQ23=N/A CQ24=N/A CQ25=1 CQ26=N/A CQ27=N/A CQ28=1 CQ29=N/A CQ30=N/A CQ31=1 CQ32=1 CQ33=1 CQ34=1 CQ35=0 CQ36=out-of-scope CQ37=out-of-scope CQ38=out-of-scope CQ39=N/A CQ40=1 | Score: 24/25 | N/A 12, out of scope 3 | Critical gates pass
CQ EVAL: scripts/release-channel.mjs (95L) | CQ1=1 CQ2=0 CQ3=1 CQ4=N/A CQ5=1 CQ6=1 CQ7=N/A CQ8=1 CQ9=N/A CQ10=1 CQ11=1 CQ12=1 CQ13=1 CQ14=1 CQ15=1 CQ16=N/A CQ17=1 CQ18=1 CQ19=1 CQ20=N/A CQ21=1 CQ22=1 CQ23=N/A CQ24=N/A CQ25=1 CQ26=N/A CQ27=N/A CQ28=1 CQ29=N/A CQ30=N/A CQ31=1 CQ32=1 CQ33=1 CQ34=1 CQ35=0 CQ36=out-of-scope CQ37=out-of-scope CQ38=out-of-scope CQ39=N/A CQ40=1 | Score: 23/25 | N/A 12, out of scope 3 | Critical gates pass
CQ EVAL: scripts/release-gate.mjs (67L) | CQ1=1 CQ2=0 CQ3=1 CQ4=N/A CQ5=1 CQ6=1 CQ7=N/A CQ8=1 CQ9=N/A CQ10=1 CQ11=1 CQ12=1 CQ13=1 CQ14=1 CQ15=1 CQ16=N/A CQ17=1 CQ18=N/A CQ19=1 CQ20=N/A CQ21=N/A CQ22=1 CQ23=N/A CQ24=N/A CQ25=1 CQ26=N/A CQ27=N/A CQ28=1 CQ29=N/A CQ30=N/A CQ31=1 CQ32=1 CQ33=1 CQ34=N/A CQ35=0 CQ36=out-of-scope CQ37=out-of-scope CQ38=out-of-scope CQ39=N/A CQ40=1 | Score: 20/22 | N/A 15, out of scope 3 | Critical gates pass
CQ EVAL: scripts/release-registry.mjs (43L) | CQ1=1 CQ2=0 CQ3=1 CQ4=N/A CQ5=1 CQ6=1 CQ7=N/A CQ8=1 CQ9=N/A CQ10=1 CQ11=1 CQ12=1 CQ13=1 CQ14=1 CQ15=1 CQ16=N/A CQ17=1 CQ18=1 CQ19=1 CQ20=N/A CQ21=1 CQ22=1 CQ23=N/A CQ24=N/A CQ25=1 CQ26=N/A CQ27=N/A CQ28=1 CQ29=N/A CQ30=N/A CQ31=1 CQ32=1 CQ33=1 CQ34=1 CQ35=0 CQ36=out-of-scope CQ37=out-of-scope CQ38=out-of-scope CQ39=N/A CQ40=1 | Score: 23/25 | N/A 12, out of scope 3 | Critical gates pass
CQ EVAL: scripts/release-smoke.sh (75L) | CQ1=1 CQ2=1 CQ3=1 CQ4=N/A CQ5=1 CQ6=1 CQ7=N/A CQ8=1 CQ9=N/A CQ10=1 CQ11=1 CQ12=1 CQ13=1 CQ14=1 CQ15=1 CQ16=N/A CQ17=1 CQ18=N/A CQ19=1 CQ20=N/A CQ21=N/A CQ22=N/A CQ23=N/A CQ24=N/A CQ25=1 CQ26=N/A CQ27=N/A CQ28=N/A CQ29=N/A CQ30=N/A CQ31=1 CQ32=1 CQ33=N/A CQ34=N/A CQ35=0 CQ36=out-of-scope CQ37=out-of-scope CQ38=out-of-scope CQ39=N/A CQ40=0 | Score: 17/19 | N/A 18, out of scope 3 | Critical gates pass
Q EVAL: tests/scripts/download-wasm.test.ts (70L) | Q1=1 Q2=0 Q3=1 Q4=1 Q5=1 Q6=1 Q7=1 Q8=1 Q9=1 Q10=1 Q11=1 Q12=1 Q13=1 Q14=1 Q15=1 Q16=1 Q17=1 Q18=1 Q19=1 Q20=0 Q21=N/A Q22=N/A Q23=N/A Q24=1 Q25=N/A | Score: 19/21 | N/A 4, out of scope 0 | Critical gates pass
Q EVAL: tests/scripts/publish-native-packages.test.ts (128L) | Q1=1 Q2=0 Q3=1 Q4=1 Q5=1 Q6=1 Q7=1 Q8=1 Q9=1 Q10=1 Q11=1 Q12=1 Q13=1 Q14=1 Q15=1 Q16=1 Q17=1 Q18=1 Q19=1 Q20=0 Q21=N/A Q22=N/A Q23=N/A Q24=1 Q25=N/A | Score: 19/21 | N/A 4, out of scope 0 | Critical gates pass
Q EVAL: tests/scripts/release-channel.test.ts (47L) | Q1=1 Q2=0 Q3=1 Q4=1 Q5=1 Q6=1 Q7=1 Q8=1 Q9=1 Q10=1 Q11=1 Q12=1 Q13=1 Q14=1 Q15=1 Q16=1 Q17=1 Q18=1 Q19=1 Q20=0 Q21=N/A Q22=N/A Q23=N/A Q24=1 Q25=N/A | Score: 19/21 | N/A 4, out of scope 0 | Critical gates pass
Q EVAL: tests/scripts/release-gate.test.ts (68L) | Q1=1 Q2=1 Q3=1 Q4=1 Q5=1 Q6=1 Q7=1 Q8=1 Q9=1 Q10=1 Q11=1 Q12=1 Q13=1 Q14=1 Q15=1 Q16=1 Q17=1 Q18=1 Q19=1 Q20=0 Q21=N/A Q22=N/A Q23=N/A Q24=1 Q25=N/A | Score: 20/21 | N/A 4, out of scope 0 | Critical gates pass
Q EVAL: tests/scripts/release-smoke.test.ts (58L) | Q1=1 Q2=0 Q3=1 Q4=1 Q5=1 Q6=1 Q7=1 Q8=1 Q9=1 Q10=1 Q11=1 Q12=1 Q13=1 Q14=1 Q15=1 Q16=1 Q17=1 Q18=1 Q19=1 Q20=0 Q21=N/A Q22=N/A Q23=N/A Q24=1 Q25=N/A | Score: 19/21 | N/A 4, out of scope 0 | Critical gates pass
```

</details>

The review tool covered 10 of the initial 24 paths with symbols. Workflows, shell and MJS files were also inspected directly. Each content review covered the full input. Standalone transcript attestation is unavailable for this Codex session.
