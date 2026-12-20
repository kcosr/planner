# Operating Planner

One process serves the browser app, HTTP operations, event stream and MCP. SQLite is the only database. The release executable embeds the web assets and needs no Node process.

## Address and data

| Input | Default | Purpose |
| --- | --- | --- |
| `--database` or `PLANNER_DATABASE` | `data/planner.sqlite` | Path on the server. Use the same absolute path for serve, pair and backup. |
| `serve --listen` or `PLANNER_LISTEN` | `127.0.0.1:4180` | Bind address and TCP port. A specific LAN IP works too. |
| `serve --origin` or `PLANNER_ORIGIN` | Direct IP or localhost and listening port | Set the exact browser origin when using DNS or a reverse proxy, for example `http://planner.home:4180`. |
| `serve --zone` | `UTC` | Calendar zone for new databases. One calendar zone applies across devices. |

A proxy must preserve the public Host and browser Origin, stream `/api/changes` without buffering, and forward both `/api` and `/mcp`. Give each installation a distinct hostname or IP to keep browser cookies separate. Use a local filesystem. Keep the database and backups private. WAL and SHM files beside the database are part of normal operation.

## Pairing and recovery

On startup the service prints a code when there are no paired owner devices. To replace a lost or expired code run `planner pair --database /path/to/planner.sqlite`. A fresh code invalidates the previous code. Ten incorrect guesses invalidate it as well. Every paired device can manage this personal installation. Keep pairing codes and displayed agent credentials private. Revoke unused devices and agents in **Devices and agents**.

Registrations have no time limit. A browser can forget its cookie after prolonged inactivity or when site data is cleared. Pair again if that happens. The Android registration and its WebView session share one revocation control. Agent credentials are distinct. Each request checks the current registration and permissions.

Plain HTTP supports non-loopback use. Anyone able to observe or change that traffic could read personal data, copy credentials or alter content. Pairing does not encrypt subsequent traffic. Choose a trusted network or provide encrypted transport.

## Backup and restore

```sh
planner backup /backups/planner-sunday.sqlite --database /data/planner.sqlite
planner restore /backups/planner-sunday.sqlite --database /data/planner-restored.sqlite
planner serve --database /data/planner-restored.sqlite
```

The backup is a consistent SQLite snapshot taken with `VACUUM INTO`, even while the service is running. Use fresh destination filenames. Restore from a Planner backup into a new file, never directly over a running server. Stop the old instance before switching the service to the new path. Restore checks the database, migrates it, changes the database epoch, invalidates previously issued codes and revokes existing device and agent credentials. It preserves tasks, placements, history and shared preferences. Pair again and issue fresh agent credentials.

Keep backups secure and test a restore periodically. A backup contains personal information and the records needed to validate device and agent credentials. It is unencrypted.

The HTTP and MCP transports accept up to 16 MiB in one request. Pairing uses an 8 KiB envelope and a device or agent label can have 256 characters. Oversize requests return HTTP 413 without applying any changes. Split compound requests or reduce the input before retrying. This transport limit does not shorten a displayed or stored note.
