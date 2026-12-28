# Planner

Read [the product design](DESIGN.md) and [MCP contract](design/mcp.md). For UI changes, follow the [interaction rules](design/interaction.md). Keep Planner self-contained and follow any workspace instructions.

Run Rust formatting and tests with locked dependencies. Web source is in `web/src`, formatted with `web/.prettierrc.json`. Use disposable databases and allocated ports for tests. See [verification and screenshots](README.md#verify-changes). Never commit credentials or local data.

Use [Picker or ListPicker](web/src/picker.tsx) for single choices from growing catalogs. Pass eligible records in display order, select by stable ID and search visible names. Keep short, fixed choices native. See [interaction rules](design/interaction.md#searchable-pickers).

## Changelog and releases

- For user-visible or operational changes, update [Unreleased](CHANGELOG.md#unreleased) with the behavior and any upgrade steps. After opening a PR, add its link before merging. Keep dated sections unchanged.
- Follow the [release guide](docs/release.md). Leave product versions and Android versionCode alone in feature PRs. Use `scripts/release.mjs prepare` on a clean branch for a release PR. Run `node --test scripts/release.test.mjs` after changing release tooling and `scripts/verify --release` for release verification. Review [security advisories](docs/release.md#check-security-advisories) before publishing.
- Publish only on explicit request. Create a new tag from clean main matching origin. Build release artifacts from the final tag. Publishing source leaves deployment and APK distribution untouched.
- Use synthetic fixtures and screenshots. Keep local paths, addresses, signing keys and private deployment records outside the repository. Use a public handle and GitHub no-reply address for automated commits and tags. Check the identities before pushing.
