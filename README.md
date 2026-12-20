# Planner

Keep a personal backlog in **Lists**, pick a few tasks for **Today** and reserve time alongside meetings in **Calendar**. Each task lives in one list. It can have an optional deadline, several Day list entries and any number of work sessions. Removing a placement leaves the original task intact.

## Run locally

Use the Rust toolchain in `rust-toolchain.toml`, Node from `.node-version`, npm and a C compiler for bundled SQLite. Build the web bundle before the service so the executable includes the UI.

```sh
npm ci --prefix web
npm run build --prefix web
cargo build --locked --release
target/release/planner serve --zone America/New_York
```

Open [Planner on this computer](http://127.0.0.1:4180). Enter a device name and the six-digit pairing code printed in the terminal. The first run creates `data/planner.sqlite` with an empty Inbox. Choose your own IANA time zone when creating the database or change it later in Settings. For another device use **Devices and agents** or run `target/release/planner pair` with the same database path. Issuing another code replaces any unused one. Each code works once, for five minutes.

To use a trusted LAN, pass `--listen 0.0.0.0:4180` to `serve` and visit the machine's LAN address from your phone. Plain HTTP carries your data and credentials in clear text. Keep the service on a network you trust. See the [operating guide](docs/server.md) for DNS, storage and backups.

## Try it

1. In Lists, create a list and enter a task. Give it notes or leave just the title.
2. Choose **Add to Today** and then **Schedule**. Set a time and choose **Add to Calendar**.
3. In Today, remove the untimed entry. The session remains. Unschedule it too. The task is still in its original list.
4. Use **Ctrl+K** or **⌘K** to jump to a task, meeting or list. Open **Keyboard shortcuts** in the sidebar for more actions.

## Connect an agent

Use **Devices and agents** to issue an individual agent credential. Connect a Streamable HTTP client to `/mcp` using that bearer credential. Read-only access is the default. Choose read/write or grant individual tools, including separate permissions for deleting lists and saved views. The CLI uses `PLANNER_URL` and `PLANNER_TOKEN`.

```sh
target/release/planner tools
target/release/planner call query_view '{"layout":"agenda","date":"today"}'
target/release/planner schema
```

[Android app](docs/android.md) · [Search and queries](docs/queries.md) · [Write operations](docs/commands.md) · [Time and reminders](docs/time.md) · [Product requirements](DESIGN.md)
