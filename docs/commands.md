# Editing a plan from an agent

The CLI, MCP tools and HTTP operations share one set of arguments and results. Run `planner tools` with the agent's `PLANNER_TOKEN` to discover its current grants. Run `planner schema` to inspect all input and output schemas. Use `planner call <tool> '<JSON>'` for one command, or pass `-` in place of JSON to read from stdin. HTTP clients send the same arguments to `POST /api/ops/{tool}` with the agent bearer credential.

Every write and display request takes an `operation_id` UUID. The CLI supplies and prints one when omitted. HTTP and MCP clients supply it themselves. If a response was lost, retry with **the same operation ID and exact same arguments**. Use a new operation ID for a different request. On `conflict`, read the target again before deciding whether to apply your edit.

## Show on my device

Use `show_on_device` when the owner asks to see something on a screen. Enable **Devices and agents → Custom → Show on my device** for that agent. Neither preset includes it. To answer a question without moving a screen, use [a read operation](queries.md).

```sh
planner call show_on_device '{"device":"Pixel","screen":"day","filter":{"exclude_lists":["Work","Daily"]}}'
planner call show_on_device '{"screen":"day","date":"today","filter":{"lists":["Daily","Holiday Travel"],"tags_none":["errands"]}}'
planner call show_on_device '{"device":"Desktop","screen":"calendar","date":"tomorrow","mode":"week","list":"Daily"}'
planner call show_on_device '{"screen":"day","section":"overdue"}'
planner call show_on_device '{"screen":"day","has_time_slot":true}'
planner call show_on_device '{"screen":"day","date":"tomorrow","has_time_slot":false,"filter":{"max_estimate_minutes":10}}'
planner call show_on_device '{"screen":"day","filter":{"max_estimate_minutes":10}}'
planner call show_on_device '{"screen":"lists","filter":{"no_estimate":true}}'
planner call show_on_device '{"screen":"lists","view":"Work","tag":"Ops","status":"all"}'
planner call show_on_device '{"screen":"task","task_id":"956418f5-bd1d-4ca2-b262-bbe539e87dbb"}'
planner call show_on_device '{"device":"Pixel","screen":"checklist","task_id":"956418f5-bd1d-4ca2-b262-bbe539e87dbb"}'
```

Use a pairing name or UUID. Omit `device` if only one paired device has Planner visible. If the result is `choose_device`, ask the owner to choose from `choices` and use the chosen ID in a new request. An unavailable device receives nothing later. With multiple visible windows on one pairing, only the most recently connected window receives the request.

| Screen | Selection |
| --- | --- |
| `lists` | Optionally narrow by `tag`. Set `query` for text or `status` to `open` (default), `completed` or `all`. |
| `day` | Accepts the same text and status filters. Expand `section` with `due`, or with `overdue` or `missed` today. |
| `calendar` | Keep the device's layout or set `mode` to `day` or `week`. |
| `task` | Open task details. Supply only `task_id` for the destination. Requires `get_task`. |
| `checklist` | Open the steps inside one task. Supply only `task_id` for the destination. Requires `get_task`. |

Use `get_task` with a unique exact title or search with `list_tasks` to find the task UUID. If the task has no steps, `checklist` opens the editor at **Checklist**. Either destination counts as `opened`. To show a list named “Packing”, use `"screen":"lists","list":"Packing"`.

On Day, set the top-level `has_time_slot` field to `true` for timed sessions and appointments or `false` for Day list tasks without a session on the selected date. Omit it to show both. It works with `list` and either `view` or `filter`. Omit `section` with this top-level option. To open Missed with a time-slot condition, use the custom filter below. Clear the **Scheduled** or **No time** badge to restore both sections. This choice belongs to the current Day visit. It creates no saved view. To read those rows, use [the agenda query](queries.md#filter-day-by-time-slot).

For Day and Calendar, `date` accepts YYYY-MM-DD, `yesterday`, `today` (default) or `tomorrow` in Planner’s zone.

**On Lists, Day and Calendar, omitting both `view` and `filter` starts from Everything.** Repeat any filter you want to keep in a follow-up. Use `list` for one home list. Set either `view` for a built-in or saved view, or `filter` for [custom rules](time.md#custom-filters) in that window. The owner can edit, clear or save the rules. The request itself creates no saved view.

- Use exact names or UUIDs. Only `view` needs `list_views`. List references need `list_lists`. Tag references and `untagged: true` need `list_tags`. A top-level `list` or `tag` may narrow the results if the rules allow it. Use `Unscheduled` on Lists without a source list.
- Supply at least one active rule in `filter`. Use a nonempty `lists` array for fixed sources. Omit it for all current and future lists, optionally hiding some with `exclude_lists`. Leave at least one list available. Omit `all_lists`, which belongs to [saved view commands](#manage-lists-and-saved-views).
- Set `filter.has_time_slot` to `true` for timed work or `false` for untimed work on Lists, Day or Calendar. This custom filter can be saved as a view. On Lists, unfinished past bookings still count. Day and Calendar check each date, and Missed checks the original booking. For example, use `{"screen":"day","section":"missed","filter":{"has_time_slot":true}}` to show missed sessions.
- Filter by [estimated effort](queries.md#find-tasks-by-estimated-effort) with `min_estimate_minutes`, `max_estimate_minutes` or both. Equal bounds give an exact match. Use `no_estimate: true` without bounds to find tasks that need estimates.
- Use `tags_all`, `tags_any` and `tags_none` for required, alternative and excluded tags. Use each tag once. `untagged: true` rules out `tags_all` and `tags_any`. The other [conditions](queries.md#conditions-in-saved-views) are `overdue`, `due_within_days` (0–366), `no_upcoming` and `recurring`.

Use top-level `focus: true` for starred items on Lists, Day or Calendar. For example, `{"screen":"day","view":"Work","focus":false}` shows Work with Focus off. Omitting `focus` turns it on only for a saved view with `focus_on_open: "on"`. Back restores the earlier setting.

Only `opened` confirms a visit. `sent` means a reply hasn't arrived yet. `offered` lets the owner finish an edit and choose **Open** or **Dismiss**. A request can also be `dismissed` or `unavailable`. Offers expire in one minute. Retrying the identical call returns its latest status while the server remembers the operation. This temporary cache covers up to 512 requests for ten minutes and clears on server restart. Do not retry old navigation requests automatically.

## Read selected tasks

Select tasks in **Lists** or the untimed **Day list**, then ask an agent to act on them. For example, select two Day entries on your phone, switch to chat and say “Move these to tomorrow.” Enable **Devices and agents → Custom → Read selected tasks** for that agent, plus `list_tasks` and, for Day, `get_day_list`. Grant each write separately. Both presets leave selection access off. [Show on my device](#show-on-my-device) is independent.

```sh
planner call get_selection
planner call get_selection '{"device":"Pixel"}'
```

Use `get_selection` only when the owner refers to a Planner selection. It reads the visible selected rows in display order, including rows scrolled out of sight. A filter can hide other selected tasks. Only their count appears in `hidden_count`. An open task, a saved view, a highlighted list or a calendar block alone selects no tasks.

| Status | How to respond |
| --- | --- |
| `live` | The foreground app just replied. Use the returned IDs and revisions for the requested action. |
| `departed` | The owner left Planner with this selection. Check `captured_at`, the device and the intended date. |
| `choose_device` | Ask which pairing in `choices` the owner means. Repeat the read with its UUID as `device`. |
| `empty` | No selected rows are visible. Leave the plan alone. |
| `unavailable` | No reliable report. Ask the owner to open Planner briefly and check the connection. |
| `sync_required` or `stale` | Sync or refresh the device and select again. The entire group is withheld. |

Name the device and affected tasks. Ask before acting when `confirm` is true, the request is ambiguous or the action would delete something. A previously read departure, an earlier calendar day or possible activity on another device may require confirmation. If Planner had no connection, a later selection or clear may never have reached the server. The task revisions protect against intervening edits to the records themselves.

Each device reports its own selection. The most recently active browser tab takes over that pairing. An authorized request can ask the foreground window directly. When leaving Planner with selected rows, the device sends the selection once and withdraws it on return. There is no timer. The server holds the report in memory until it is replaced, withdrawn or cleared by a restart, device revocation or removal of the last eligible grant. Only returning to the app can refresh a missed handoff.

On Lists, each row has `task_id`, `revision`, `title` and `done`. The `done` flag records completion of the whole task. On Day, the result also gives the displayed `day` and each row’s `plan_id`, `plan_revision`, `occurrence_id`, `routine` and `finished`. For a routine, use `finish_day_entry` or `reopen_day_entry` to check or uncheck that date. A series needs `occurrence` set to the returned `day`. An already detached date has its own plan ID and a null `occurrence_id`. Completing the underlying task is a different action.

## Move selected Day entries

Use `move_day_entries` to change the date of existing untimed entries. It also requires `move_day_entry`. Supply the destination in Planner’s calendar zone. Each row uses `plan_id` as `id`, `plan_revision` as `expected_revision`, and the task’s `revision` as `expected_task_revision`. For a repeating series include the original `day` as `occurrence`. For example, this moves one date of a series and one ordinary entry together.

```json
{
  "operation_id": "70eae86e-dafb-4aee-aa47-d42723fd4abb",
  "day": "2027-01-14",
  "entries": [
    {
      "id": "07971f16-2130-47ad-b8a0-e7c11f2e1921",
      "expected_revision": 8,
      "expected_task_revision": 12,
      "occurrence": "2027-01-13"
    },
    {
      "id": "ea87e200-e45c-4919-8b88-10e52723eaf2",
      "expected_revision": 10,
      "expected_task_revision": 10
    }
  ]
}
```

The move appends in request order and keeps the clock reminders, deadlines, timed sessions and other occurrences. Read the new IDs and revisions from `entries` in the response. Submit one open entry per task. Leave out completed tasks (`done`) and checked routine entries (`finished`). A stale revision, an existing Day entry or work already completed on the destination date stops the entire group. If a deadline warning occurs, get the owner’s decision and supply the returned `confirm_past_due` array with a new operation ID. If you confirm in stages, include earlier decisions for the same moves along with the latest ones. If delivery is uncertain, repeat the original request unchanged.

From Lists, `update_tasks` with `day` adds a Day entry and keeps existing dates. Ask which entry to move if the intended source date is unclear.

## Estimate task effort

Set `estimate_minutes` on `create_task`, a row in `create_tasks` or `update_task`. Use 1 to 1,440 whole minutes. Omission preserves an existing estimate. Send `null` to clear it in `update_task`. `duplicate_task` carries the estimate over even without a schedule. Appointments have their own duration.

For a first session, `schedule_session` or `schedule_day_entry`, explicit `minutes` wins. When omitted, Planner uses the task's estimate if the caller has `get_task` or `list_tasks`. Otherwise the default is 60 minutes. Choose a start and duration that fit by midnight. Later estimate edits leave booked sessions alone.

## Add an Atlas task to Today and also book time

1. Call `list_lists` to find the Atlas list UUID, or create it with `create_list`.
2. Call `create_task` with its `list_id` and a `title`, such as **Draft FAQ**. The receipt's `id` identifies the task.
3. Call `add_to_day_list` with that `task_id`. Omitting `day` means Today in the owner's time zone. The resulting ID and revision belong to the untimed entry.
4. Call `schedule_session` with the same `task_id`, a date, local start time and optional duration. Keep this second placement's ID and revision separately.
5. Call `remove_from_day_list` with the untimed entry's `id` and its `expected_revision`. The timed session remains.
6. Call `unschedule_session` with the session's `id` and `expected_revision`. `get_task` still finds Draft FAQ in Atlas.

For example, a scheduled session takes these arguments.

```json
{
  "operation_id": "d6b24d2b-45bb-433b-b5d5-b13916a68836",
  "task_id": "367665a9-b611-4ab0-8bfd-372401f9d036",
  "day": "2027-01-13",
  "start": "14:00",
  "minutes": 45
}
```

Use real IDs from your plan. A new task can also include a `session` object with the date, start and minutes for its first block. The task and block commit together. Additional actions need their own permissions, including `schedule_session`, `attach_tag`, `set_due_date` and `set_recurrence` when used.

## Repeat an untimed Day entry

For **Replace cat water** every morning, create one task and call `add_to_day_list` with its ID. A repeating Day entry is a **routine**. Each date has its own check mark. It leaves the calendar free and needs no deadline. An unchecked date stays on its original day and never joins **Missed**. For a bill that should stay overdue until paid, use a [repeating deadline](#repeating-deadlines).

```json
{
  "operation_id": "9b55459d-0862-4413-84ea-b140bd740de6",
  "task_id": "367665a9-b611-4ab0-8bfd-372401f9d036",
  "day": "2027-01-11",
  "repeat": "daily"
}
```

Creating the series requires both `add_to_day_list` and `set_recurrence`. Choose `daily`, `weekly` or `monthly`, with an optional inclusive `until`. A monthly series starting January 31 uses February’s last day and returns to March 31. For a morning reminder, call `set_reminder` on the returned plan with `source: "plan"`, `clock: "08:00"`, `occurrence: "2027-01-11"` and `scope: "all"`. Use the new revision for the next edit.

To check off January 12, read [that day's row](queries.md#read-a-day-routine) with `get_day_list`. Call `finish_day_entry` using `schedule.plan_id`, `schedule.plan_revision` and `schedule.day` from the row.

```json
{
  "operation_id": "806450cb-3dd4-4eab-a025-ee1fb968422b",
  "id": "7d1f1579-a52a-4ac3-bd79-27a9ee940f55",
  "expected_revision": 12,
  "occurrence": "2027-01-12"
}
```

The receipt’s `id` and `revision` identify the checked date, now a separate entry. Pass them as `id` and `expected_revision` to `reopen_day_entry` to uncheck it. Omit `occurrence` when checking that detached entry again. Each tool has its own write grant. The task revision advances, while its status, deadline, completion history and other dates stay the same. Use `complete_task` for a regular one-time Day entry or to complete the parent task.

| Change | How to target it |
| --- | --- |
| Move, remove or change the reminder | On the series, give `move_day_entry`, `remove_from_day_list`, `set_reminder` or `delete_reminder` the original `occurrence` and a `scope` of `once`, `future` or `all`. Detached dates keep their own IDs. Reopen a checked entry before moving it. |
| Convert to a time block | Pass `schedule_day_entry` the original `occurrence` and a `scope` of `once` or `future`. Only the original start date also accepts `all`. Earlier dates stay untimed. Reopen a checked entry before converting it. |
| Reorder on one date | Give `reorder_day_entry` the series `id`, `expected_revision` and `occurrence`. For `before` or `after`, use the neighbor’s `schedule.plan_id` on that date. Omit `scope` and `exception_id`. The receipt keeps the series ID. To check off that date next, use the returned `id` and `revision` with the same `occurrence`. |
| Defer | `defer_plan` takes `occurrence` on a series and affects that date only. Omit `scope`. |
| Change or end a series | `set_recurrence` can start a series on an existing Day entry. For an existing series, pass an original `occurrence` and `scope` of `future` or `all`. To preserve earlier dates and stop after a given day, set `until`. `delete_recurrence` on the plan keeps just the first remaining date as an ordinary Day entry. |

## Add to an existing note

Use `append_note` to add text to a task or appointment without resending its notes. Planner puts the text after the current notes, separated by a blank line. The title, link, list, dates and completion stay the same.

```json
{
  "operation_id": "5f0e4f6c-52a1-4d3b-9d7c-0b0b5d3a7e11",
  "id": "367665a9-b611-4ab0-8bfd-372401f9d036",
  "text": "Also covers the pricing change."
}
```

This works even if someone edited the item after you read it. Both the edit and your text are kept. To add only if nothing changed, supply `expected_revision`. A retry with the same operation ID adds the text once.

If you chose the item by its link, also send that link as `expected_url`. Planner refuses with `conflict` if the item no longer has the address, so the note cannot land on a different page. Edits to the notes are still kept. The comparison follows the [`url` filter](queries.md#check-for-a-saved-link). An empty `expected_url` requires an item without a link.

`append_note` has its own permission. An agent with that grant alone cannot rewrite notes or read them. `expected_url` also needs `list_tasks` for a task or `list_events` for an appointment. To check for an existing task by its link first, see [Check for a saved link](queries.md#check-for-a-saved-link).

## Change several tasks at once

`create_tasks` adds a group to one list. `update_tasks` changes a group of existing tasks. Both save everything or nothing, and one retry with the same operation ID covers the whole group. New positions follow the order of `tasks`, including with `at_top` or `day_at_top`.

```json
{
  "operation_id": "f2a7c4f1-5a0e-4c0e-9a51-0d6f0a5a7a11",
  "tasks": [
    { "id": "367665a9-b611-4ab0-8bfd-372401f9d036", "expected_revision": 21 },
    { "id": "8a1df1c2-5f0e-4f5c-8b8e-6f3d3b0c5a77", "expected_revision": 19 }
  ],
  "list_id": "30c56cde-f29d-4486-a03e-947304d7e5a2",
  "add_tags": ["d73be23a-ad98-4527-a71f-f6b30e8d6dce"],
  "day": "2027-01-14"
}
```

- `update_tasks` accepts `list_id`, `add_tags`, `remove_tags`, `starred`, `day` and `done`. Supply at least one. `day` adds an untimed entry and keeps every other plan. `done: true` completes each task exactly like `complete_task`, so a repeating task records one completion and moves to its next deadline. `done: false` reopens each task exactly like `reopen_task`. For a repeating task that removes the latest completion and also needs `delete_completion`.
- `create_tasks` accepts a shared `list_id`, `tags`, `starred` and `day`. Each task has a `title` and optional `id`, `notes`, `url`, `tags` and `due`.
- The group tool and the single-task tool of each effect must both be granted. The example needs `update_tasks`, `move_task_to_list`, `attach_tag` and `add_to_day_list`.
- The result lists each task's `id`, next `revision`, whether it `changed`, and its Day entry when `day` was used. A repeating task also returns its `due` date and the `completion_id` that `done` added or removed.
- On `conflict`, `error.details` lists the IDs in `changed` and `missing`. Read those tasks again, then send the reviewed group with a new operation ID.

## Duplicate a task

Call `duplicate_task` with the source's `id` and `expected_revision`. The copy is a new open task in the same list with the same title, notes, URL, star, **Keep on list** choice and tags. Its checklist has the same steps, all unchecked. Set `title`, `list_id` or `at_top` to change it, or `include_tags: false` to leave tags out. The source stays as it is.

For a reviewed schedule, send `expected_day` as the calendar date when you checked the plans, in Planner’s zone. If today changes before the copy is made, Planner returns `conflict`. Review the new dates before sending a fresh request.

Set `include_schedule: true` to also copy the deadline with its repeat and reminders, and unfinished plans from today on. A routine or repeating session continues from its next open occurrence and skips later dates already completed. The copy starts with its own Day list positions. Completion history, checked dates, finished sessions and snoozed or dismissed alerts are never copied. Copying a schedule needs `list_sessions`, `get_day_list`, `list_reminders` and `list_completions`. The last grant lets Planner skip dates already settled. Copying also needs permission to create each kind of data, including `set_recurrence` for a routine or a detached routine entry. See the [permission rules](../design/mcp.md#tool-matrix).

## Manage lists and saved views

A list owns tasks and events. A saved view selects items from one or more lists. Both have durable IDs. Use these tools with an explicit grant for each deletion.

| Object | Create | Change | Delete |
| --- | --- | --- | --- |
| List | `create_list` with `name` | `rename_list` with `name`, `set_list_color` with `color`, `set_list_keep_on_list` with `keep_on_list`, `set_list_exclude_from_search` with `exclude_from_search`, or `reorder_list` with `before` or `after` | `delete_list` requires an empty list with no saved view references. Keep at least one list. |
| Saved view | `create_view` with `name`, a list selection and optional tag groups, Focus setting and conditions | `rename_view` changes the name alone. `update_view` replaces the entire filter. Omitted optional filters clear. | `delete_view` removes the saved filter. Its lists and tasks remain. |
| Tag | `create_tag` with `name`, without the leading # | `rename_tag` with `name`. Use `attach_tag` or `detach_tag` on the task or event ID with `tag_id`. | `delete_tag` detaches the label everywhere. Update any saved views using this tag first. |

Supply `id` and `expected_revision` for edits and deletes. Use the record's current revision, including after a rename. A create can supply a new UUID as `id`. A list and a saved view can share a name. Two lists or two saved views must have different names after Unicode case folding and normalization. Everything, Focus, All tasks, Unscheduled and Starred are reserved for both types. Built-in views cannot be renamed or deleted.

Catalog version 4 adds `set_list_color` as a separate write permission. Use `"color": "#267b92"` to set the list dot across devices or `"color": ""` for automatic theme colors. List rows in `get_list`, `list_lists` and search report the saved `color` in lowercase hex or the empty string. A rename preserves a custom color.

`create_view` and `update_view` accept two ways to choose lists. Supply a nonempty `lists` array for fixed sources, or set `all_lists: true` for all current and future lists and optionally supply `exclude_lists`. Excluding every current list gives an empty view until an eligible list exists. Remove references from both fixed selections and exclusions before deleting a list.

Use UUID arrays for `tags_all` (every tag required), `tags_any` (one or more required) and `tags_none` (any match disqualifies). Each tag may appear once across the groups. Empty groups impose no condition. All three groups and the list selection must pass. For a single required tag use `tags_all` with one ID.

Set `focus_on_open` to `"on"`, `"off"` or `"keep"`. This controls the Focus switch when someone selects the view. `create_view` defaults to `"keep"`. `update_view` requires an explicit value, so copy it from the current definition to preserve it. Existing starred-only views become `"on"` and other views become `"keep"`.

To save **Quick wins**, call `planner call create_view '{"name":"Quick wins","all_lists":true,"max_estimate_minutes":10}'`. Saved views accept the same [estimate conditions](queries.md#find-tasks-by-estimated-effort) as custom filters.

Save **Booked** with `planner call create_view '{"name":"Booked","all_lists":true,"has_time_slot":true}'`. Use `false` for **No time slot**. Omit the condition for **Any**.

Add conditions with `"untagged": true`, `"overdue": true`, `"due_within_days": 7`, `"no_upcoming": true` or `"recurring": true`. Planner evaluates them on every read in its own time zone. `overdue` and `due_within_days` together match either kind of deadline. Everything else narrows the view. `due_within_days` accepts 0 through 366. `untagged` cannot be combined with `tags_all` or `tags_any`. See [what each condition matches](queries.md#conditions-in-saved-views).

For example, to create **Client work** from two lists, call `create_view` with arguments like these.

```json
{
  "operation_id": "696172f6-1e12-4901-8686-5f32d441f4b9",
  "name": "Client work",
  "lists": [
    "30c56cde-f29d-4486-a03e-947304d7e5a2",
    "d73be23a-ad98-4527-a71f-f6b30e8d6dce"
  ]
}
```

Rename that view with `rename_view`. Take the ID and revision from the create result.

```json
{
  "operation_id": "a1e89fdc-ec34-4b00-9540-3017c41bd22a",
  "id": "10c3407c-25ef-408c-8bee-1ec49505124f",
  "expected_revision": 17,
  "name": "Studio"
}
```

## Work through a checklist

A [checklist](../DESIGN.md#task-checklists) holds ordered steps inside one task. `get_task` and `list_tasks` return each step’s `id`, `revision`, `title` and `done` in order. Each command changes one step and needs its own grant.

| Action | Tool | Arguments besides `operation_id` |
| --- | --- | --- |
| Add | `create_step` | `task_id` and `title`. Optionally a new `id`, and `before` or `after` with a step ID. Goes last by default. |
| Edit text | `rename_step` | `id`, `expected_revision` and the full `title` |
| Check | `complete_step` | `id` and `expected_revision` |
| Uncheck | `reopen_step` | `id` and `expected_revision` |
| Move | `reorder_step` | `id`, `expected_revision`, and `before` or `after` with another step in the same task. Omit both to move it last. |
| Remove | `delete_step` | `id` and `expected_revision`. This is a separate deletion permission. |

To add steps with a new task, pass `checklist` to `create_task`. This needs `create_step` too. New steps start unchecked.

```json
{
  "operation_id": "5b0f6a53-0f0e-4d0c-8a55-0f6c2c1c5d11",
  "list_id": "fcacec01-449e-4dd1-b25a-48bb03764100",
  "title": "Plan the trip",
  "checklist": [{ "title": "Renew the passport" }, { "title": "Book the train" }]
}
```

- Use the **step’s** ID and revision, not the task’s. Editing one step leaves the other steps’ revisions alone. Moving a step can change the revisions of its neighbors.
- A receipt has `kind` of `step`. Its `id` and `revision` belong to the step. `item_id` and `item_revision` belong to the task, whose revision also advances. Use `item_revision` for a following `update_task` or `complete_task`.
- Checking every step leaves the task open. Call `complete_task` to finish it. Completing, reopening or advancing a repeating task leaves its steps as they are.
- A removed step’s ID cannot be used again. Create a new step to bring it back.

## Choose the target carefully

- Catalog version 19 adds `set_list_exclude_from_search` as a separate write permission. Set `"exclude_from_search": true` to omit the list’s items by default in **Search everywhere**. Set it to `false` to restore them. Agent queries are unchanged.
- Catalog version 18 replaces `view: "Focus"` with `starred: true` in queries and top-level `focus: true` in display requests. Saved views use `focus_on_open`. Custom display filters no longer accept `focus`.
- Catalog version 17 aligns agenda completion with the Day checkboxes. A finished session counts as done independently of sibling sessions and the untimed routine. Session and Day entry commands remain separate.
- Catalog version 16 adds `has_time_slot` to saved views and custom display filters. Update the server, reload browser tabs and install the matching APK for sync protocol 8 and display version 5.
- Catalog version 15 adds `has_time_slot` to `query_view` and `show_on_device`. Reload browser tabs and update the APK after the server upgrade to use display requests and selection sharing.
- Catalog version 14 adds estimate conditions to `show_on_device` and saved views. Reads also accept `no_estimate`. Update the server first, reload browser tabs and install the matching APK.
- Catalog version 13 adds `checklist` to [`show_on_device`](#show-on-my-device). If only this screen is `unavailable`, reload the browser tab or install the matching APK.
- Catalog version 12 adds [`get_selection`](#read-selected-tasks) and [`move_day_entries`](#move-selected-day-entries). Reload older browser tabs and install the matching APK to share selections and manage the new Custom permission.
- Catalog version 11 removes `exception_id` from `reorder_day_entry`. [Reordering a routine](#repeat-an-untimed-day-entry) now keeps the date in its series.
- Catalog version 10 replaces `show_view` with [`show_on_device`](#show-on-my-device) and adds `filter`. Existing Custom grants migrate automatically. Update scripts and allowlists to the new name. Reload open browser tabs and update the Android app to receive requests.
- Catalog version 9 adds [task estimates](#estimate-task-effort) and [`show_view`](#show-on-my-device).
- Catalog version 8 adds [repeating Day entries](#repeat-an-untimed-day-entry) and the separate `finish_day_entry` and `reopen_day_entry` permissions. Custom agents need each tool granted explicitly.
- Catalog version 7 adds [checklists](#work-through-a-checklist): six step tools, `checklist` on `create_task`, a `checklist` filter, and `checklist` and `checklist_progress` in results. `delete_step` needs an explicit grant.
- Catalog version 7 adds `set_keep_on_list` and `set_list_keep_on_list` as separate write permissions. Use `"keep_on_list": true` on a task, or on a list for all of its current and future tasks, to leave them out of Calendar's **Unscheduled** sidebar and its count. They remain in their lists, search and saved views, and scheduling works as usual. The task setting survives a change to the list. Appointments have no such setting.
- Catalog version 7 also adds conditions to saved views, the `starred` and `created` sorts, the `keep_on_list` filter and `created_at` on tasks and appointments. `create_task` and `create_event` accept an optional `created_at` for work captured earlier. Omit it to use the current time, or send `null` when nobody knows when the work was captured. A later time becomes the current time. No command changes it afterwards.
- Catalog version 7 adds `append_note` and the `url` filter. Restart pagination with the new catalog.
- Catalog version 7 adds `create_tasks`, `update_tasks` and `duplicate_task`. An agent with the read/write preset receives them automatically. For a Custom agent, grant them along with the permission for each effect.
- Catalog version 7 lets `snooze_reminder` take a local `day` and `clock` in place of `until`.
- Catalog version 6 separates lists from views. Discover home lists with `list_lists` and use the `list` filter for them. Use `list_views` and the `view` filter for built-in and saved views. Restart pagination with the new catalog.
- Catalog version 5 adds the optional boolean `at_top` to `create_task` and `add_to_day_list`. Set it to `true` to insert first in the home list or first on the requested date, respectively. Omit it to append. Adding an existing Day entry again keeps its position. The editor preference applies only to its paired device.
- Catalog version 3 adds an optional `url` to `create_task`, `create_event`, `update_task` and `update_event`. Use an absolute HTTP or HTTPS URL. The link belongs to the task or appointment and applies to all its placements. Omit `url` on update to keep it or send `"url": ""` to clear it.
- `update_task` changes the title, full notes or URL. `append_note` adds to the notes. Use `move_task_to_list`, `set_due_date`, `clear_due_date`, `complete_task`, `reopen_task`, `set_starred` and the [step tools](#work-through-a-checklist) for separate actions.
- Use `reorder_task` with task IDs to change the order in a source list. Use `reorder_day_entry` with untimed placement IDs for one date. Day and Calendar share that date’s order. Day groups open tasks first. Each tool has its own grant. Supply the moved record’s `id` and `expected_revision`, and a neighbor’s ID as `before` or `after`. Omit both to move to the end. `reorder_list` uses the same convention for the lists themselves.
- Each task can have one untimed entry per date. Adding the same task again returns the existing entry, including a routine occurrence. Requesting a different repeat or end date there returns `day_entry_exists`. A move or new series that overlaps another untimed date for the same task also fails, even if the first overlap is months away.
- To convert a Day entry into time, call `schedule_day_entry` with its ID and revision. For a [repeating Day entry](#repeat-an-untimed-day-entry), include the occurrence and scope. This needs `remove_from_day_list` and `schedule_session` too. The fixed reminder clock carries over. The reverse operation `move_session_to_day_list` needs `unschedule_session` and `add_to_day_list`. It creates a one-time entry. For a repeating session, send the original `occurrence` and omit `scope`. Replacing a clock needs `set_reminder`. Clearing a custom timed alert on conversion needs `clear_timed_alert: true` and `delete_reminder`.
- Use `create_event` to create an appointment with a source list. `update_event` edits the title, notes, URL or source list. `reschedule_event` takes the **plan ID and plan revision**. `delete_event` takes the **event ID and event revision**. To remove one recurring time, include its `plan_id`, `occurrence` and `scope`. To delete the entire repeating event including detached exceptions, use `scope: "all"` and omit `plan_id`.
- For rescheduling or removing a repeating session, use the plan ID, revision and original `occurrence` date with `scope` set to `once`, `future` or `all`. Independent exceptions keep their own IDs. `finish_session` takes the original date for one occurrence. It leaves the task open. Use the returned exception ID to reopen that session.
- Changing the schedule of one occurrence or a future portion of a series creates a separate plan. Supply an optional new UUID as `exception_id` to choose that plan’s ID. Omit it for edits to the whole series or edits with no effect. The returned `id` and `revision` identify the changed plan. Use `series_id` and `series_revision` to edit the original series again. If all original dates have been detached, `series_removed` is true and `series_revision` is null.
- A block can repeat daily, weekly or monthly. Set a repeat's inclusive `until` date with `set_recurrence` to stop after a date. To resume, reapply the rule without `until`. To keep only the first remaining occurrence use `delete_recurrence`. Use `set_due_date` for a [repeating deadline](#repeating-deadlines).

## Repeating deadlines

A repeating deadline keeps one task. `complete_task` records a completion and moves the deadline instead of closing the task. Set the rule with `due_repeat` in `set_due_date` or `create_task`, which also needs `set_recurrence`. A repeating session is a separate schedule on the same task and never changes the deadline.

| `due_repeat` | Next deadline |
| --- | --- |
| `{"every":"daily"}`, `{"every":"weekly"}` | One day or one week after the deadline |
| `{"every":"monthly","day":31}` | The intended day each month, or the last day of a shorter month |
| `{"every":"yearly","day":29}` | The deadline's month each year on the intended day, or its last day |
| `{"every":"after_completion","days":90}` | A number of days after the actual completion date |

`day` defaults to the due date's day. For monthly deadlines, supply `31` with February 28 to continue on March 31. For yearly deadlines the intended day must exist in that month. Supply `29` with February 28 in a non-leap year to follow February 29 in leap years.

```json
{
  "operation_id": "0b5c1f0e-6a0b-4b55-9a59-0f5d1c3c7a51",
  "id": "367665a9-b611-4ab0-8bfd-372401f9d036",
  "expected_revision": 4,
  "due": "2027-01-31",
  "due_repeat": { "every": "monthly", "day": 31 }
}
```

- **Complete.** Pass the deadline you read as `occurrence` and the day the work was done as `completed_on`. The date defaults to today in Planner's zone and can't be in the future. The receipt gives the new `due` and a `completion_id`. A fixed rule moves the deadline by exactly one occurrence, even if that date has also passed. The history and checklist steps stay as they are. If the deadline has moved on and the history has that occurrence, nothing changes and the receipt returns the existing entry. Any other date returns `conflict`.
- **Retry a completion.** Resend the identical arguments with the same `operation_id`, including the original `completed_on`. `occurrence` alone can't identify the work. A task due January 8 that repeats 7 days after completion and is done early on January 1 is due on January 8 again. A new request for January 8 with `completed_on` January 1 changes nothing, but January 2, or a default that has become January 2, records more work.
- **Skip missed dates.** Call `set_due_date` with the next date you want. Nothing is added to the history. Ask the owner first.
- **Change or stop.** Omitting `due_repeat` keeps the current rule and follows the new date. `delete_recurrence` with the task ID and revision removes the rule and keeps the deadline and history. Clear the rule and any due reminder before `clear_due_date`.
- **Undo a completion.** For an open repeating task, `reopen_task` needs `delete_completion` even when the history is empty. If there is a completion, Planner removes the latest one and restores the deadline it settled. On a closed task, reopening only changes the task status.
- **Correct the history.** `update_completion` changes the actual date of one entry. If the current deadline was counted from it, the deadline moves too, which needs `set_due_date`. `delete_completion` removes one entry and leaves the deadline alone. Both take the task's `id` and `expected_revision` with a `completion_id` from `list_completions`.

Catalog version 7 replaces the monthly deadline flag with `due_repeat`. Existing monthly deadlines keep their dates and intended days.

## Scheduling decisions and alerts

**Overlap.** Planner allows overlapping blocks. A write to scheduled time reports overlaps for the requested date when the caller has both `list_sessions` and `list_events`. A null result means the check wasn't applicable or the caller lacks access. An empty array means no matches. `duplicate_task` reports overlaps for every session it copies, including the source's own session at the same time.

**Deadline.** A plan extending past the task's deadline returns `deadline_warning` without saving. This includes a routine starting before the deadline with any occurrence after it. Explain the conflict. If the owner chooses to go ahead, add `error.details.confirm_past_due` as `confirm_past_due` and submit the revised request with a new operation ID. The warning binds the task revision, due date, proposed schedule, repeat and end date. An existing task requires `get_task` or `list_tasks` to resolve that decision. The deadline stays in place. For `move_day_entries`, `create_tasks`, `update_tasks` and `duplicate_task`, `confirm_past_due` is a list with one decision per affected plan. A new task is identified by `row`, its position in `tasks` starting at 0. A copied or moved plan is identified by `source_plan_id`. Moving an occurrence also binds the decision to `source_occurrence`. Return only the decisions the owner accepted. Anything missing is reported again and nothing is saved.

**Defer.** `defer_plan` requires the appropriate move permission. `later_today` finds a free start in 15-minute increments between 09:00 and 17:00. This requires access to both collections. If none fits, `no_opening` invites manual scheduling. For an untimed entry, this shortcut keeps it untimed and sets a clock reminder two hours ahead, capped at 23:59. That action requires `set_reminder`. `next_week` preserves the weekday, any start and duration.

**Reminders.** Use `set_reminder` to create or update a rule, and `delete_reminder` to clear it. See [time and reminder behavior](time.md) for defaults, disconnected devices and snoozing.

| Source | Target | Timing |
| --- | --- | --- |
| `deadline` | Task ID and revision | `when_due` of `on_date` or `day_before` |
| `item` | Task or event ID and revision | `minutes_before` such as `[15, 0]`, or `off: true` |
| `plan` | Plan ID and revision, with occurrence and scope if repeating | `clock` as HH:MM on a Day entry. On a timed block, use `minutes_before` or `off`. |
| `carried_clock` | Timed plan ID and revision | Fixed local `clock` retained on conversion |

A generated alert has its own opaque ID and revision. Pass them to `dismiss_reminder` or `snooze_reminder`. These change one alert and leave the schedule, deadline and global delivery switch alone.

An alert for a repeating Day entry expires at midnight after its effective delivery in Planner’s zone. A new snooze after it expires returns `stale_alert`. An offline snooze chosen earlier can still sync and carry the alert to a later day.

A dismissal outside the 30-day reminder history returns `stale_alert`. A snooze needs one future time later than the alert’s current time. Send a UTC millisecond timestamp as `until`, or a local date and time in Planner’s calendar zone:

```json
{
  "operation_id": "7d0f1c52-6a53-4c53-9c0e-5a2c4f0d8b11",
  "id": "the reminder ID from list_reminders",
  "expected_revision": 42,
  "day": "2027-01-14",
  "clock": "09:00"
}
```

The result reports the exact instant as `snoozed_until`. For “in 30 minutes”, add 1,800,000 to the current time and send `until`.

To act on the work behind an alert, read `item_id`, `plan_id` and `day` from the reminder:

| Request | Command |
| --- | --- |
| Check off this Day routine | `finish_day_entry` with the plan ID and revision. For a series, use the reminder’s original `day` as `occurrence`, even if it was snoozed to a later day. |
| Finish this work session | `finish_session` with the plan ID and revision. Add the reminder’s `day` as `occurrence` if the plan repeats. |
| Complete the task | `complete_task` with the task ID and revision. For a repeating task, also pass the current `due` you read as `occurrence` and the actual date as `completed_on`. That records one completion and moves the deadline to its next date. |
| Move this session | `reschedule_session` with the plan ID and revision. Add `occurrence` and `scope: "once"` if the plan repeats. |
| Move this appointment | `reschedule_event` with the same arguments. |

A finished, moved or completed source removes its old alert, so a later call with that alert ID returns `not_found`. A `conflict` means someone snoozed it or edited its source first. Read the reminder again before deciding.

## Change time and recurrence together

Use `move_day_entry`, `schedule_day_entry`, `reschedule_session` or `reschedule_event` to move a placement and change its repeat rule in a single operation. Include `"rule":{"action":"set","repeat":"weekly","until":"2027-04-30"}` with `set_recurrence` permission or `"rule":{"action":"remove"}` with `delete_recurrence` permission. Omit the rule to keep the existing pattern. When editing a series, supply its original `occurrence`, then choose `scope` of `future` or `all` for a rule change. When converting a later Day occurrence to a timed series, use `future`. An edit with `scope` of `once` detaches only one occurrence.

## A complete exchange

[Download the versioned JSON Schema catalog](tools.json). It includes every input and both success and error results. The server filters discovery by the current credential. The following example uses the `create_list` tool on a new installation. Supply fresh UUIDs in your own requests.

```json
{
  "operation_id": "1850675a-1f63-4915-8059-164e74113865",
  "id": "fcacec01-449e-4dd1-b25a-48bb03764100",
  "name": "Product"
}
```

The result is in MCP’s `structuredContent` or the HTTP and CLI JSON body. Use the returned `id` and `revision` to rename or delete this list. The revision depends on earlier edits.

```json
{
  "id": "fcacec01-449e-4dd1-b25a-48bb03764100",
  "kind": "list",
  "revision": 2,
  "removed": false,
  "item_id": null,
  "item_revision": null,
  "plan_id": null,
  "series_id": null,
  "series_revision": null,
  "series_removed": false,
  "day": null,
  "start": null,
  "minutes": null,
  "due": null,
  "completion_id": null,
  "overlaps": null,
  "alarm_id": null,
  "alarm_revision": null,
  "snoozed_until": null
}
```

Resending the same request returns the same receipt. Trying to create another “Product” list with new identifiers returns HTTP 409. MCP sets `isError` and the CLI exits unsuccessfully. Pick a different name for the new list.

```json
{
  "error": {
    "code": "conflict",
    "message": "Choose a different name.",
    "details": null,
    "retryable": false
  }
}
```
