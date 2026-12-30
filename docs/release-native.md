# Releasing CodeSift to npm

A stable release starts with a pull request and ends when `codesift-mcp@latest` points to
the tested version. [The release workflow](../.github/workflows/release.yml) owns all registry
writes. The CLI, MCP server and native packages share one version.

## Before the first release with these checks

1. Run [test.yml](../.github/workflows/test.yml) on a PR. In the GitHub rules for `main`, require a
   pull request and the `ci-ok` check from GitHub Actions once that check exists. Verify on a PR
   that a missing or failed matrix job blocks the merge. This repository setting is separate from YAML.
2. Set up [GitHub tag rules](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)
   for `v*` before releasing. Restrict creation to release maintainers and block updates and deletions.
   The tag selects both the workflow and its verification script. The checks in that commit depend
   on the repository enforcing who may create release tags.
3. Keep [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) configured on all six
   packages for `greglas75/codesift` and the workflow filename `release.yml`. Leave the environment
   field blank. Allow `npm publish` for all six. For **codesift-mcp only**, also enable
   [Allow npm dist-tag](https://docs.npmjs.com/trusted-publishers/#managing-dist-tags-with-trusted-publishing).
   That permission is independent of publishing. Without it the tested candidate will remain available
   by version and promotion will fail.
4. Keep the OIDC jobs on GitHub-hosted runners. Their pinned npm CLI supports both operations.
   No persistent npm token is required. Only `publish` and `promote` receive `id-token: write`.

## Release a stable version

1. Start from a clean worktree based on `origin/main`. Check open PRs and Git tags for a conflicting
   version. Run `npm version patch --no-git-tag-version`
   (or the minor or major equivalent) and update `CHANGELOG.md`. Commit `package.json`,
   `package-lock.json` and the changelog together. Check any user-facing documentation affected by
   the release. Submit a PR to `main`.
2. Wait for `ci-ok` on the PR and merge. Then check the **push run for the resulting commit on
   main**. It must pass the TypeScript build, Biome, Vitest and the native matrix on Linux, macOS
   and Windows. A green PR head or a manual workflow run cannot substitute for this push.
3. Point one annotated `vX.Y.Z` tag at the verified commit. For an approved release, with the exact
   merge SHA in `MERGE_SHA` and the version number in `VERSION`, use the following commands.

   ```bash
   git tag -a "v$VERSION" "$MERGE_SHA" -m "Release $VERSION"
   git push origin "refs/tags/v$VERSION"
   ```

4. Follow the tag's `release` run. The eligibility job checks the tag, both lockfile versions,
   ancestry on `main`, and the successful `ci-ok` on the same attempt as the matching push.
   It waits up to about 30 minutes for CI. The package job runs `prepublishOnly` before any upload
   to npm. Compatibility jobs install the resulting tarball on Node 20.19 and 22 with
   `CODESIFT_NATIVE=0` and exercise indexing and search. These jobs use unprivileged runners.
5. After the required platform packages are verified in npm, the main package is published under
   `candidate`. This is a **public, immutable version**. Anyone can install it by exact number.
   Two fresh installations on macOS arm64 and Linux x64 must load the addon and complete index and
   search with `CODESIFT_NATIVE=1`. Only then can `promote` move `latest`. The candidate tag may
   remain on the same version. An older run cannot advance over a newer stable version.
6. Confirm `npm view codesift-mcp dist-tags --prefer-online` and
   `npm view "codesift-mcp@$VERSION" gitHead optionalDependencies --prefer-online`.
   The commit and the pins for both required platforms must match. Review any skipped platforms in
   the workflow summary. Check the installed daemon's native status after updating it separately.

## Platform packages

| Package suffix after `@codesift/core-` | Runner | Release policy |
|---|---|---|
| `darwin-arm64` | macos-15 | Required |
| `linux-x64-gnu` | ubuntu-22.04 | Required |
| `darwin-x64` | macos-15 with `x86_64-apple-darwin` | Optional |
| `linux-arm64-gnu` | ubuntu-22.04-arm | Optional |
| `win32-x64-msvc` | windows-latest | Optional |

The [publisher](../scripts/publish-native-packages.mjs) checks both required binaries before the
first upload. It packs each `npm/<platform>` template with the matching addon in a temporary
directory and compares the archive integrity with the registry. Only verified versions enter the
release checkout's `optionalDependencies`. Do not commit these generated pins. The TypeScript
fallback remains available when a platform is optional or the addon is disabled.

## Recovery

| Failure | Next step |
|---|---|
| Main CI failed, was cancelled, or is missing | Resolve the failing push first. If a new commit is needed, release a new version from it. A retry of the original push must pass before retrying the tag workflow. |
| Required build or registry upload failed | Check the platform summary. Retry failed jobs using the same tag and artifacts. Previously uploaded native packages must match their archives exactly. An integrity mismatch requires investigation and a new version. |
| Candidate exists but an installation failed | Check the exact version and pins. For a registry propagation delay, rerun the failed jobs. If the contents are broken, leave `latest` in place and prepare a corrected version. |
| Promotion failed | Check the main package's trusted publisher permissions and current tags. Rerun promotion on the same release once the cause is resolved. A replaced candidate or newer stable tag stops promotion. |
| Regression after promotion | With release approval, restore `latest` to the previous verified version, validate a fresh install and publish a new patch. Existing installs and exact-version consumers need a separate update. |

The workflow retains intermediate artifacts for 14 days. If a required artifact has expired, a
rebuild must still match the registry. Never move a pushed Git tag or reuse a published number.

## One-time setup for a new platform

The existing packages are already bootstrapped. For a new platform, create its `npm/<platform>`
template and add the matching build. An owner can review `scripts/bootstrap-native-packages.mjs`
and its `--dry-run` output before creating the initial `0.0.0` placeholder and configuring its
trusted publisher. Never pin a placeholder in the CLI package.
