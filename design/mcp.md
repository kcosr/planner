# Planner agent access and MCP coverage

[Product design](../DESIGN.md) · [Views and queries](#views-search-and-queries) · [Show a view on connected devices](#show-a-view-on-connected-devices) · [Tool contracts](#published-tool-contracts) · [Tool matrix](#tool-matrix) · [Device pairing](../DESIGN.md#device-pairing-and-lan-access)

**Agent contract · 1 January 2027.** Planner exposes 87 tools in catalog version 19 via stateless Streamable HTTP at `/mcp`. Use [query examples](../docs/queries.md), [write examples](../docs/commands.md) and `planner schema` for complete input and output schemas. The CLI and HTTP API share these names, rules and results.

## Required permission model

- Give **each agent a separate named credential**. The browser, Android client and other agents retain their own credentials. A device session cannot stand in for an MCP credential. Agent credentials grant no device or credential administration.
- **Read-only** is the default and covers the owner's full planning data, including completed, historical, unscheduled and future work. **Read/write** adds ordinary planning changes. **Custom** lets the owner allow individual tools per agent. Deny everything outside that agent’s current allowlist.
- **Deletion requires an explicit grant per destructive tool**, even for read/write agents. In Custom, select or clear Read, Write and Delete as groups or adjust individual tools. Search limits each group checkbox to matching tools. Confirm newly granted deletion permissions together before saving. Group selection stores only the current tool names. Editing a task cannot erase it. Removing a Day list reference or unscheduling one session must never delete the task.
- Apply changes immediately on the server. Filter discovery by current permissions and recheck every call, including calls over existing connections and calls made from cached tool descriptions. A revoked agent loses access, including open connections. Other agents and devices continue working. No restart, reconnection or credential replacement is needed for an allowlist change.
- Never allow an agent to issue credentials, pair clients, change its own grants, manage another agent or reconfigure the server.

## Views, search and queries

**Required coverage.** An authorized agent can discover what exists, open any planning view and inspect all its data without a running UI. Reuse the same server operations for the UI, HTTP API, CLI and MCP. Reading a view must leave the owner's selected view and filters untouched. A list’s `exclude_from_search` flag applies only to the global search dialog. Agent queries, including `search`, retain full access within their grants.

| Agent question | Required behavior with proposed tool names |
| --- | --- |
| What views can I use? | `list_views` discovers built-in and saved views. `get_view` describes the selected sources, filters, grouping, order and date settings. |
| Which lists can I use? | `list_lists` discovers home lists. `get_list` reads one by ID or name. A list and view can share a name. Use `list` and `view` independently or combine them to narrow the results. |
| What would I see in Work? | `query_view` evaluates the view against current data. Preserve the UI’s membership, grouping and ordering, including manual order. Accept a date or range for time-based views. Additional filters narrow the saved definition for that call only. |
| Where is something mentioned? | `search` accepts text alone or text with structured filters. Search titles, notes, URLs, labels and other user-facing text across lists, tasks, views, tags, events, Day list entries, sessions and reminders. Group typed hits and include enough context to distinguish matches. |
| Which items meet these conditions? | Support structured filters with no text term. Use `list_tasks` for one row per task, `list_sessions` for individual work blocks and `get_calendar` for untimed entries, events and sessions together. Offer equivalent filtering on the other collection tools. |
| What could I add to this day? | For [planning suggestions](../docs/queries.md#find-tasks-to-plan), use `list_tasks` with matching `due_from` and `due_to`. Today also includes `query_view` with `overdue` and `missed` layouts. Exclude tasks already placed or settled on that date. |
| Did I check off yesterday’s routine? | Read `get_day_list` with `{"date":"yesterday","recurring":true}`. Check [`schedule.finished`](../docs/queries.md#read-a-day-routine) on the row for the task. `list_completions` tracks repeating deadlines separately. |
| Did I already save this link? | `list_tasks` with `url` returns every open or completed task with that address. [Matching](../docs/queries.md#check-for-a-saved-link) follows the same rule as [Share to Planner](../DESIGN.md#item-links). |
| How does this task fit into my week? | `get_task` provides the home list, full [notes](../DESIGN.md#task-notes) as entered, every [checklist step](../DESIGN.md#task-checklists) in order, optional [URL](../DESIGN.md#item-links), tags, deadline, status, Day list entries, every work session, reminders and recurrence. Link each placement back to its source ID. Allow a single placement, event or reminder to be read directly. |

**Filter coverage.** Make each planning field and relationship available for its meaningful operations. Document supported filters and sorts in each tool’s schema. Include new fields such as priority if adopted.

- Combine view, project, list, entity kind, text and tag filters. Support any, all, excluded and untagged matches. Different filter categories combine with AND.
- The [saved view commands](../docs/commands.md#manage-lists-and-saved-views) choose fixed list IDs or all current and future lists with optional exclusions. Persist `tags_all`, `tags_any`, `tags_none`, `untagged`, `focus_on_open` and the date conditions `overdue`, `due_within_days`, `no_upcoming` and `recurring` in the definition. Only `focus_on_open: "on"` restricts query matches to starred items. Query filters further narrow the matches. Reading the label groups and filtering by them uses the same list and tag grants as direct queries.
- Support the same estimate conditions on reads, saved views and `show_on_device` filters. Use inclusive `min_estimate_minutes` and `max_estimate_minutes` for estimated tasks. Use `no_estimate: true` alone for a missing or cleared estimate. Match the task across all its placements. Exclude appointments. Reading matches requires `list_tasks`.
- Distinguish open, completed, starred, overdue and missed work. Query tasks with no placements, untimed entries, timed sessions or both. A deadline alone leaves a task unscheduled. Allow independent filters for a task’s completion and each session’s status.
- In the agenda, match each session's check to its own finished state or completion of the task or date. Keep sibling sessions independent of the routine check. To reproduce a Day session check, batch `finish_session` and `finish_day_entry` for the same date when a routine is still open. Address each repeated occurrence separately.
- Filter tasks by checklist progress with `none`, `any`, `incomplete` or `complete`, independently of the task’s own status. Search every step’s text and return its task.
- Distinguish due dates, placement dates, event or session intervals, and reminder times. Support missing due dates, upcoming occurrences and recurring items. Resolve relative dates in Planner’s calendar time zone and return the resolved range and zone. Use the same date boundaries as the UI.
- Return a task’s one-time schedules, repeat rules and exceptions without expanding an endless series. Calendar queries expand occurrences in the requested range with stable identifiers for the source task or event, series and occurrence as applicable.
- Support explicit sorting by manual order, title, deadline, star and creation date, stable tie-breaking and continuation cursors for large collections. Give the caller control over page size within documented transport limits. Make every matching result reachable, including linked records, without requiring one call per task.
- Follow the [full content requirement](../DESIGN.md#personal-use-and-full-access-to-content). A concise text explanation or search snippet must never replace the complete permitted value in a detail read. If a value requires multiple responses, identify the partial result and provide a continuation that lets the caller recover the exact original text.
- For every new planning feature, document how an agent discovers, queries and reads all of its user-facing data. Internal credentials, raw database access and administrative settings are outside this scope.

### Queries for the example week

The [sample plan](../web/test/readme.spec.ts) behind the [README screenshots](../README.md#one-task-two-work-sessions) has a **Work** view covering the **Trail guide** and **Studio** lists. Accept an exact, unique name or a stable ID. If names collide, return the permitted candidates and ask the caller to disambiguate.

| Request | Tool and arguments | Result |
| --- | --- | --- |
| Find unscheduled print tasks in Work | `list_tasks` · `{"view":"Work","tags_all":["print"],"status":"open","placement":"none"}` | **Export a print PDF**. **Edit captions** already has a session. |
| Show Monday’s Work agenda | `query_view` · `{"view":"Work","date":"2027-05-10","layout":"agenda"}` | Three Day entries, **Studio meeting**, **Draw trail map** and **Lay out pages**. **Lunch walk** belongs to Home. |
| Find the map and its bookings | `search` · `{"text":"Draw trail map","kinds":["task","session"]}` | One task and two sessions share the same task ID. Friday’s deadline is independent. |

## Show a view on connected devices

Use `show_on_device` only when the owner asks to see something on a screen. It has a separate **Show on my device** permission in **Custom**, excluded from both presets. `query_view`, ordinary navigation and sync leave other screens alone. See the [command examples](../docs/commands.md#show-on-my-device).

- Accept a built-in or saved `view`, or inline `filter` rules on Lists, Day and Calendar. Start from Everything if neither is supplied. A custom filter uses stable IDs and the same matching and task defaults as a saved view. Reject unknown, empty or contradictory rules. Require `list_views` for a view lookup, `list_lists` for list references and `list_tags` for tag references or `untagged: true`.
- On Lists, Day and Calendar, send an explicit Focus boolean. Use the requested top-level `focus` if present. Otherwise enable it only for a saved view with `focus_on_open: "on"`. Back restores the earlier setting.
- For `task` and `checklist`, accept only a task UUID in `task_id` as the destination and require `get_task`. Open task details for `task`. For `checklist`, open the check-off dialog or, if there are no steps, the editor at **Checklist**. Both count as `opened`. Displaying the checklist requires no step write grants.
- On Day, accept the same top-level `has_time_slot` filter as `query_view` with `layout` set to `agenda`. For each date, `true` keeps timed sessions and appointments, `false` keeps Day entries without a session on that date, and omission shows both groups. Respect skipped occurrences. Reading the untimed group requires `list_sessions` as well as `get_day_list`. A display request returns no rows. Keep this temporary choice local to Day and allow clearing it like other active filters.
- In saved views and custom display filters, `has_time_slot` checks unfinished slots on any date in Lists, including missed ones. Day and Calendar check each date. Keep Missed available and check the original booking, suppressing tasks already planned for today. Reject conflicting Day and view conditions.
- Only visible windows subscribed with `display=6` can receive requests. Earlier clients could ignore the Focus setting. Reload browser tabs and install the matching APK after updating the server.
- Resolve the requested pairing by name or UUID. Without a device, select the only connected pairing or return `choose_device` with the eligible names and IDs. Multiple visible windows of a pairing count once. Use its most recently connected visible window. Never broadcast or queue for reconnect.
- Resolve task, saved view, list and tag identities under the agent's current read grants. Compute dates in Planner's calendar zone. Send only a random request ID over the selected live stream. The paired client requests the selection over the authenticated device API. The agent gets a delivery status, never the screen contents or a device credential.
- An idle window can open the selection immediately. While the sidebar overlay is open or an action is in progress, show **Open** and **Dismiss**. **Open** may close the sidebar. Keep unfinished work intact, including dialogs, drafts, drags and task selections. Before opening, recheck both credentials, the relevant grants, the connection and the latest request. A newer request on the same device supersedes an earlier offer. Each offer expires after one minute.
- Use ordinary browser history for the visit. Back across the request restores the prior view or custom filter. Android Back closes a dialog or opens the sidebar. No shared navigation history is stored. A display request creates no planning edit, Undo or activity entry.

## Read selected rows on a device

- [`get_selection`](../docs/commands.md#read-selected-tasks) is an agent-only read. Require **Read selected tasks** in Custom plus `list_tasks`, and `get_day_list` for Day. Keep the permission independent of both presets, the Read group and display access. Recheck grants and device registration after waiting for replies.
- A foreground client subscribes with `display=6&selection=1`. A new source token supersedes earlier streams for that pairing. Use the selection event for capability changes and a separate `selection_read` request ID to ask the visible window for its rows. Only authenticated paired clients can answer through `POST /api/selection`. Responses, withdrawals and departure reports carry increasing sequence numbers within that source.
- Keep the effective selection locally, including a native copy on Android. Send no selection data on individual taps. Report a selection upon leaving and withdraw on return. Each pairing has its own in-memory report. Selection reports never enter the change feed, backups, Undo or the phone’s upload queue.
- Withhold the entire group on stale, missing or unsynced rows. Use the server cursor of the displayed snapshot to validate the tasks and resolve current server revisions. Day rows include the dated entry and its routine status. Ask which pairing if several have selections. Confirm ambiguous and repeated handoffs before writing.

## Published tool contracts

**Required for every tool.** Follow the [Planner operation registry](../src/registry.rs) and [MCP adapter](../src/mcp.rs). Generate discovery metadata, runtime validation and a versioned, machine-readable schema catalog from the same typed definitions. Publish the catalog with the operator and agent reference, with examples of inputs, results and errors. Per-agent discovery still reflects current permissions.

1. In `tools/list`, publish a stable name, plain-language purpose, when to use it, side effects, relevant annotations and both `inputSchema` and `outputSchema`. Planner requires output schemas even though the [MCP tools specification](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) makes them optional.
2. Keep common requests short. Provide sensible defaults, typed parameters, field descriptions, allowed values, units, limits and examples. Explain the difference between removing a placement and deleting a task. Avoid opaque query strings and generic payloads. Reject unsupported filters with actionable feedback.
3. Return schema-valid `structuredContent` and a concise text explanation. Describe concrete result fields, entity kinds, identifiers, revisions, nullability, dates, times and pagination. A client should never need to parse prose to find an ID, inspect a time range or get the next page.
4. Define a typed tool-error alternative with a stable code, message, relevant field or conflict details, and retry guidance. Set `isError` on tool failures. Keep protocol errors separate. A successful empty search returns an empty collection.
5. Validate inputs and structured outputs. Test and review changes to the published catalog with the same feature change. Keep field meanings, filters and error codes consistent across HTTP, CLI JSON and MCP.

## Shared write behavior

Follow [task scheduling](../DESIGN.md#scheduling-a-task). Scheduling a session requires a task ID. Creating an appointment acts directly on an event. Neither operation needs a pre-created block. For recurring schedules, identify the target occurrence or series and explicitly select the scope of a move or removal. Finishing an occurrence changes only that occurrence. A change to one series cannot move other sessions or the task deadline.

A [repeating Day entry](../docs/commands.md#repeat-an-untimed-day-entry) is an untimed routine. Creating one requires `add_to_day_list` and `set_recurrence`. Target a date in the series with the plan ID, revision and `occurrence`.

- `reorder_day_entry` changes only that date’s order. The entry keeps its series ID.
- `finish_day_entry` checks off that date. Use the detached entry ID from the receipt with `reopen_day_entry` to uncheck it. Each command has its own write grant. Both preserve the parent task’s status, deadline and completion history. Unchecked dates stay out of **Missed**.

A [repeating deadline](../docs/commands.md#repeating-deadlines) belongs to the task. `complete_task` records one completion and moves the deadline, leaving the same task open. An agent names the `occurrence` and the actual `completed_on` date. A retry repeats the identical arguments with the same `operation_id`, even on a later day. The occurrence alone isn't a deduplication key, because an early completion can leave a deadline that counts from completion on the same date. Undoing a completion removes history, so it needs `delete_completion` too. Never skip missed deadlines without being asked.

Follow the [same record identities, revisions and retry rules as the UI](../DESIGN.md#offline-planning-and-sync). Check current permissions on every retry. An authorized retry with the same operation ID and input must not duplicate a task, reminder or session. A new edit based on a stale revision must report a conflict so the agent can read the current record before deciding what to do. `append_note` replaces nothing, so it adds to the latest notes and checks a revision only when the caller supplies one. A caller that chose the item by its link can require that link with `expected_url`. Moving one session must leave other sessions and the task deadline untouched.

## Tool matrix

The read/write preset includes the read column. **Custom** can select tools from either column and grant `show_on_device` and `get_selection` independently.

| Area | Read-only tools | Additional read/write tools |
| --- | --- | --- |
| Discovery and planning suggestions | `search`, `list_tasks` with deadline filters, `query_view` using `agenda`, `overdue` or `missed` | Use the specific action for the result below. |
| Lists and backlog | `list_lists`, `get_list`, `list_tasks` with list, completion, tag or unscheduled filters | `create_list`, `rename_list`, `set_list_color`, `set_list_keep_on_list`, `set_list_exclude_from_search`, `reorder_list`, `move_task_to_list`, `reorder_task`, `set_keep_on_list` |
| Tasks and deadlines | `get_task` with its home list, optional estimate, due date and permitted placements, `list_completions` | `create_task`, `update_task`, `append_note`, `complete_task`, `reopen_task`, `set_due_date`, `clear_due_date`, `update_completion`, `duplicate_task`. Use `create_tasks` and `update_tasks` for a group. |
| Checklists | `get_task` and `list_tasks` with every step. `checklist_progress` on tasks and their placements | `create_step`, `rename_step`, `complete_step`, `reopen_step`, `reorder_step`. `create_task` with a nonempty `checklist` also needs `create_step`. |
| Untimed Day lists | `get_day_list` for a date or range, `get_day_entry` for a plan or occurrence | `add_to_day_list`, `move_day_entry`, `move_day_entries`, `reorder_day_entry`, `remove_from_day_list`, `finish_day_entry`, `reopen_day_entry`, `defer_plan` |
| Calendar and work sessions | `get_calendar` for a day, week or range, `find_free_time`, `list_sessions`, `get_session` | `schedule_session`, `reschedule_session`, `schedule_day_entry`, `move_session_to_day_list`, `finish_session`, `reopen_session`, `unschedule_session` |
| Appointments and meetings | `list_events`, `get_event` | `create_event`, `update_event`, `reschedule_event` |
| Reminders and repeat rules | `list_reminders`, `get_reminder`, schedules on source items | `set_reminder`, `snooze_reminder`, `dismiss_reminder`, `set_recurrence` |
| Tags and contexts | `list_tags`, `get_tag`, `list_views`, `get_view`, `query_view`, search within a view | `create_tag`, `rename_tag`, `attach_tag`, `detach_tag`, `create_view`, `rename_view`, `update_view`, `set_starred` |

**Explicit deletion only.** The nine deletion permissions are `delete_task`, `delete_step`, `delete_event`, `delete_list`, `delete_reminder`, `delete_recurrence`, `delete_completion`, `delete_tag` and `delete_view`. Removing a checklist step keeps its task. `delete_step` grants no permission to delete tasks. Deleting a tag or saved view must leave underlying tasks intact. Never infer permission to delete tasks from permission to delete a list. Grant creation, renaming and deletion of lists and saved views independently. Refuse deletion of the last list, a nonempty list or one still used by a saved view. Deleting a task removes its placements. There is no agent Undo. See [recovery policy](../DESIGN.md#implementation-decisions).

Use `at_top: true` with `create_task` or `add_to_day_list` to insert a new record first in that list or date. The default is to append. Adding an existing Day entry leaves its order unchanged. Moving existing records still requires the corresponding reorder grant.

**Groups and copies.** `create_tasks` and `update_tasks` save every task or none, in the order given, under one operation ID. `duplicate_task` starts a new open task from an existing one. A grant for one of these tools is never enough by itself. Each effect also needs the grant of its single-task tool, checked on every call and again when a receipt is replayed.

- `create_tasks` needs `create_task`, plus `attach_tag`, `set_starred`, `set_due_date` or `add_to_day_list` for the effects used. It accepts no checklist, so its tasks start without steps.
- [`move_day_entries`](../docs/commands.md#move-selected-day-entries) also needs `move_day_entry`. Check the task and plan revisions, move just the specified occurrences and return each new entry in input order. Save all or none.
- `update_tasks` needs `move_task_to_list`, `attach_tag`, `detach_tag`, `set_starred`, `add_to_day_list`, `complete_task` or `reopen_task` for the effects used. It cannot change text or deadlines, move existing plans or delete.
- `duplicate_task` needs `get_task` and `create_task`. It needs `list_tags` unless `include_tags` is false. With `include_schedule` it needs `list_sessions`, `get_day_list`, `list_reminders` and `list_completions`. These reads depend only on the request, so a refusal never reveals what the source contains. It then needs the write grant of each tag, star, deadline, repeat, plan and reminder it copies, `create_step` if the source has checklist steps, and `set_keep_on_list` if the source has that setting. Copying a routine, including a detached routine date, needs `add_to_day_list` and `set_recurrence`.

A stale group returns one `conflict` that names every changed and unavailable task. Several plans past their deadlines return one `deadline_warning` with a separate decision for each, even when two proposals are identical. Neither saves anything. A copied session overlaps its source, so the receipt includes the usual overlap advisory for callers with both calendar reads. A copy never includes finished work, earlier plans or snoozed and dismissed alerts.

### Permission checks

**Example.** A planning assistant can use `list_lists`, `list_tasks`, `get_task`, `get_calendar`, `find_free_time`, `create_task`, `add_to_day_list` and `schedule_session`. It can add **Export a print PDF** to Today and book time. It cannot change a deadline, mark the task complete, cancel a meeting or remove a session. A separate agenda reader can remain read-only.

The following rules apply to the client and server.

1. Use stable task, event and placement identifiers. Resolve Today using the owner’s calendar date. Distinguish task search matches from timed and untimed references. Return the affected identifier and resulting date or time after each change.
2. Scheduling from a list adds a session. Converting a Day list entry targets that exact entry. A generic task update cannot overwrite plans, move lists, set deadlines or mark completion. Check each distinct effect when a single call combines operations.
3. Apply the same rules as the UI. **Due** and **Overdue** add an untimed entry with `add_to_day_list`. **Missed** moves the selected occurrence or the latest missed placement with `move_session_to_day_list` or `move_day_entry`. Older missed dates and future sessions stay in place. Skip a date already covered by another plan. Keep the Day reminder and disclose the removal of session alerts. Later today and Next week can use the relevant move operation. Next week keeps the weekday and time, counting from the later of the current week and the selected occurrence’s week. Allow overlapping schedules without extra approval. Return permitted overlap information as an advisory. Warn before planning past a deadline and require an explicit decision before committing the change. Never advance the deadline to resolve that warning.
4. Apply current grants to every view, search, filter, linked detail and subsequent page. Custom agents must never learn excluded data through counts, snippets, candidate names, free-time calculations or stale cursors. If a restricted agent cannot obtain a complete answer, make the limitation clear without revealing private details. List names are unique among lists and saved view names are unique among saved views. The same name may appear in both collections. A caller with create or rename permission can learn if a name it supplies is unavailable. The same generic refusal applies to reserved and occupied names. It returns no existing spelling, type, ID or alternative names. Independent write grants are useful even without discovery.
5. Timed blocks follow the owner’s [notification defaults](../DESIGN.md#notifications-for-scheduled-time). Untimed Day entries use an optional local reminder clock. Adding, changing or muting an explicit reminder requires the appropriate reminder grant. Authorized reads show configured timings and whether they are inherited even when [delivery is paused](../DESIGN.md#pause-all-notifications). Scheduling or editing a reminder cannot turn notifications back on.

6. Treat an alert and its work separately. `snooze_reminder` accepts an instant, or a local day and clock in the owner’s calendar zone. `dismiss_reminder` ends one alert. Both leave the plan, repeats and deadline alone. To act on the work, use the returned item, plan and occurrence day with the completion or scheduling tools. See [reminder actions](../docs/commands.md#scheduling-decisions-and-alerts).

## Credential rotation and write conflicts

Read and write presets include new tools in their category automatically. A custom grant stores individual names. Agent credentials remain valid until revoked. To rotate a credential create and test a replacement, then revoke the old one. Grants apply per tool across lists. [Display requests](#show-a-view-on-connected-devices) always require a separate custom grant.

For a deadline conflict the server returns `deadline_warning`. A caller choosing to proceed supplies the returned `confirm_past_due` with the same task revision and proposed schedule. Changed proposals need a new acknowledgement. A stale write returns a conflict. Read current details before trying again. Removing a repeat rule while keeping a placement requires `delete_recurrence`. Removing a Day entry or series uses `remove_from_day_list`.

## Contract checks

- Save long multiline text with a unique phrase at the end. Find it by that phrase. Recover the exact text through the UI, CLI, HTTP and MCP. Edit an unrelated field and verify the full text survives. Follow a multi-page search to the last match.
- Use a real MCP client to enumerate each preset. Compare the discovered schemas with the published catalog, validate sample successes and tool errors, and pass returned identifiers into subsequent calls without parsing text.
- Complete a repeating task, retry the identical request with the same `operation_id` and confirm one history entry. For early work that leaves the deadline in place, confirm that the same `completed_on` adds nothing and a later date adds a second entry. Read it back through `list_completions`, correct its date, then undo it with and without the `delete_completion` grant.
- Run the sample queries above through MCP, HTTP and CLI JSON. Compare record IDs, groups and order with the UI for the same view and date. Exercise combined filters, empty results, ambiguous names and multiple pages. Check that adding a filter leaves the saved view unchanged.
- Restrict a credential after its first page of results. Verify that the next page, search and view queries honor the new grant immediately, including nested data.
- A new credential can read the agenda. It cannot create, edit or delete. A read/write agent still cannot delete without a separate grant.
- Add **Replace cat water** as a daily Day entry. Finish one date and retry with the same operation ID. Verify the checked date, tomorrow’s open date, the open task and its unchanged deadline. Reopen the checked date using its new plan ID. Verify that yesterday’s unchecked date stays out of the missed layout.
- An agent can add and remove just today’s entry, or book and cancel one of several work sessions. Re-read the task and verify its identity, list, deadline, other placements and unrelated reminders are unchanged.
- Create a task with a checklist, then add, rename, check, reorder and remove steps by ID. Read the task again and verify the order, exact text and `checklist_progress`. Verify the task’s completion, deadline and placements are unchanged. An agent without `delete_step` can do everything except the removal.
- Remove a tool while the agent is connected. Its next discovery omits the tool and a direct call fails without mutation. Grant it again and verify it works using the same credential. Revoke the credential and verify all further calls fail while another agent and the owner’s phone remain connected.
