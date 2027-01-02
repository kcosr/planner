# Operating Planner

One process serves the browser app, HTTP operations, event stream and MCP. SQLite is the only database. The release executable embeds the web assets and needs no Node process.

## Address and data

| Input | Default | Purpose |
| --- | --- | --- |
| `--database` or `PLANNER_DATABASE` | `data/planner.sqlite` | Path on the server. Use the same absolute path for serve, pair and backup. |
| `serve --listen` or `PLANNER_LISTEN` | `127.0.0.1:4180` | Bind address and TCP port. A specific LAN IP works too. |
| `serve --origin` or `PLANNER_ORIGIN` | Direct IP or localhost and listening port | Set the exact browser origin when using DNS or a reverse proxy, for example `http://planner.home:4180`. |
| `serve --zone` | `UTC` | Calendar zone for new databases. One calendar zone applies across devices. |

A proxy must preserve the public Host and browser Origin, stream `/api/sync/events` without buffering, and forward both `/api` and `/mcp`. Give each installation a distinct hostname or IP to keep browser cookies separate. Use a local filesystem. Keep the database and backups private. WAL and SHM files beside the database are part of normal operation.

### LAN and Tailscale

Use one Planner process for all clients so they share a database and live updates. The listener chooses where TCP connections arrive. An explicit origin restricts which public address the client may use.

| How to reach Planner | Listener | Origin |
| --- | --- | --- |
| Only this machine | `127.0.0.1:4180` | Leave unset |
| Only one assigned IPv4 address | That IP and port, such as `100.90.10.20:4180` | Leave unset for the numeric URL |
| Both the LAN IP and [Tailscale IP](https://tailscale.com/docs/concepts/tailscale-ip-addresses) | `0.0.0.0:4180` | Leave unset. Use each IP with the same HTTP port |
| One [MagicDNS name](https://tailscale.com/docs/features/magicdns) or reverse proxy URL | An address reachable directly or by the proxy | Set the exact public URL, including scheme and any nonstandard port |

With the wildcard listener, both `http://192.168.1.25:4180` and `http://100.90.10.20:4180` can serve the same plan. Replace both examples with the host’s addresses. The wildcard covers **every IPv4 interface**. Restrict incoming connections to the desired networks on the host. Planner currently has one listener and accepts one explicit origin. Setting an explicit name excludes direct numeric URLs. A specific bind address must exist when the server starts.

Each browser address has its own cookie. On Android, pair once and [switch between Home and Tailscale](android.md#switch-between-home-and-tailscale) in **Sync details**. Both addresses must reach the same running service. A copy of the database can pass the phone’s verification check and then diverge. Never run two copies of the plan. If the Tailscale address works everywhere you need it, you can save just that one.

### Long-running Linux service

Use the [example systemd unit](planner.service) as a starting point. It assumes a dedicated `planner` user and group, the release binary at `/usr/local/bin/planner` and a system service. Build with `scripts/build`. Only `target/release/planner` is needed at runtime. Choose the listener and initial calendar zone before starting it. The example starts on loopback and uses UTC.

[systemd’s StateDirectory](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#RuntimeDirectory=) keeps the database in `/var/lib/planner` across restarts. The unit discards startup stdout to keep pairing codes out of the journal. Errors go to the journal. To obtain a code privately, run the following as the service account after startup.

```sh
/usr/local/bin/planner pair --database /var/lib/planner/planner.sqlite
```

Check `GET /health` at each intended address, pair a test client and verify that changes reach another open view. Confirm that a restart retains the data and pairing. Choose a backup schedule, destination and retention period, then test a restore into a separate file before relying on the installation.

## Pairing and recovery

On startup the service prints a code when there are no paired owner devices. To replace a lost or expired code run `planner pair --database /path/to/planner.sqlite`. A fresh code invalidates the previous code. Ten incorrect guesses invalidate it as well. Every paired device can manage this personal installation. Keep pairing codes and displayed agent credentials private. Revoke unused devices and agents in **Devices and agents**.

Registrations have no time limit. A browser can forget its cookie after prolonged inactivity or when site data is cleared. Pair again if that happens. A paired phone uses its registration for native sync and owner administration. Revocation stops server access. A phone can still use its downloaded plan until it verifies the revocation. See [recovery](android.md#connection-problems-and-recovery). Agent credentials are distinct. Each request checks the current registration and permissions.

**Update the server before Android.** The phone uses `POST /api/sync/verify` before sending a saved credential, even with one address. Forward this route without redirects or an interactive login. Keep the phone and server clocks within five minutes of each other. A successful `GET /health` shows reachability only. An old server, a missing registration or a proxy returning 401 can leave the phone working offline until verification succeeds.

Plain HTTP supports non-loopback use. Anyone able to observe or change that traffic could read personal data, copy credentials or alter content. Pairing and address verification cannot encrypt HTTP or prevent an active relay. Choose a trusted network or provide encrypted transport.

## Backup and restore

Choose **Settings → Server backup → Export Backup** in a paired browser to download a current SQLite snapshot. You can restore it with the same command as a CLI backup. It contains the entire server database, including private information and credential hashes. Store it securely. Pending phone changes only exist on the phone until accepted. Use an [encrypted phone backup](android.md#backups) to preserve them independently.

```sh
planner backup /backups/planner-sunday.sqlite --database /data/planner.sqlite
planner restore /backups/planner-sunday.sqlite --database /data/planner-restored.sqlite
planner serve --database /data/planner-restored.sqlite
```

Before upgrading, back up with the running version, check the backup and stop the old server. Replace the executable and start the new service. Only one version should serve the database. The backup command preserves the source schema, even if run with a newer binary. Use the pairing command from the running release. Pairing refuses a different schema so it cannot start an upgrade.

Startup migrates saved views and Undo records to storage format 13. Starred-only views turn on Focus when selected. Other views keep the current setting. Display requests and selection sharing require display version 6.

The server and Android app use sync protocol 10 for per-list global search exclusions. After the server upgrade, reload open browser tabs and install the matching [Android APK](android.md#pair-your-phone). Keep the pre-upgrade backup. Older servers cannot read the new view fields or accept the updated sync protocol. Even a protocol 9 server using format 13 can reject list records saved by this version with exclusions off. Check database compatibility before reverting the executable.

The backup is a consistent SQLite snapshot taken with `VACUUM INTO`, even while the service is running. Use fresh destination filenames. Restore from a Planner backup into a new file, never directly over a running server. Stop the old instance before switching the service to the new path. Restore checks the database, migrates it, changes the database epoch, invalidates previously issued codes and revokes existing device and agent credentials. It preserves tasks, placements, history and shared preferences. Pair devices again and issue fresh credentials only for agents you still need.

Keep backups secure and test a restore periodically. A backup contains personal information and the records needed to validate device and agent credentials. It is unencrypted.

### Rebuilding the server

Before a planned rebuild, sync the phone, resolve differences and check **Sync details**. Save a server snapshot and an [encrypted phone backup](android.md#backups) off the machines being rebuilt. **Keep the phone paired.** Unpairing removes its local copy.

| What survived | How to resume |
| --- | --- |
| The current database with its registration and history intact | Start one service. If its URL changed, [replace the address](android.md#switch-between-home-and-tailscale). Once the phone verifies the same registration and database history with no rollback, sync resumes with pending edits. |
| A server backup | Run `planner restore` as above. [Keep a private copy](android.md#keep-a-private-copy) on the phone, pair with a new code and [review the import](android.md#bring-a-private-plan-into-a-shared-plan). A backup made before pairing may have no record of this phone, so the plan can remain open. |
| Only the phone plan | Start a fresh server. Recover the private plan or restore its encrypted backup on an empty installation. Connect and review the import. Map Inbox to the new Inbox and select the missing records you want. You can recover only what the phone held. |
| The server is intact but the phone was replaced | Pair the new installation to download the plan. If an encrypted phone backup has newer work, restore it first on an empty installation, then connect and review the import. |

With several phones, start with the most complete copy. Check **Sync details** after each import before removing any originals. Restored records get new IDs, so review the other phones carefully to avoid duplicates.

## Request sizes

Ordinary HTTP and MCP requests accept up to 16 MiB. Native sync accepts larger attempts with a declared length, operation ID and digest. Allow space for temporary staging and configure your reverse proxy to pass these requests. Pairing uses an 8 KiB envelope and a device or agent label can have 256 characters. Oversize requests return HTTP 413 without applying any changes. Split compound requests or reduce the input before retrying. This transport limit does not shorten a displayed or stored note.
