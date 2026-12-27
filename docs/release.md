# Releasing Planner

A deployment can run any reviewed commit. A numbered release identifies a particular main commit, a set of changes and a matching set of clients. Preparing release notes, publishing source and installing builds are separate decisions.

## Everyday changes

Keep one to three short bullets per user-visible change under **Unreleased** in the [changelog](../CHANGELOG.md). Describe the result and any action needed for an upgrade. Add the PR link after opening the PR. Combine related notes as the feature evolves. Use **Upgrade notes**, **Breaking changes**, **Added**, **Changed**, **Fixed** or **Removed** as needed. Put corrections in Unreleased and leave dated sections unchanged.

Keep the product version and Android version code steady between releases. Use the Git commit to identify development builds. Run these checks with the repository's [Node version](../.node-version). The first two need no installed npm packages.

```sh
scripts/release.mjs check
node --test scripts/release.test.mjs
scripts/verify
```

[Cargo.toml](../Cargo.toml) holds the product version reported by the CLI, MCP server and `/health`. The web build checks the server, offline library, web package, their lockfiles, Android version name and release notes together. The baseline follows the existing Android version 0.3.1, code 10. Earlier deployments have no retroactive tags.

Sync, device display, tool catalog, database schema and offline state each have their own compatibility rules. Review those changes explicitly. A product version change alone leaves them alone.

## Check security advisories

Install [cargo-audit](https://crates.io/crates/cargo-audit) and the [Android build tools](android.md#build-and-verify). Run the same checks independently when updating dependencies.

```sh
cargo install cargo-audit --locked
scripts/release-advisories.mjs
```

- Cargo checks both Rust lockfiles against RustSec. Vulnerabilities and unsoundness block the release. Review maintenance warnings and record follow-up work in the PR.
- npm checks the web lockfile, including development dependencies, at every severity.
- Gradle resolves the Android app and test compile and runtime classpaths and the Android plugin’s build classpath. The script checks their Maven coordinates plus `org.gradle:gradle-core` and `org.gradle:gradle-wrapper` against [OSV](https://google.github.io/osv.dev/post-v1-querybatch/). This excludes libraries bundled inside the Gradle distribution and tools downloaded separately, including Android lint. Review upstream tool advisories and revisit the build classpath constraints when upgrading the Android plugin.

The checks use online advisory data. npm and OSV receive package names and versions. `PLANNER_GRADLE_OFFLINE=1` controls Gradle resolution only. If any scan fails or reports a vulnerability, resolve it and rerun the checks. A clean scan covers known advisories in the checked dependencies. Review GitHub repository advisories and Dependabot alerts separately and note any unavailable checks in the PR.

`scripts/verify --release` runs the checks before building. Both publish preview and publish repeat them before a new tag can be pushed. Resuming an already pushed tag keeps the original source fixed.

## Prepare a release PR

During 0.x, use **minor** for features or breaking changes and **patch** for fixes. From 1.0, use **major** for breaking changes, **minor** for compatible features and **patch** for fixes. The command also accepts a specific higher X.Y.Z. The examples below illustrate a minor release from 0.3.1.

Start from a freshly fetched main in a clean release branch. Confirm the intended PRs have merged, check the [server upgrade notes](server.md) and [Android requirements](android.md), and review the changelog. Check the Git identity used for commits. Use a public handle and the account's GitHub no-reply email if the repository may become public.

```sh
scripts/release.mjs prepare minor --dry-run
scripts/release.mjs prepare minor
git diff
scripts/verify --release
```

Preparation updates only the product manifests and lockfiles, advances Android versionCode once, moves the pending notes to a dated section using UTC and opens an empty Unreleased section. The preview leaves files untouched. Commit the reviewed diff and merge it through a release PR. Hold unrelated merges until the release is published. If another PR lands before tagging, review every change since the release PR. Fold any new notes into the unpublished dated section through a follow-up PR and rerun verification. To exclude the late change, postpone the release until the intended scope is on main.

## Publish source

Before the first tag, decide which repository and history will be public. Audit commit authors, committers, messages, historical files and pull requests as well as the current tree. A tag retains the history it points to. Resolve any privacy concerns first.

Publish only when requested. On clean main at the merged release commit, fetch origin, fast-forward, confirm the commit and rerun verification. Review the tag, commit and notes before publishing. These commands need GitHub CLI access to the project.

```sh
git fetch origin main --tags
git merge --ff-only origin/main
git log -1 --format='%H %s%nAuthor %an <%ae>%nCommitter %cn <%ce>'
scripts/verify --release
scripts/release.mjs publish 0.4.0 --dry-run
scripts/release.mjs publish 0.4.0
```

The preview reads remote state. The Android version code must be higher than the one in the previous tag or the original code 10 for the first release. Publishing checks origin and the exact main revision, pushes one annotated tag using the authenticated GitHub account's no-reply identity and creates a GitHub release from that version's notes. The release includes GitHub's source archives. It leaves the service, APK distribution and repository visibility unchanged.

If publication stops after tagging, inspect the tag and release. A local-only tag must have the expected message and no-reply identity before it can be pushed. If the remote tag is already in place and main has advanced, fetch main and tags and retry at that exact tag in a clean detached checkout. The tagged commit must still be an ancestor of main.

```sh
git fetch origin main --tags
git switch --detach v0.4.0
scripts/release.mjs publish 0.4.0 --dry-run
scripts/release.mjs publish 0.4.0
```

An identical published release is left alone. Stop on any mismatch. Never replace a published tag.

## Build and deploy

Build distributable artifacts from the final tag. Confirm the tag resolves to the approved commit. Build and test the server and phone together, including an upgrade over the previous build with pending phone edits. Follow the [Android verification guide](android.md#build-and-verify) for device testing. Verify the package ID, version name and code, signer, native libraries, bundled web files and SHA-256 before distribution. The Gradle release APK is unsigned. Keep signing material and personal debug builds out of public releases.

For an authorized deployment, follow the [backup and upgrade procedure](server.md). Verify the running executable and web assets against the build. Check readiness and a read-only agent request. Update the server before clients when required. Keep the commit, checksums, test results and backup location in the private deployment record.
