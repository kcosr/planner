# Planner implementation record

Each milestone is an integrated checkout on main. Work ran in parallel on the web app, Android client, time rules, queries, writes and theme editor. The first commit includes scheduling and reminder foundations needed to run the workflow end to end. Later milestones refine and verify those capabilities. Verification used isolated databases and temporary service processes.

## 1 · Single-owner service and first workflow

At `3d1df26` the Rust service embeds the browser, starts a SQLite database, pairs devices and exposes the same typed planning operations to CLI, HTTP and MCP. The browser composes changes as an atomic set of commands. SQL migrations, WAL, transaction-scoped receipts, revision checks, the change stream and an independent undo for each browser are in place.

The staged source export passed `npm ci --prefix web`, web build, 8 Node tests, locked Rust build and 50 Rust tests, 19 Chromium scenarios and `node web/test/mcp.mjs`. The SDK exercised all six list and saved-view create, rename and delete calls, as well as independent task placements. Both reviewers verified the collection permissions. Neon approved proceeding. Opus requested convergence of placement commands plus LAN and deletion coverage.

## 2 · Lists, Today and Calendar

The second milestone includes the global search commands, keyboard and touch controls, device-specific settings, overlap checks, editing safeguards and mobile layout checks. Browser placement changes use the public planning commands for conversions, scheduling, recurrence, finishing and reminders. A combined time and rule edit creates one split. A list or task reorder sends the moved identity and one visible neighbor. Derived order keys stay inside the server.

The staged tree passed `cargo fmt --all --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked` (61 tests), web typecheck, build and formatting, 11 node tests, browser checks and real MCP SDK checks. I inspected Playwright renders of Lists, Today, Week, the narrow Day view and appearance at phone size. The browser suite uses 320, 390, 768 and 1440 pixel widths. An additional Add-button positioning fix was checked by rebuilding the web bundle and executable and rerunning the browser and SDK suites.

The service tests include a wildcard listener, LAN Host and Origin checks and revocation of a phone’s native credential, linked browser session and event stream. This container cannot reach its own LAN address via TCP, so the Host and Origin checks used a loopback connection to the wildcard socket. The Android milestone exercises emulated devices against a disposable local service. Physical LAN reachability depends on the destination network.

Neon and Claude Opus signed off on milestones 1 and 2 at `8c037fd`. Their optional follow-ups on editor customization, naming conflicts and pagination are covered by milestone 3.

## 3 · Time, reminders, Android and recovery

The [Android app](docs/android.md) pairs once, shares revocation across native and browser access, handles Back and schedules local notifications. The server calculates civil times, repeats, exceptions, deadline triggers and reminder overrides. In the browser a paused interval skips missed triggers. Refreshing the schedule or reloading the tab avoids replaying the same alert. Restore tests cover migration, data validation, revoked credentials and an epoch change.

The staged source export passed formatting, strict Clippy, the locked build and 66 Rust tests, 11 Node tests, 29 Chromium tests and the official MCP SDK scenario (`work/gate3-complete.log`). Playwright advanced a clock through a lead time, two simultaneous starts, dismissal, snooze, pause and resumption. The editor tests ran with separate desktop and phone registrations. Appearance and field changes no longer invalidate an agent's cursor. A planning edit or permission change still requires a fresh query.

The Android build used JDK 21 and SDK 36. Gradle ran 12 JVM tests including the live service contract, lint, debug and unsigned release packaging and the instrumentation APK build. Lint notes the required allowance for plain HTTP on a trusted LAN. An Android 11 emulator retained its next alarm through an app update and a reboot with the server offline. The stock WebView 83 on this image cannot render the modern web bundle. Use a current Android System WebView. Device testing and the final build are recorded separately from the JVM suite.

## 4 · Theme builder

The last feature milestone includes four presets, named copies, separate light and dark palettes, typography by role, row and calendar density, a live preview, Undo and reset. The theme library follows the owner. The display mode stays with the device. [Appearance](docs/appearance.md) covers using and recovering a theme.

The staged export passed the same checks as milestone 3 with 35 Playwright tests (`work/gate4.log`). Theme scenarios included changing calendar geometry during a planning session, dropping a task at the right time on desktop and touch layouts, preserving a task edit, recovering poor contrast, sharing changes across devices and retrying a failed preference write. The SDK scenario checks the example in [the command reference](docs/commands.md#a-complete-exchange) and all 65 tool schemas. The [catalog](docs/tools.json) was generated from the executable and checked against it. The [README](README.md) screenshot came from the live Playwright layout scenario.

Use `scripts/verify` for a debug check or `scripts/verify --release` for the optimized build plus Android. Native device tests require a disposable emulator and run separately to keep personal devices and data untouched.

## Release verification

Code revision `a51fc223cd991dc9837dc58f6a8e5d673e80739f` includes the 30-minute late alert limit (`81dfd61`, `aef3d87`), native Back handoff at the root, settings retry after a server restart, hidden Android web screen suspension and tests for a replacement phone and reminders a year ahead (`22c9e09`). The last change adds a separate background switch on each phone. Neon and Claude Opus signed off on the code including these changes.

An independent clean clone with cached dependencies ran `CARGO_BUILD_JOBS=6 PLANNER_GRADLE_OFFLINE=1 scripts/verify --release` at that revision and finished with status 0 on 20 December 2026. It checked Rust formatting and Clippy with warnings denied, the locked release build, web formatting and type checking, 68 Rust tests, 11 Node tests and 37 Chromium scenarios. The real MCP SDK checked the catalog of 20 reads, 38 ordinary writes and 7 separately granted deletes. Android checks included 13 JVM tests with the live service contract, lint, debug, unsigned release and instrumentation APK builds. Lint recorded the intentional cleartext HTTP allowance. The local and clean-clone server executables have the same SHA-256 digest, `3712895d354dd3bdb50b183295275cb995eee9c5cd83b3e35925191423a04ef6`.

Separate Android 11 emulator instrumentation passed all three tests with the final debug APK. They cover offline notification delivery, pause, background job cancellation, stale downloads, linked credentials, Back and revocation. The navigation test uses a small test page inside WebView. The updated WebView 133 provider crashed during startup here. Full app navigation and background timing on a modern Android device remain separate acceptance checks. See [Android verification](docs/android.md#build-and-verify).

The [Linux service example](docs/planner.service) passed `systemd-analyze verify` with the local executable path substituted. A separate check against a disposable server used matching LAN and Tailscale numeric Host and Origin pairs over loopback. Two simulated browser clients paired independently and read the same plan. A mismatched Origin and an unconfigured DNS name were refused. The destination host still needs its own network, restart and restore checks. No service was installed.
