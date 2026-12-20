# Planner implementation record

Each milestone is an integrated checkout on main. Work ran in parallel on the web app, Android client, time rules, queries, writes and theme editor. The first commit includes scheduling and reminder foundations needed to run the workflow end to end. Later milestones refine and verify those capabilities. Verification used isolated databases and temporary service processes.

## 1 · Single-owner service and first workflow

At `3d1df26` the Rust service embeds the browser, starts a SQLite database, pairs devices and exposes the same typed planning operations to CLI, HTTP and MCP. The browser composes changes as an atomic set of commands. SQL migrations, WAL, transaction-scoped receipts, revision checks, the change stream and an independent undo for each browser are in place.

The staged source export passed `npm ci --prefix web`, web build, 8 Node tests, locked Rust build and 50 Rust tests, 19 Chromium scenarios and `node web/test/mcp.mjs`. The SDK exercised all six list and saved-view create, rename and delete calls, as well as independent task placements. Both reviewers verified the collection permissions. Neon approved proceeding. Opus requested convergence of placement commands plus LAN and deletion coverage.

## 2 · Lists, Today and Calendar

The second milestone includes the global search commands, keyboard and touch controls, device-specific settings, overlap checks, editing safeguards and mobile layout checks. Browser placement changes use the public planning commands for conversions, scheduling, recurrence, finishing and reminders. A combined time and rule edit creates one split. A list or task reorder sends the moved identity and one visible neighbor. Derived order keys stay inside the server.

The staged tree passed `cargo fmt --all --check`, `cargo clippy --locked --all-targets -- -D warnings`, `cargo test --locked` (61 tests), web typecheck, build and formatting, 11 node tests, browser checks and real MCP SDK checks. I inspected Playwright renders of Lists, Today, Week, the narrow Day view and appearance at phone size. The browser suite uses 320, 390, 768 and 1440 pixel widths. An additional Add-button positioning fix was checked by rebuilding the web bundle and executable and rerunning the browser and SDK suites.

The service tests include a wildcard listener, LAN Host and Origin checks and revocation of a phone’s native credential, linked browser session and event stream. This container cannot reach its own LAN address via TCP, so the Host and Origin checks used a loopback connection to the wildcard socket. The Android milestone exercises emulated devices against a disposable local service. Physical LAN reachability depends on the destination network.
