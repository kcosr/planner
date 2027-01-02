# How Planner works

[User guide](docs/guide.md) · [Interaction rules](design/interaction.md) · [MCP contract](design/mcp.md) · [Android sync design](design/android-offline.md)

**A task has one home list. Planning it adds a reference to that task.** A deadline says when it is due. An estimate says how much work it might take. A Day list entry puts it on a date. A session sets aside time. Each can change independently.

In the [example week](README.md#one-task-two-work-sessions), **Draw trail map** belongs to **Trail guide**. The owner estimates 150 minutes and schedules 90 minutes on Monday and 60 on Friday. Finishing Monday’s session leaves the task open. If the owner moves Friday’s session to Thursday, the task is still due Friday. Removing both sessions leaves the task, estimate and deadline in place.

This document describes the behavior the browser, Android app and agent tools share. Keep it current when a change affects what a task means, how a view selects work or what a command saves.

## Personal use and full access to content

Planner serves one owner and their authorized agents. Shared calendars, task assignment, Google Calendar and Outlook sync, cloud push services and PostgreSQL are outside its scope.

Every limit or extra prompt should address a concrete problem, such as preventing accidental deletion or keeping a large calendar responsive. Avoid arbitrary caps on lists, tasks, text length, history or search results. Ordinary reads and reversible edits within existing permissions should work without repeated approval.

- Preserve the full text the owner enters. A compact row or search result can show a preview. Opening the item must reveal the entire value for reading, copying and editing. Never save a shortened preview over the original.
- Make all permitted planning data retrievable through the UI, HTTP, CLI and [MCP](design/mcp.md#views-search-and-queries). Keep titles, dates, identifiers and content legible. Protect credentials and respect deliberately restricted agent grants.
- If a real technical limit applies, explain it and offer a way to continue. Preserve the input when a save fails. For large result sets, show when more remains and make the last result reachable.

## Tasks and their plans

| Record | What it owns | What can change independently |
| --- | --- | --- |
| Task | Stable ID, home list, title, notes, link, checklist, tags, star, estimate, deadline and completion state | Only an explicit list move changes its home. Each placement reads the same task details. |
| Day list entry | An untimed placement and its order on a date, optional repeat and clock reminder | A task can have one entry on each of several dates. Reordering one date preserves its other dates and home list order. |
| Work session | A timed placement of one task, with duration, optional repeat, alerts and finish state | A task can have any number of sessions, including several on one day. |
| Appointment | A list, title, notes, link and its own scheduled time and alerts | It can repeat. It has no task, checklist or completion state. |
| Deadline completion | The deadline settled and the actual completion date in Planner’s time zone | Each entry in a repeating task’s history has its own ID so the owner can correct or remove it. |

### Item links

A task or appointment can have one HTTP or HTTPS URL. Every placement shares it. The title opens the editor and a separate action opens the link. Search includes the address.

[Share to Planner](docs/android.md#share-to-planner) on Android opens an editable, unscheduled task draft with the first web link and remaining text. It does not fetch the page. Queue shares behind unfinished edits. The owner can pick any list, even outside the active view.

[Matching an existing link](docs/android.md#share-a-link-you-already-saved) includes completed tasks and hidden lists. Compare the whole address, allowing equivalent spellings. Offer to open a match, append a note or create a separate task. Only the owner chooses a match. Preserve the existing note and the draft through conflicts. If the link changed, ask again. Agents can [find and append to the same records](docs/commands.md#add-to-an-existing-note).

### Task notes

Preserve the original multiline text when editing, searching, moving or unscheduling the task. The Markdown preview renders headings, emphasis, lists, links and code. Editing returns to the source. A checkbox in the text has no effect on the task or its checklist.

### Task checklists

Each step has a stable ID, text, check mark, manual position and revision. A step change also advances the parent task’s revision. Checking every step leaves the task open. Completing the task, advancing a deadline or finishing a session leaves every check mark intact. Search returns the parent task. Removing the task removes its steps.

The task editor keeps step edits in its draft. The [checklist panel](design/interaction.md#checklists) saves checks immediately. A duplicated task starts with fresh, unchecked steps. Recovery and import preserve check marks. An import preserves available IDs and allocates new ones for collisions. Recovered copies get new IDs. Only Undo can reuse a removed step’s ID. Agent access to remove a step has its own grant.

## Scheduling a task

Start from a task to propose a session, or choose a time in Calendar and pick an existing task, a new task or an appointment. Creating a task and booking its first session is one change. Cancelling creates nothing.

- **Estimated effort** is optional and ranges from 1 to 1,440 whole minutes. It supplies a starting duration. Editing it leaves saved times intact. [Edit estimates](design/interaction.md#estimates) counts each task once and saves all changed estimates together.
- **Dragging a Day entry onto the grid** moves that placement into the time slot. **Schedule → Add to Calendar** keeps the Day entry and adds a session. Unscheduling a session removes just that booking and its alerts.
- **Overlaps** are allowed. Warn about other commitments, including hidden ones. Keep overlapping items individually selectable. Free-time searches use the entire schedule.
- **Time** follows one calendar zone across devices. Weeks start on Monday. The default workday for free-time suggestions is 09:00–17:00. Durations measure elapsed minutes. A block may end at midnight. Split overnight work across dates. See [time and recurrence](docs/time.md) for clock changes and month boundaries.
- **Repeats** on Day entries, sessions and appointments can run daily, weekly or monthly through an optional inclusive end date. The plan ID and date identify an occurrence. An edit can affect one occurrence, this and future occurrences or the series. Preserve finished and detached occurrences. Other series on the same task are independent.

### What completion means

| Action | Effect |
| --- | --- |
| Check a task in Lists or a one-time Day entry | Complete the task, or record one completion of its repeating deadline. Keep placements. |
| Check a repeating Day entry | Check that routine on that date. Other dates, sessions and the parent task stay as they were. |
| Check an open session in Day or Calendar | Finish this session and check a repeating Day entry for this task and date in one undoable change. Other sessions keep their own status. Reopening the session alone leaves the routine checked. |
| Tap a checked session circle | Reopen a completed task first. If a deadline completion covers the date, undo the latest completion when that clears the date, or open Completion history for review. Otherwise reopen the session alone. |
| Choose **Finish this session** from the menu | Finish the selected occurrence only. **Complete task** acts on the parent. |
| Check a checklist step | Change the step. All dates, sessions and deadlines stay as they were. |

A completed task keeps its bookings and suppresses pending alerts. Its sessions retain their own finish state. A [repeating deadline](docs/time.md#repeating-deadlines) leaves the task open and records each completion. Fixed daily, weekly, monthly or yearly rules advance one deadline at a time, even when late. Only an explicit skip can bypass dates. A rule based on days after completion counts from the actual date of the work, so an early completion can produce the same due date again.

A completion can cover Day entries through the date it settles. Undoing the latest completion restores that deadline. Correcting a completion date recalculates a deadline only when it depends on that completion. Stopping the repeat preserves the deadline and history.

## Lists, Day and Calendar

- **Lists** shows the backlog, including unscheduled tasks with deadlines. Each task has one row. The owner can change manual order or sort without changing stored positions.
- **Day** follows today in Planner’s time zone until the owner chooses a date. **Today** resumes following the clock. The agenda shows untimed work in Day order and sessions and appointments in start order. When a task has sessions that day, show each session and suppress its untimed row. Keep that entry, its position and its clock reminder. Show the reminder on the first session. Removing the last session reveals the entry again. Agent agenda queries follow the same rule.
- **Calendar** shows the schedule, open Day entries or both. The standalone Day list includes all matching open entries. In **Both**, omit the upper row when the task has a session on that date. Finished slots stay on the grid. Short bookings expand the time ruler and the grid together to keep labels and controls usable. See [Calendar interactions](design/interaction.md#calendar).

Lists and Day have independent **Open**, **Done**, **All** and text filters. Day checks the status of the row, including each timed session. Appointments stay visible across status choices. Opening Calendar from Day carries the date, view and list. Android’s Calendar tab returns to its own last date. See [navigation](design/interaction.md#navigation) for Back and restore behavior.

### Views and filters

One active saved view or temporary filter applies across the three screens. A list selection can narrow it further. Lists, tags and saved views use stable IDs across renames. Applying a custom filter changes the current window. **Save as view** creates a reusable rule. Store the rules and evaluate them against the current records and clock.

- **Estimate** tests the task on every placement. Numeric bounds are inclusive. An active estimate rule excludes appointments.
- **Has time slot** in Lists finds unfinished sessions on any date, including missed sessions. Day and Calendar check the displayed date. Appointments count as timed. A task with both kinds of placement on one date falls on the timed side. Missed work uses the original booking.
- **No upcoming plan** looks for open tasks without current or future plans. An unfinished session that ended yesterday can satisfy both **Has time slot** and **No upcoming plan**.
- **Due within** and **Overdue** match either deadline condition when both are enabled. The other conditions narrow the result. See [saved view conditions](docs/time.md#saved-view-conditions) and [filter interaction rules](design/interaction.md#editing-filters).

### Global search

[Search everywhere](design/interaction.md#global-search) looks across views and lists. In New list or Edit list, the owner can exclude the list’s contents from default results. Search can include them again until the dialog closes. List names remain searchable. Exclusions leave browsing, reminders, scheduling and agent access unchanged.

### Missed work and deadlines

A deadline becomes overdue the day after it passes. A session becomes missed when it ends unfinished. A one-time untimed entry can be missed after midnight. An unchecked repeating Day entry stays on its original date and never joins Missed. Nothing rolls forward automatically.

Today’s suggestions show the latest missed occurrence once per task, with older ones available. If that task is also due or overdue, keep its deadline on the missed suggestion. **Due** also shows deadlines on other dates. A suggestion reserves no time. [Rescheduling](docs/time.md#reschedule-missed-work) moves only the selected occurrence. Warn before dropping alerts or planning beyond a deadline. Changing the deadline requires a separate decision.

## Notifications for scheduled time

The shared default sets lead times for sessions and appointments. An item can inherit, turn off or replace the default. A schedule or occurrence can override the item. The most specific setting wins. Relative alerts move with the block. Day reminders use a clock time. Deadline reminders are independent. Reminders for the same occurrence and instant combine. Alerts for different commitments stay distinct.

### Pause all notifications

Pausing suppresses delivery and preserves reminder settings, planned work and the reminder list. On resume only future alerts are eligible. A disconnected phone uses its last known settings.

### Acting on an alert

Snooze changes one alert. Dismissal, rescheduling and completion are separate actions. Validate the alert against the current plan in the same transaction as the change. Stale or repeated taps must leave newer work intact. See [reminder actions](docs/time.md#notifications).

### Android reminders

Android builds a rolling 30-day schedule from the working copy. Rebuild it after local saves and sync, clock or time zone changes, reboot and periodic maintenance. A delivery record for each plan, occurrence and effective time prevents normal retries from duplicating an alert. Check the global switch and current permissions before delivery. Tapping an alert opens the relevant local task or event. Its buttons follow [Acting on an alert](#acting-on-an-alert).

Keep **Background reminders** and **Background sync** independent. Reminders can continue without network access. While disconnected, the phone can only honor changes it knows about. In-app alerts can still appear when Android notification permission is denied. See [scheduling and phone replacement](docs/android.md#what-gets-scheduled).

## Agent access to planning data

An agent with the full read-only preset can retrieve the planning data behind the owner’s views without requiring the owner to open one first. Add read and query support with each new type of planning data or filter. Publish input and output schemas and return validated structured results for every tool. The [MCP contract](design/mcp.md) covers discovery, grants, revisions and retry behavior.

- [Read selected tasks](docs/commands.md#read-selected-tasks) requires a separate grant. Share the selected visible rows in order. A Day routine identifies one occurrence. Each pairing’s report lives in memory. Withhold stale or unsynced groups.
- [Show on my device](design/mcp.md#show-a-view-on-connected-devices) requires its own grant. Target one connected pairing. An idle client can navigate immediately. A busy client offers **Open** and **Dismiss**. Opening can close the sidebar. Preserve drafts and selections. A checklist request opens the steps or the empty task’s Checklist editor. Ordinary reads leave navigation alone.

## Implementation decisions

The [Rust service](Cargo.toml) embeds the React and TypeScript [web app](web/src/) and serves HTTP, a change stream and [MCP](src/mcp.rs). Browser, CLI and agent operations share a [typed registry](src/registry.rs) and one set of planning rules. The service uses SQLite with [versioned migrations](migrations/) and an in-process snapshot for search and filtering.

- **Lists and views.** Names are unique within each type after normalization and case folding. Both reserve Everything, Focus, All tasks, Unscheduled and Starred. Deleting a view leaves its records intact. A list must be empty, unused by views and have at least one other list remaining before deletion.
- **Focus.** Each window can narrow the current view and list to starred tasks and appointments. Saved views can set Focus when selected. The owner can always toggle it again without editing the view. See [views and search](design/interaction.md#views-and-search).
- **Changes and Undo.** Apply grouped commands in one transaction. Check permissions and revisions before changing records. In the browser and on Android, the owner can undo the last reversible change on that device, including a task deletion, if intervening edits permit. Agents have no Undo. Once Undo is unavailable, recovery requires a [backup](docs/server.md#backup-and-restore). A restored database has a new epoch and requires fresh pairing.
- **Activity.** The owner can review committed changes by device, action and time. Exclude notes, credentials and individual keystrokes. Retrying a request adds no duplicate entry. Keep activity and credential administration separate from agent planning queries.
- **Preferences.** The calendar zone, shared editor layout, notifications, selected theme and saved themes follow the owner. The device remembers its appearance mode (System, Light or Dark), layout overrides, calendar display, shortcuts, row labels and confirmations. See [settings](design/interaction.md#settings).

### Offline planning and sync

A browser reads the server. The Android app reads its own SQLite copy every time, including when online. Choose phone-only use or pair for a shared plan. The APK contains the complete interface and the [same Rust planning rules](offline/src/lib.rs) used on the server. Only the native client contacts the selected server address. See [sync design notes](design/android-offline.md) and [phone setup and recovery](docs/android.md).

- **Server addresses.** Pair once. Show **Home** and **Tailscale** together in one form. Require at least one address. **Check and save** verifies all new URLs for the same server before saving either field. Keep the active URL when the owner moves it between fields. In **Sync details**, [choose Home or Tailscale](docs/android.md#switch-between-home-and-tailscale) to start sync. Remember the selection on this phone for foreground and background use. Never switch on connection failure. Keep the same plan, drafts, reminders, pending changes and review decisions.
- **Save.** Preserve stable IDs and record revisions. Commit each command group, reminder inputs, Undo data and the pending action in one local transaction before publishing a result. Keep the last confirmed data and a working copy with pending edits. Store large records in chunks so a long note can survive process restart.
- **Updates.** A foreground event stream signals a new server sequence. Read coalesced changes since the last applied cursor, including deletions. Replace changed parent items with all of their plans. Bootstrapping a device or changing the record format requires a complete snapshot. Never advance the cursor from a save receipt alone.
- **Delivery.** Persist the exact request before sending it. Retry an uncertain transmission under the same operation ID. A definitive rejection allows a new attempt with updated guards. Recheck current authorization and identity on every attempt.
- **Differences.** Merge independent fields, placements and [checklist steps](design/android-offline.md#checklist-steps). Moving Thursday’s session on a phone and editing Monday’s on desktop can both succeed. If both devices move the same session to different times, show the original, phone and server proposals for review. Continue sending independent work.
- **Recovery.** A failed address check leaves local planning and reminders available. Lock the plan and pause reminders on verified revocation, a verified epoch change or rollback, or local key loss. Require local owner authentication to [keep a private copy](docs/android.md#keep-a-private-copy) from either a locked or a paired plan. Pairing that copy again requires an import review. Keep the pre-import copy until the owner explicitly removes it or discards the plan. A browser export contains only server-accepted work. A phone export includes its local changes.

### Device pairing and LAN access

The [server](docs/server.md) binds to loopback by default. Enroll each browser and Android device separately with a short-lived, single-use code. Rate-limit attempts and issue a named credential. The server checks its authority on every visit. Pairings last until revoked. Revoking one closes its active connections. Clearing local data leaves the server registration in place. Each agent uses a separate credential.

**Device access.** SQLite stores credential hashes. The browser uses an HttpOnly, SameSite cookie with origin and request checks. A [paired phone](docs/android.md) stores one long-lived credential protected by Android Keystore. Native code [verifies the selected address](design/android-offline.md#server-addresses) before sending that credential for sync or owner administration. Limit the listener to the intended network and configure its public origin when using DNS.

**Transport trade-off.** Pairing controls who gets a credential. Plain HTTP provides no encryption, reliable server identity or protection against modification in transit. Someone able to observe the traffic could read plans or reuse a captured credential until revoked. Someone able to alter traffic could change the web app or requests. This applies to enrollment, subsequent visits and networked agents. Use this mode on a trusted LAN. [MDN explains the protections provided by TLS](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Transport_Layer_Security).
