# Planner design review

[Requirements](../DESIGN.md) · [Interactive prototype](Planner.html) · [MCP and views](mcp.md) · [Settings](../DESIGN.md#settings)

**20 December 2026 · Recommendations before implementation.** Neon, Claude Opus and three independent reviewers examined the product flows, architecture and Android design. The observations below describe the mockup. The [workstream scope](../DESIGN.md#workstream-scope) records subsequent decisions, including Kevin’s addition of the theme builder as the final milestone. The later idea of displaying a view across devices came up during the review and is discussed [separately](mcp.md#show-a-view-on-connected-devices).

**Keep the stack and the three main views.** Rust, Tokio, Axum, SQLx with SQLite, rmcp and an embedded React 19, TypeScript and Vite client fit a personal service. Keep the Pages controls and styling. Lists owns the backlog. Today and Calendar show references to those tasks. Retain the independent Day list and empty-hour controls. The most important work is defining how one action behaves everywhere.

## What changed after review

The review examined revision 3. These changes in revision 4 address the most visible findings.

- **Scheduling and mobile.** The editor labels Day list entries and timed sessions separately, and session numbering counts timed entries only. The schedule form and calendar check overlaps across lists. Dragging an untimed task into the grid keeps its existing clock reminder. Week removes the second date strip on a phone and moves Add to the toolbar.
- **Keyboard and organization.** There is one Tab entry into the time grid. Task focus recovers after completion, filtered reordering uses visible neighbors, and returning to Lists restores the filter. Saved views are available in Lists and Today can switch between contexts.
- **Time and reminders.** Sessions and events support repeat rules and occurrence changes. Notes support Markdown preview and search. Editor layouts, notification defaults and pausing are interactive. The mockup still uses a fixed sample clock.
- **For implementation.** The data model, concurrency, live update stream, per-agent permissions, real device sync and native reminder delivery still belong to the app build. The five reviewers assessed the proposal and earlier mockup. The updated browser checks are separate from that review.

## What the prototype revealed

The browser checks used disposable Chromium sessions on desktop and phone layouts down to 320 × 568. Native Android delivery and server behavior still need implementation and tests.

| Observation | Recommendation for the build |
| --- | --- |
| Add **Draft FAQ** to Today and book one block. [Day](../web/src/schedule.tsx) shows “Session 2 of 2” and the [editor](../web/src/editor.tsx) has two buttons reading “Wed 13”. | Count only timed sessions. Label the choices “Wed 13 · Day list” and “Wed 13 · 4:30 PM”. Preserve both Today and Add to Calendar actions. |
| Work hides the Home dentist appointment. Creating directly at 1 PM allows a collision. [Schedule from Lists](../web/src/organizer.tsx) warns. [Dragging](../web/src/planner.tsx) Send mockups into the grid drops its 2 PM reminder. | Use one preview for create, move, drag and defer. Check all commitments for the owner. Following Kevin’s clarification, [overlaps are allowed](../DESIGN.md#scheduling-a-task) with a notice. Keep deadline warnings and reminder changes distinct. |
| Week has 336 half-hour buttons in the Tab order. Completing a task under Open can drop focus to the document. A filtered reorder can move a hidden neighbor while leaving the visible order unchanged. | One Tab stop per collection, arrows within it, Enter and an actions menu. Restore focus using the [keyboard rules](../DESIGN.md#keyboard-shortcuts). Reorder against visible neighbors in one list. Keep combined views read-only for ordering until their order is defined. |
| At 320 × 568 the Week grid had about 114 px left and Add covered part of it. | Combine date headers and move Add out of the drop area. Test a long Day list, compressed hours and a drag across the edge. Keep obvious touch actions even in a denser list layout. |

## Choices to settle with Kevin

1. **Context.** Use the same selector in all three views. Start Today on Everything and make any narrowing obvious. Let a saved filter combine lists and tags. Treat appointments as independent events, optionally associated with a list for context. Decide if a separate calendar or project record earns its place.
2. **Unfinished work.** Keep yesterday’s entry on yesterday. Surface unfinished work with a quick move to Today. Define how completing a task affects future blocks and reminders. Preserve finished sessions.
3. **Scheduling.** Choose working hours for Later today and whether dragging converts a Day list entry. Adding a block through Schedule keeps the entry. For conversion, show the reminder effect before committing. If the destination already has an untimed entry for that task on that date, preserve the source until resolved.
4. **Time and repeats.** Use one named Planner time zone, date-only deadlines and Day lists, and explicit start and end instants for timed blocks. Preserve the original monthly anchor so January 31 can map to February 28 and then March 31. Give occurrences stable IDs and retain completed history. Set rules for skipped or repeated hours, overnight events, late completion and editing one occurrence. Confirm scope for repeating meetings and multi-day events.

## Components and data flow

- **React shell** owns destinations, history, sidebar, focus, shortcuts and appearance. Lists, Today and Calendar share task rows, source badges, placement labels, actions and detail panels. Use one calendar coordinate system for labels, keyboard movement, drag targets and compressed gaps. Preserve Android Back to the exact list and filter.
- **Settings** apply and autosave immediately. Keep task scheduling, list moves and deadline changes explicit. Opus suggested autosaving task fields too. Evaluate that separately from preferences. Undo reverses one action by this client, with revision checks. The mockup’s whole-collection restore would erase unrelated edits.
- **Rust operations** enforce the same rules through HTTP, CLI and MCP. Store stable IDs for lists, tasks, tags, views, Day entries, sessions, events and reminders. Enforce one current entry per task and date. Convert a placement atomically, including approved reminder changes. Use durable order keys with an explicit rebalance rule.
- **SQLite** has [one writer at a time](https://www.sqlite.org/isolation.html). Use short write transactions, foreign keys on each connection and bounded waits. Commit the mutation, revisions, deletion markers, change sequence and retry receipt together. Recheck authority and match caller, operation ID and original input before replay. A lost reply to Add to Today retried after midnight must return yesterday’s entry. Invalidate stale cursors after a restore.
- **Queries** share one evaluator across screens and agents. Match date and completion on the same session. Launch brief’s finished Monday block cannot satisfy “finished Wednesday.” Distinguish no placements from no upcoming plans. Pin dates, filter revision and order for pagination. Keep sync cursors distinct.
- **MCP** needs full coverage with typed inputs, results and errors. Both external reviewers noted overlap in the [tool matrix](mcp.md#proposed-tool-matrix). Try Today, missed and overdue as view presets. Retain separate actions wherever grants differ, especially deletion. Specify what each tool can disclose through details, counts and free-time searches. Decline incomplete availability checks when a custom grant excludes required data.

## Live updates and Android

Use one [server-sent event stream](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events) per open Planner window. Send small change notices and use ordinary HTTP for reads, writes and acknowledgements. On reconnect, catch up from the last applied cursor or refresh if it is too old. Preserve unsaved edits. Revoke streams with their device. Test idle disconnects, missed events, duplicate delivery and two clients editing the same block. A change to a task should refresh it in place.

Pair Android once. Keep its durable credential under native control and give the WebView a linked session. Both lose access on revocation. Restrict navigation to the configured server and keep the native bridge limited to requesting a reminder refresh. Test [LAN HTTP configuration](https://developer.android.com/privacy-and-security/security-config) on a physical phone and verify browser-generated IDs away from localhost. [randomUUID](https://developer.mozilla.org/en-US/docs/Web/API/Crypto/randomUUID) requires a secure context. Choose a UUID implementation that works with [getRandomValues](https://developer.mozilla.org/en-US/docs/Web/API/Crypto/getRandomValues) over HTTP.

Try a 30-day server-calculated reminder window. Show **Last updated** and **Scheduled through**. Replace the snapshot only after a complete refresh. Use [local alarms](https://developer.android.com/develop/background-work/services/alarms) for delivery and [background work](https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work) for opportunistic refresh. Rebuild alarms after reboot. Test a moved session and an unchanged deadline while offline. A disconnected phone can still alert on stale information.

## Recommended build order

1. Prove **Draft FAQ** end to end through SQLite, pairing, HTTP, browser, CLI and a real MCP client. Add to Today, schedule, remove each placement independently and verify the task stays in Atlas. Test retries, conflicts, permission changes and Undo. Check LAN pairing and one native reminder early. Use [theme variables](../DESIGN.md#theme-support) from the first component.
2. Build the shared views, calendar geometry, search and change stream. Test the same fixtures with keyboard, touch and agent queries. Publish and validate schemas as each operation lands.
3. Finish recurrence, reminders and Android navigation. Verify settings recovery, revocation, migrations and backup restoration.
4. Finish with the [theme builder](../DESIGN.md#theme-builder). Test presets, named custom themes, live editing and autosave, Undo and Reset, and persistence after restart. On desktop and Android, check both palettes, keyboard focus, touch targets and drag timing at different calendar densities.

See [deferred work](../DESIGN.md#deferred-work) for full offline editing, Electron, agent-controlled navigation and the conditional activity history.
