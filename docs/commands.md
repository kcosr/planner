# Editing a plan from an agent

The CLI, MCP tools and HTTP operations share one set of arguments and results. Run `planner tools` with the agent's `PLANNER_TOKEN` to discover its current grants. Run `planner schema` to inspect all input and output schemas. Use `planner call <tool> '<JSON>'` for one command, or pass `-` in place of JSON to read from stdin. HTTP clients send the same arguments to `POST /api/ops/{tool}` with the agent bearer credential.

Every write takes an `operation_id` UUID. The CLI supplies and prints one when omitted. HTTP and MCP clients supply it themselves. If a response was lost, retry with **the same operation ID and exact same arguments**. Use a new operation ID for a different request. On `conflict`, read the target again before deciding whether to apply your edit.

## Add an Atlas task to Today and also book time

1. Call `list_lists` to find the Atlas list UUID, or create it with `create_list`.
2. Call `create_task` with its `list_id` and a `title`, such as **Draft FAQ**. The receipt's `id` identifies the task.
3. Call `add_to_day_list` with that `task_id`. Omitting `day` means Today in the owner's time zone. The resulting ID and revision belong to the untimed entry.
4. Call `schedule_session` with the same `task_id`, a date, local start time and duration. Keep this second placement's ID and revision separately.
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

## Manage lists and saved views

A list owns tasks and events. A saved view selects items from one or more lists. Both have durable IDs. Use these tools with an explicit grant for each deletion.

| Object | Create | Change | Delete |
| --- | --- | --- | --- |
| List | `create_list` with `name` | `rename_list` with `name`, `set_list_color` with `color`, or `reorder_list` with `before` or `after` | `delete_list` requires an empty list with no saved view references. Keep at least one list. |
| Saved view | `create_view` with `name`, a list selection and optional tag groups and star requirement | `rename_view` changes the name alone. `update_view` replaces the entire filter. Omitted optional filters clear. | `delete_view` removes the saved filter. Its lists and tasks remain. |
| Tag | `create_tag` with `name`, without the leading # | `rename_tag` with `name`. Use `attach_tag` or `detach_tag` on the task or event ID with `tag_id`. | `delete_tag` detaches the label everywhere. Update any saved views using this tag first. |

Supply `id` and `expected_revision` for edits and deletes. Use the record's current revision, including after a rename. A create can supply a new UUID as `id`. A list and a saved view can share a name. Two lists or two saved views must have different names after Unicode case folding and normalization. Everything, Focus, All tasks, Unscheduled and Starred are reserved for both types. Built-in views cannot be renamed or deleted.

Catalog version 4 adds `set_list_color` as a separate write permission. Use `"color": "#267b92"` to set the list dot across devices or `"color": ""` for automatic theme colors. List rows in `get_list`, `list_lists` and search report the saved `color` in lowercase hex or the empty string. A rename preserves a custom color.

`create_view` and `update_view` accept two ways to choose lists. Supply a nonempty `lists` array for fixed sources, or set `all_lists: true` for all current and future lists and optionally supply `exclude_lists`. Excluding every current list gives an empty view until an eligible list exists. Remove references from both fixed selections and exclusions before deleting a list.

Use UUID arrays for `tags_all` (every tag required), `tags_any` (one or more required) and `tags_none` (any match disqualifies). Each tag may appear once across the groups. Empty groups impose no condition. All three groups, the list selection and the optional `focus: true` (starred only) must pass. For a single required tag use `tags_all` with one ID. Planner migrates existing views automatically on startup, retaining their original lists and required tag.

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

## Choose the target carefully

- Catalog version 6 separates lists from views. Discover home lists with `list_lists` and use the `list` filter for them. Use `list_views` and the `view` filter for built-in and saved views. Restart pagination with the new catalog.
- Catalog version 5 adds the optional boolean `at_top` to `create_task` and `add_to_day_list`. Set it to `true` to insert first in the home list or first on the requested date, respectively. Omit it to append. Adding an existing Day entry again keeps its position. The editor preference applies only to its paired device.
- Catalog version 3 adds an optional `url` to `create_task`, `create_event`, `update_task` and `update_event`. Use an absolute HTTP or HTTPS URL. The link belongs to the task or appointment and applies to all its placements. Omit `url` on update to keep it or send `"url": ""` to clear it.
- `update_task` changes the title, full notes or URL. Use `move_task_to_list`, `set_due_date`, `clear_due_date`, `complete_task`, `reopen_task` and `set_starred` for separate actions.
- Use `reorder_task` with task IDs to change the order in a source list. Use `reorder_day_entry` with untimed placement IDs for one date. Day and Calendar share that date’s order. Day groups open tasks first. Each tool has its own grant. Supply the moved record’s `id` and `expected_revision`, and a neighbor’s ID as `before` or `after`. Omit both to move to the end. `reorder_list` uses the same convention for the lists themselves.
- A Day list entry is unique per task and date. Adding the same task again returns the existing entry. Moving an entry onto an existing one returns `day_entry_exists` and preserves both.
- To convert a Day entry into time, call `schedule_day_entry` with its ID and revision. This needs `remove_from_day_list` and `schedule_session` too. The fixed reminder clock carries over. The reverse operation `move_session_to_day_list` needs `unschedule_session` and `add_to_day_list`. Replacing a clock needs `set_reminder`. Clearing a custom timed alert on conversion needs `clear_timed_alert: true` and `delete_reminder`.
- Use `create_event` to create an appointment with a source list. `update_event` edits the title, notes, URL or source list. `reschedule_event` takes the **plan ID and plan revision**. `delete_event` takes the **event ID and event revision**. To remove one recurring time, include its `plan_id`, `occurrence` and `scope`. To delete the entire repeating event including detached exceptions, use `scope: "all"` and omit `plan_id`.
- For rescheduling or removing a repeating session, use the plan ID, revision and original `occurrence` date with `scope` set to `once`, `future` or `all`. Independent exceptions keep their own IDs. `finish_session` takes the original date for one occurrence. It leaves the task open. Use the returned exception ID to reopen that session.
- A change to one occurrence or a future portion of a series creates a separate plan. Supply an optional new UUID as `exception_id` to choose that plan’s ID. Omit it for edits to the whole series or edits with no effect. The returned `id` and `revision` identify the changed plan. Use `series_id` and `series_revision` to edit the original series again. If all original dates have been detached, `series_removed` is true and `series_revision` is null.
- A block can repeat daily, weekly or monthly. Set a repeat's inclusive `until` date with `set_recurrence` to stop after a date. To resume, reapply the rule without `until`. To keep only the first remaining occurrence use `delete_recurrence`. Use `set_due_date` for a [repeating deadline](#repeating-deadlines).

## Repeating deadlines

A repeating deadline keeps one task. `complete_task` records a completion and moves the deadline instead of closing the task. Set the rule with `due_repeat` in `set_due_date` or `create_task`, which also needs `set_recurrence`. A repeating session is a separate schedule on the same task and never changes the deadline.

| `due_repeat` | Next deadline |
| --- | --- |
| `{"every":"daily"}`, `{"every":"weekly"}` | One day or one week after the deadline |
| `{"every":"monthly","day":31}` | The intended day each month, or the last day of a shorter month |
| `{"every":"yearly","day":29}` | The deadline's month each year on the intended day, or its last day |
| `{"every":"after_completion","days":90}` | A number of days after the actual completion date |

`day` defaults to the due date's day. Supply it when a short month hides the one you mean, such as `31` with a February 28 deadline.

```json
{
  "operation_id": "0b5c1f0e-6a0b-4b55-9a59-0f5d1c3c7a51",
  "id": "367665a9-b611-4ab0-8bfd-372401f9d036",
  "expected_revision": 4,
  "due": "2027-01-31",
  "due_repeat": { "every": "monthly", "day": 31 }
}
```

- **Complete.** Pass the deadline you read as `occurrence` and the day the work was done as `completed_on`. The date defaults to today in Planner's zone and can't be in the future. The receipt gives the new `due` and a `completion_id`. A late completion settles only its own deadline. If the deadline has moved on and the history has that occurrence, nothing changes and the receipt returns the existing entry. Any other date returns `conflict`.
- **Retry a completion.** Resend the identical arguments with the same `operation_id`, including the original `completed_on`. `occurrence` alone can't identify the work. A task due January 8 that repeats 7 days after completion and is done early on January 1 is due on January 8 again. A new request for January 8 with `completed_on` January 1 changes nothing, but January 2, or a default that has become January 2, records more work.
- **Skip missed dates.** Call `set_due_date` with the next date you want. Nothing is added to the history. Ask the owner first.
- **Change or stop.** Omitting `due_repeat` keeps the current rule and follows the new date. `delete_recurrence` with the task ID and revision removes the rule and keeps the deadline and history. Clear the rule and any due reminder before `clear_due_date`.
- **Undo a completion.** `reopen_task` removes the latest completion and restores the deadline it settled. This also needs `delete_completion`.
- **Correct the history.** `update_completion` changes the actual date of one entry. If the current deadline was counted from it, the deadline moves too, which needs `set_due_date`. `delete_completion` removes one entry and leaves the deadline alone. Both take the task's `id` and `expected_revision` with a `completion_id` from `list_completions`.

Catalog version 7 replaces the monthly deadline flag with `due_repeat`. Existing monthly deadlines keep their dates and intended days.

## Scheduling decisions and alerts

**Overlap.** Planner allows overlapping blocks. A write to scheduled time reports overlaps for the requested date when the caller has both `list_sessions` and `list_events`. A null result means the check wasn't applicable or the caller lacks access. An empty array means no matches.

**Deadline.** A plan extending past the task's deadline returns `deadline_warning` without saving. Explain the conflict. If the owner chooses to go ahead, add `error.details.confirm_past_due` as `confirm_past_due` and submit the revised request with a new operation ID. The warning binds the task revision, due date and proposed time. An existing task requires `get_task` or `list_tasks` to resolve that decision. The deadline stays in place.

**Defer.** `defer_plan` requires the appropriate move permission. `later_today` finds a free start in 15-minute increments between 09:00 and 17:00. This requires access to both collections. If none fits, `no_opening` invites manual scheduling. For an untimed entry, this shortcut keeps it untimed and sets a clock reminder two hours ahead, capped at 23:59. That action requires `set_reminder`. `next_week` preserves the weekday, any start and duration.

**Reminders.** Use `set_reminder` to create or update a rule, and `delete_reminder` to clear it. See [time and reminder behavior](time.md) for defaults, disconnected devices and snoozing.

| Source | Target | Timing |
| --- | --- | --- |
| `deadline` | Task ID and revision | `when_due` of `on_date` or `day_before` |
| `item` | Task or event ID and revision | `minutes_before` such as `[15, 0]`, or `off: true` |
| `plan` | Plan ID and revision, with occurrence and scope if repeating | `clock` as HH:MM on a Day entry. On a timed block, use `minutes_before` or `off`. |
| `carried_clock` | Timed plan ID and revision | Fixed local `clock` retained on conversion |

A generated alert has its own opaque ID and revision. Pass them to `dismiss_reminder` or `snooze_reminder`, including a future UTC millisecond timestamp as `until` for snooze. These change one alert and leave the scheduler and global delivery switch alone.

## Change time and recurrence together

Use `reschedule_session` or `reschedule_event` to move one time and change its repeat rule in a single operation. Include `"rule":{"action":"set","repeat":"weekly","until":"2027-04-30"}` with `set_recurrence` permission or `"rule":{"action":"remove"}` with `delete_recurrence` permission. Omit the rule to keep the existing pattern. When editing a series, supply its original `occurrence`, then choose `scope` of `future` or `all` for a rule change. An edit with `scope` of `once` detaches only one occurrence.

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
