# Planner

Keep a personal backlog in **Lists**, plan one date at a time in **Day** and reserve time alongside meetings in **Calendar**. Each task lives in one list. It can have an optional deadline, several Day list entries and any number of work sessions. Removing a placement leaves the original task intact.

![Week in Planner with untimed Day lists, meetings and two work sessions for Launch brief](docs/images/week.png)

## Plan from your lists

- **Work on several days.** Open the task’s **Planned work**. After the first Day list entry, use **+ Another day**, choose the new date, tap **Add day**, then **Save**. **Move to date** changes the selected entry. Each date can have one untimed entry and several timed sessions. [Planning and reminders](docs/time.md) explains how completion works.
- **Day.** Open the [middle tab](docs/images/day.png) for today’s tasks and appointments. Use the arrows to step through dates, tap the date to pick another, or tap **Today** to return. You can also search for **Today** with Ctrl+K or Command+K. **+**, **Pick tasks from Lists** and the schedule icon use the selected date. Tap **×** to remove just that entry or the source list to return to the task. A completed task moves below open tasks and stays available under **Done** or **All** in its original list. Tap its checkmark to reopen it.
- **Save a view.** In Lists, open the sidebar (**Browse** on a phone) and tap **+** beside **Saved views**. Pick specific lists or **Everything except**. For a view of occasional chores, put `#daily` in **None of**. For work that needs a reply, require `#project` in **All of**, put `#calls` and `#email` in **Any of**, and exclude `#waiting` in **None of**. The preview counts matching tasks and events. Use the view in Lists, Day or Calendar.

## Run locally

Use the Rust toolchain in `rust-toolchain.toml`, Node from `.node-version`, npm and a C compiler for bundled SQLite. The build script installs the locked web dependencies and embeds the UI in the service.

```sh
scripts/build
target/release/planner serve --zone America/New_York
```

Open [Planner on this computer](http://127.0.0.1:4180). Enter a device name and the six-digit pairing code printed in the terminal. The first run creates `data/planner.sqlite` with an empty Inbox. Choose your own IANA time zone when creating the database or change it later in Settings. For another device use **Devices and agents** or run `target/release/planner pair` with the same database path. Issuing another code replaces any unused one. Each code works once, for five minutes.

To use a trusted LAN, pass `--listen 0.0.0.0:4180` to `serve` and visit the machine's LAN address from your phone. Plain HTTP carries your data and credentials in clear text. Keep the service on a network you trust. See the [operating guide](docs/server.md) for DNS, storage and backups.

## Try it

1. In Lists, create a list and enter a task. With two or more tasks visible, drag the dotted grip on the left to reorder them. On a phone, hold near the top or bottom to scroll, then release at the line.
2. Tap the sun to **Add to Today**, then the calendar with a clock to **Schedule**. Set a time and choose **Add to Calendar**. In Lists, the × on a date or time removes only that entry.
3. In **Day**, choose **Today** and remove the untimed entry. The session remains. Unschedule it too. The task is still in its original list.
4. Use **Ctrl+K** or **⌘K** to jump to a task, meeting or list. Open **Keyboard shortcuts** in the sidebar for more actions.

## Connect an agent

Use **Devices and agents** to issue an individual agent credential. Connect a Streamable HTTP client to `/mcp` using that bearer credential. Read-only access is the default. Choose read/write or grant individual tools, including separate permissions for deleting lists and saved views. The CLI uses `PLANNER_URL` and `PLANNER_TOKEN`.

```sh
target/release/planner tools
target/release/planner call query_view '{"layout":"agenda","date":"today"}'
target/release/planner schema
```

[Android app](docs/android.md) · [Themes](docs/appearance.md) · [Tool schemas](docs/tools.json) · [Search and queries](docs/queries.md) · [Write operations](docs/commands.md) · [Time and reminders](docs/time.md) · [Product requirements](DESIGN.md)

## Verify changes

Run `npm ci --prefix web` and `(cd web && npx playwright install chromium)` to set up the browser tests. Use `scripts/verify` for the embedded app, Rust tests, Chromium, MCP client and documentation checks. Use `scripts/verify --release` to test optimized binaries and include the [Android build and live service tests](docs/android.md#build-and-verify). The latter uses JDK 21 and Android SDK 36. Use `PLANNER_GRADLE_OFFLINE=1` when Gradle dependencies are cached. Instrumentation runs separately on a disposable emulator.

After changing tool contracts, rebuild and run `target/release/planner schema > docs/tools.json`. Review the output with the [agent guide](design/mcp.md). The SDK test uses the [documented list example](docs/commands.md#a-complete-exchange) against a disposable database.
