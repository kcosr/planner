<p align="center">
  <img src="web/public/favicon.svg" alt="" width="72" height="72">
</p>

<h1 align="center">Planner</h1>

<p align="center">
  A self-hosted task manager and calendar with an offline Android app and a built-in MCP server.
</p>

<p align="center">
  <a href="#run-locally">Quick start</a> ·
  <a href="docs/guide.md">User guide</a> ·
  <a href="docs/android.md">Android</a> ·
  <a href="#connect-an-agent">MCP</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/week-dark.png">
  <img src="docs/images/week.png" alt="Five days in Planner. Each column starts with a short task list, followed by appointments in blue and work sessions in green. Draw trail map has time reserved on Monday and Friday.">
</picture>

## One task, two work sessions

**Draw trail map** lives in the **Trail guide** list. In the week above, it has 90 minutes on Monday and another hour on Friday. Both sessions share the task’s notes, checklist and deadline. Move Friday’s session to Thursday and the deadline stays Friday.

- In **Lists**, paste a batch of tasks, estimate the effort and save a view for work that takes 15 minutes or less.
- In **Day**, see your to-do list alongside your appointments. Check off a routine or reschedule a missed task.
- In **Calendar**, drag a task into a time slot or use **Find free time** to fit another session around meetings.

<p align="center">
  <a href="docs/images/day.png"><img src="docs/images/day.png" width="31%" alt="Monday in Day with three untimed tasks and four calendar entries"></a>
  <a href="docs/images/checklist.png"><img src="docs/images/checklist.png" width="31%" alt="The Pack the field kit checklist with two of five steps complete"></a>
  <a href="docs/images/estimates.png"><img src="docs/images/estimates.png" width="31%" alt="Editing nine Trail guide estimates with Focus stars beside the minutes, totaling eight and a half hours"></a>
</p>

On **Android**, you can [start on the phone alone](docs/android.md#start-on-this-phone) or [pair with your server](docs/android.md#pair-your-phone). Edits save locally, reminders work offline and paired devices sync when they reconnect.

## Run locally

Planner is built for one person. A single Rust executable serves the web app, HTTP API and MCP endpoint. It stores your plan in SQLite.

From the repository root, use the [pinned Rust toolchain](rust-toolchain.toml), [Node.js](.node-version), npm and a C compiler for bundled SQLite. Choose your calendar’s IANA time zone on first launch.

```sh
scripts/build
target/release/planner serve --zone America/New_York
```

Open [Planner on this computer](http://127.0.0.1:4180). Name the browser and enter the six-digit code from the terminal. You’ll start with an empty **Inbox** in `data/planner.sqlite`. The build embeds the web app, so only the executable needs to run.

**Try it.** Create a task in Lists and tap the sun beside it to **Add to Today**. Open Calendar and drag the task’s dotted grip from the Day list onto the schedule. Press **Ctrl+K** or **⌘K** to find it again.

> [!IMPORTANT]
> The server listens on loopback by default. Plain HTTP exposes plan data and credentials to anyone who can read the traffic. Follow the [server guide](docs/server.md) before connecting another device or setting up a proxy.

## Connect an agent

In **Devices and agents**, create a credential for one agent. Give your MCP client the Streamable HTTP endpoint `http://127.0.0.1:4180/mcp` and the credential as a bearer token. Start with read-only access. Choose **Custom** to grant individual actions, including access to a device’s screen or selection.

- “Where could I fit 45 minutes of work before lunch?” uses the [free-time search](docs/queries.md).
- “Show the packing checklist on my phone” uses [Show on my device](docs/commands.md#show-on-my-device) and task access.
- “Estimate just the tasks I selected” uses [Read selected tasks](docs/commands.md#read-selected-tasks). Saving the estimates also requires write access.

The CLI uses the same tools. Set `PLANNER_URL` to the server URL and `PLANNER_TOKEN` to the agent credential in your environment.

```sh
target/release/planner tools
target/release/planner call query_view '{"layout":"agenda","date":"today"}'
```

## Guides

- [Using Planner](docs/guide.md) · [Scheduling and reminders](docs/time.md) · [Themes](docs/appearance.md)
- [Android setup and builds](docs/android.md) · [Server operation and backups](docs/server.md)
- [Agent queries](docs/queries.md) · [Editing a plan](docs/commands.md) · [MCP contract](design/mcp.md) · [Tool schemas](docs/tools.json)
- [Product design](DESIGN.md) · [Release process](docs/release.md) · [Changelog](CHANGELOG.md)

## Verify changes

Install the web dependencies and Chromium once, then run the verification suite.

```sh
npm ci --prefix web
(cd web && npx playwright install chromium)
scripts/verify
```

Use `scripts/verify --release` for optimized builds, [dependency advisory checks](docs/release.md#check-security-advisories) and [Android checks](docs/android.md#build-and-verify). Install cargo-audit first. Android instrumentation runs separately. If Gradle dependencies are cached, set `PLANNER_GRADLE_OFFLINE=1`. Advisory checks still need network access.

After changing tool contracts, rebuild and run `target/release/planner schema > docs/tools.json`. Review the result with the [MCP contract](design/mcp.md). The SDK test runs the [documented example](docs/commands.md#a-complete-exchange) against a disposable database.

To refresh the screenshots after running `scripts/verify`, run `npm run test:browser --prefix web -- test/readme.spec.ts`. The [capture test](web/test/readme.spec.ts) builds a fictional week in a temporary database. Review the six PNGs in `web/test-results/readme-*/` before copying them to [docs/images](docs/images/).
