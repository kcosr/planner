# Reading Planner from an agent

Use `planner tools` to inspect an agent’s current permissions and `planner schema` to read every tool’s input and output JSON Schemas. The CLI, `POST /api/ops/{tool}` and MCP take the same JSON arguments. Reading a view keeps each device on its own screen. To open a screen for the owner, use [`show_on_device`](commands.md#show-on-my-device). Its custom filter belongs to one window and appears in `list_views` only if the owner saves it as a view.

## Find tasks by estimated effort

`get_task` and `list_tasks` include `estimate_minutes` when set. Filter tasks with `min_estimate_minutes` or `max_estimate_minutes`, or both. Bounds are inclusive and require `list_tasks`. Either bound excludes tasks without an estimate. Use `"min_estimate_minutes":1` for all estimated tasks. Set both bounds to the same number for an exact match. Use `"no_estimate":true` with no bounds to find tasks with a missing or cleared estimate. A false value for `no_estimate` adds no restriction. Omit all three fields to leave estimates unrestricted. Each estimate condition excludes appointments and applies to the parent task of any session. To find an open task that might fit a short break, try `planner call list_tasks '{"status":"open","max_estimate_minutes":15}'`. [Estimates](commands.md#estimate-task-effort) and scheduled block lengths are independent.

## Start with a question

These examples assume a saved **Work** view and a **design** tag. Use `planner call list_views` and `planner call list_tags` to discover the names on your server.

```sh
planner call list_tasks '{"view":"Work","tags_all":["design"],"status":"open","placement":"none"}'
planner call query_view '{"view":"Work","date":"2027-01-13","layout":"agenda"}'
planner call search '{"text":"Launch brief","kinds":["task","session"]}'
planner call list_tasks '{"url":"https://example.com/article?id=7"}'
planner call query_view '{"layout":"missed","date":"last_week"}'
planner call query_view '{"layout":"overdue"}'
planner call list_tasks '{"status":"open","checklist":"incomplete"}'
planner call find_free_time '{"date":"tomorrow","start":"10:00","end":"15:00","minutes":45}'
```

One task can have several search hits. A task result opens the source. Each session result identifies a separate scheduled time. Use `item_id` to link them.

## Choose a tool

| Collection | Detail | Result |
| --- | --- | --- |
| `list_lists` | `get_list` | Home lists in manual order |
| `list_tags` | `get_tag` | Cross-list labels, including unused tags |
| `list_views` | `get_view` | Built-in views and saved filters |
| `list_tasks` | `get_task` | One record per task with full notes, checklist, URL, deadlines and permitted schedules |
| `get_day_list` | `get_day_entry` | Untimed entries, including each routine occurrence on the requested dates. Defaults to today. |
| `list_sessions` | `get_session` | Timed task work, including finished sessions |
| `list_events` | `get_event` | Meetings and appointments with their own notes, URL and schedules |
| `list_reminders` | `get_reminder` | Alert triggers, including those paused by the global switch |
| `list_completions` | `get_task` | Repeating deadline history, one row per completion |

Detail tools take `{"id":"…"}`. Use the returned ID for precision. Lists, tags, views, tasks and events also accept a unique exact name, ignoring case. If titles collide, `ambiguous_name` returns the permitted candidate IDs. Day entries and sessions accept their plan UUID or the `occurrence_id` from an expanded schedule. Pass an alert ID unchanged to `get_reminder`.

A task’s `checklist` lists every step in order with its ID, revision, text and `done` state. It is an empty array on a task with no steps and absent on events. `checklist_progress` gives `completed` and `total` on tasks that have steps. Day list entries and sessions for the task include it too when the caller has `list_tasks`. To read the steps behind a placement, call `get_task` with its `item_id`.

A list and a saved view can both be named **Work**. `get_list` looks up the list and `get_view` looks up the view. In `list_tasks`, `query_view` or `get_calendar`, use `{"list":"Work"}` for items in the home list, `{"view":"Work"}` for items matching the view, or `{"list":"Work","view":"Work"}` for their intersection. Search can return both records with separate IDs and kinds.

Supply a built-in or saved view name or ID in `view`. Everything includes all lists and Unscheduled selects tasks without placements. Use `starred: true` for starred items. A saved view selects specific `lists` or uses `all_lists: true` to include future lists too, omitting any `exclude_lists`. Its tag groups and [conditions](#conditions-in-saved-views) apply together. A saved view with `focus_on_open: "on"` limits queries to starred items. The `keep` and `off` settings add no star restriction. Queries ignore device settings. Additional filters only narrow the current call.

`get_view` describes these groups as arrays of labels with IDs and names. It also returns Planner’s time zone and local date, the default layouts and each layout’s record kinds, grouping, sort keys and date rule. Without `list_lists` the source fields are null, and without `list_tags` the three tag groups are null. Running a view with explicit list or tag references, including exclusions, requires the corresponding collection grants.

| Layout | Behavior without an explicit date |
| --- | --- |
| `tasks` | All matching tasks in home list then task order. Add `"status":"open"` for the Open filter. |
| `agenda` | Today’s Day list with open tasks first, then timed sessions and events by start |
| `calendar` | Today’s Day list in manual order and timed commitments by start |
| `day_list` | Just today’s untimed entries |
| `overdue` | Open tasks past their deadline, earliest deadline first, then in list and task order |
| `missed` | Unfinished one-time Day entries on earlier dates and sessions that ended unfinished, through today. Routines are excluded. |

To match **Day → All** for tomorrow, call `query_view` with `{"layout":"agenda","date":"tomorrow"}` and the same optional view filter. For **Open** or **Done**, keep all event rows and the task placements whose `done` value is `false` or `true`, respectively. Reading the parent task’s status requires `list_tasks`. Passing `status` directly returns only task rows and placements, excluding appointments. The UI’s status and text selections stay in that window.

When the agenda includes a work session, it omits the same task’s untimed row for that date. Each matching session still appears. In the agenda, a session counts as done if it is finished, the task is complete or a deadline completion settled that date. Checking the routine alone leaves the session open. The status filter applies after matching sessions replace the Day entry. Other layouts keep task completion separate from the session’s `schedule.finished` flag. A session outside the query cannot hide a row. Use `get_day_list` for the complete stored order or `get_calendar` for both kinds of placement.

Omitting `layout` selects tasks. Supplying dates or `has_time_slot` changes that default to agenda. `get_calendar` uses the calendar layout. `find_free_time` considers all timed commitments across every context. It returns the first fit in each free interval, from 09:00 to 17:00 by default. Today it starts no earlier than the next quarter hour. Untimed entries leave time available.

## Filter Day by time slot

Use `has_time_slot` on `query_view` with the agenda layout. The date defaults to today. With a range, Planner checks each date separately.

```sh
planner call query_view '{"layout":"agenda","date":"today","has_time_slot":true}'
planner call query_view '{"layout":"agenda","date":"tomorrow","has_time_slot":false,"max_estimate_minutes":10}'
```

- `true` returns timed work sessions and appointments, ordered by start. Use `"kinds":["session"]` for just the work sessions. Each returned kind requires its collection grant.
- `false` returns Day list tasks with no work session on that date, in Day order. It needs both `get_day_list` and `list_sessions`. A reminder, an estimate or time booked on another date leaves a task in this group.
- Omit the field to see both groups. A task without any placement on that date stays out of the agenda. To show the result on a device, use the same top-level field with [`show_on_device`](commands.md#show-on-my-device) and `screen` set to `day`.

## Find tasks to plan

The expandable sections in Day and Calendar suggest work. A deadline alone creates no placement. Use `get_day_list` for the actual untimed entries or `get_calendar` to include timed work. To reconstruct the suggestions, apply the same `view` and `list` to each call and read all pages.

| Section | Source |
| --- | --- |
| Due on the selected date | `list_tasks` with `{"status":"open","due_from":"tomorrow","due_to":"tomorrow"}`. Replace both bounds with the selected date. A `date` filter on tasks tests placements. |
| Overdue, today only | `query_view` with `{"layout":"overdue"}` |
| Missed, today only | `query_view` with `{"layout":"missed"}`. Group by `item_id`, using the latest missed occurrence and keeping the older ones available. |

Match tasks by ID. For today, **Missed** takes precedence over **Overdue**, then **Due today**. A recurring bill can have an overdue deadline and another projected date today. Show it once. Leave out tasks already settled for the selected date or already on it in either form. If the Open filter hides a checked Day routine, show its outstanding deadline without offering a duplicate Day entry. For example, `get_calendar` with `{"date":"today","kinds":["day_entry","session"]}` returns the task placements to check by `item_id`. A session missed this morning still appears in today’s agenda. The raw missed and overdue queries include work already scheduled on the selected day.

## Read a Day routine

Use `get_day_list` with `recurring: true` to see each date of a repeating untimed entry, including dates changed individually. For example, to review one week or just its completed rows, run either query.

```sh
planner call get_day_list '{"date":"last_week","recurring":true}'
planner call get_day_list '{"date":"last_week","recurring":true,"status":"completed"}'
```

- `schedule.routine` identifies a routine even when a single date has been detached and `schedule.repeat` is null. An unchecked date remains readable on its original day and never becomes missed work.
- `schedule.order` on a Day entry is the sort key for the requested date. It can differ across dates with the same `schedule.plan_id`. A query returns only the position for each row’s own date. Reordering keeps `schedule.repeat` and `schedule.occurrence_id` intact.
- `schedule.finished` records a check on this date. The row’s `done` also counts a closed parent task or a date settled by [deadline history](#repeating-deadlines-and-history). Reading `done` or filtering by `status` requires `list_tasks`. To count explicit routine checks, count rows with `schedule.finished: true`. The task can stay open throughout.
- Use `get_day_entry` with `{"id":"…"}` and the returned `schedule.occurrence_id` to read that date, or `schedule.plan_id` to read its source. To [check or move it](commands.md#repeat-an-untimed-day-entry), use the plan UUID and revision. A detached date has a new plan ID. Use the receipt or query the date again.

## Narrow the result

List rows report `exclude_from_search`. This setting affects only the default results in **Search everywhere**. Agent, HTTP and CLI queries still cover all granted lists and items unless the caller narrows the query.

Use `text` for case-insensitive, Unicode-normalized word matching. All words must match. `search` includes titles, notes, checklist steps, URLs, labels, dates, visible scheduling information and alert text. A saved view can match a list or tag named in its rules, including exclusions, when the caller can read that label. It groups by `kind` by default. Use `kinds` to select any of `list`, `tag`, `view`, `task`, `day_entry`, `session`, `event`, `reminder` and `completion`. Search includes completion history only when `kinds` asks for it. Structured planning filters limit results to matching planning records. The three metadata collections accept `text`, `limit` and `cursor`.

| Filter | Meaning |
| --- | --- |
| `list`, `view` | Name or ID. The two restrictions intersect. |
| `tags_all`, `tags_any`, `tags_none`, `untagged` | Arrays of tag names or IDs for all, any or excluded matches. Use the boolean `untagged` to test for no labels. |
| `url` | The complete address of the item’s link. See [Check for a saved link](#check-for-a-saved-link). |
| `item_id`, `plan_id` | Restrict to the task or event UUID, or to one placement or series UUID. |
| `starred`, `status`, `session_status` | A boolean star, task or dated row state `open` or `completed`, and independent timed session state `planned` or `finished`. Session filters apply to the same occurrence as date and time filters. |
| `keep_on_list` | `true` selects tasks kept on their list, either individually or through a list that keeps every task. `false` selects the rest. |
| `checklist` | `none` selects tasks without steps and `any` those with at least one. `incomplete` has an unchecked step. `complete` has steps, all checked. Independent of `status`. Excludes events. |
| `placement` | `none` means no placements at all. `day`, `session` and `both` filter by placement type. `upcoming` includes in-progress work. `no_upcoming` also includes tasks with only past or finished plans. |
| `has_due`, `due_from`, `due_to`, `overdue` | Deadline presence, inclusive deadline bounds and whether the open task is past due. Daily, weekly, monthly and yearly deadlines can match a later occurrence. A deadline that repeats after completion only has its current date. |
| `missed`, `recurring` | `missed` requires `list_tasks` and excludes routines from missed work. On placements, `recurring` includes repeating plans and detached routine entries. On tasks without placement filters and on completion rows, it tests whether the task currently has a repeating plan or deadline. |
| `date`, or `from` and `to` | One date or inclusive occurrence range. Use YYYY-MM-DD, today, yesterday or tomorrow. `date` also accepts `this_week`, `last_week` and `next_week` starting Monday. |
| `start`, `end` | Local HH:MM interval with an inclusive start and exclusive end. Blocks match when they overlap the interval. Reminder filters use the trigger instant. |
| `sort`, `descending` | Override order with `manual`, `title`, `due`, `starred`, `created`, `time` or `kind`. See [sorting](#sort-a-list). |

### Conditions in saved views

`get_view` returns the conditions of a saved view including its estimate and time-slot rules. Planner evaluates them again for every request in its own time zone, so a view changes its matches at midnight without an edit.

| Condition | Matches |
| --- | --- |
| `due_within_days` | Open tasks with a deadline from today through that many days later. `0` means today and `7` reaches the same weekday next week. A repeating deadline matches on any date in the range. |
| `overdue` | Open tasks past their deadline. Together with `due_within_days`, a task matching either one is included. |
| `has_time_slot` | `true` for timed, `false` for untimed, omitted for either. Lists check for unfinished sessions on any date, including past ones. Agenda and Calendar check each date. Day list checks whether an untimed entry also has a session that day. Missed checks the original plan. |
| `no_upcoming` | Open tasks with no plan left: nothing scheduled, or only past and finished plans. An untimed entry for today and a session in progress still count as upcoming. |
| `min_estimate_minutes`, `max_estimate_minutes` | Tasks with estimated effort inside the specified bounds, inclusive. |
| `no_estimate` | When true, only tasks with no estimate. Leave both bounds unset. |
| `untagged` | Tasks and appointments with no labels. |
| `recurring` | Repeating schedules and tasks with a repeating deadline. |

A task can have a missed time slot and no upcoming plan. A saved view combining those two conditions finds unfinished bookings that may need rescheduling. Checking time slots on tasks requires `list_sessions` and undated queries also need `list_tasks`. In the Missed layout the original placement kind determines the match.

All other conditions narrow the view. Saved views that use estimate filters, `overdue` or `due_within_days` need `list_tasks`. A `recurring` view needs `list_tasks`, `get_day_list` and `list_sessions` unless the query reads only appointments. Testing recurrence on completion rows without placement filters needs those three grants too. The two deadline conditions and `no_upcoming` leave out appointments. A view with `no_upcoming` needs `list_tasks` and both placement grants, `get_day_list` and `list_sessions`. A restricted agent then cannot mistake a hidden plan for an unplanned task, or learn that a task is complete. The same grants apply to the `upcoming` and `no_upcoming` placement filters. The equivalent query filters are `due_from` and `due_to`, `overdue`, `"placement":"no_upcoming"`, `untagged` and `recurring`. Add `"status":"open"` to leave out completed tasks as a view does.

### Match the Unscheduled sidebar

Calendar's **Unscheduled** sidebar shows open tasks without placements and leaves out those kept on their list. Reproduce it with `list_tasks` and `{"status":"open","placement":"none","keep_on_list":false}`, adding the same `view` or `list`. Filtering by `keep_on_list` requires both `list_tasks` and `list_lists`. The built-in Unscheduled view stays literal and includes kept tasks. Task rows report their own setting as `keep_on_list`, and list rows report the setting for the whole list. A kept task remains in its list, search and every other query. It can be scheduled at any time.

### Sort a list

Sorting changes only the returned order. The stored manual order stays as it was. `due` starts with the earliest deadline, `starred` puts starred tasks first and `created` starts with the oldest. `descending` reverses the values. Reminders sort by the task or appointment they belong to. On completion rows, `due` sorts by the deadline in the history entry. Without `list_tasks`, equal reminders follow their alert time and equal completions follow their completion date instead of the task order. Tasks without a deadline or a known creation date come last in both directions, and equal values follow the manual order. `title` ignores case and orders equal titles by ID.

On upgrade, Planner recovers creation times from the first recorded creation in the change log where possible. Task and appointment rows leave out `created_at` when Planner does not know when the item was created, for example after an import from a file that has no dates. Planner never substitutes an estimate.

## Check for a saved link

Before creating a task for a web page, call `list_tasks` with its full address in `url`. The result includes open and completed tasks in every list. Add `"status":"open"` to leave out completed ones. Several tasks can have the same link.

| Difference between the two addresses | Match |
| --- | --- |
| Uppercase letters in `https` or the host, a default port, or no slash directly after the host | Yes |
| Another scheme, host, path, query or fragment, including `www.` or a trailing slash on a path | No |

Planner compares the addresses without opening them. To search for part of an address, use `text`. The filter also works in `search`, `list_events` and the other collections. A task’s link requires `list_tasks`, and an appointment’s link requires `list_events`.

To add to a task you find, use [`append_note`](commands.md#add-to-an-existing-note) with the same link as `expected_url`.

## Repeating deadlines and history

A task with a repeating deadline returns its rule as `due_repeat`, such as `{"every":"monthly","day":31}` or `{"every":"after_completion","days":90}`. The task stays open and `due` is its next deadline. With access to `list_completions`, a task row that has a history also includes `completion_count` and `last_completed`, and `get_task` adds its latest 20 `completions`, newest first.

Use `list_completions` for everything else. Each row's `completion` gives its `id`, the `due` date it settled, the actual `completed_on` date in Planner's zone and the `next_due` it set. `item_id` identifies the task and `revision` is the task's. Dates filter by the actual completion date.

```sh
planner call list_completions '{"item_id":"367665a9-b611-4ab0-8bfd-372401f9d036","descending":true}'
planner call list_completions '{"list":"Home","date":"last_week"}'
planner call search '{"text":"water filter","kinds":["completion"]}'
```

A repeating task can be done for one date and open for the next. A Day list entry or occurrence on a date its history settled has `done: true`, and `status` and `missed` follow the same rule there. The task's own row stays open. Session filters don't apply to history.

## Schedules and reminders

A task or event includes its source `schedules`. A calendar entry has one `schedule` with its plan ID, plan revision and occurrence ID. A repeating schedule keeps the original series start, frequency, skipped dates, optional final day and monthly anchor. Use a range on `list_sessions` or `list_events` to expand occurrences. Without dates these tools return source records. For `list_sessions`, upcoming and missed filters can select a representative occurrence of a repeating schedule.

Use `starts_at` and `ends_at` for UTC instants and `day`, `start`, `end` and `end_day` for the local calendar. A late-night interval can cross a clock change. See [time rules](time.md).

`timing` on a schedule gives the alert source, configured value and effective minutes from local midnight. A negative minute is on an earlier date. `list_reminders` defaults to today through the next 29 days, including when searching reminders without a range. The trigger’s `at` is the effective delivery instant, including any snooze. The `day` under `reminder` identifies the original scheduled occurrence or due date. Check `delivery_enabled` independently.

A routine can have one local clock reminder per date. Checking that date silences its reminder. Live delivery retires old routine alerts at local midnight, except for an explicit snooze into a later day. A historical reminder query can still include earlier unchecked dates.

Use the returned `revision` to edit the record. An occurrence also supplies `schedule.plan_revision` and its source `item_revision`. See [editing from an agent](commands.md).

## Pagination and permissions

Collections return `rows`, `zone`, `as_of`, date bounds when expanding occurrences, `excluded` and `next_cursor`. Request 1–500 rows with `limit` (default 50). Repeat the same operation and filters with the returned `cursor` until `next_cursor` is null. You can change page size. The cursor pins the initial clock, including across midnight. To bound work for repeating schedules, request up to 366 days per explicit range and continue with the day after the previous `to`.

Changes to themes, editor layouts, keyboard shortcuts or calendar display options leave a cursor usable. Edits to planning data, time zone or reminder settings can return `stale_cursor`, as can a database restore or a change to filters or permissions. Restart from the first page if this happens.

The read-only preset covers all planning data. Custom agents need each operation they call. Collections also define the data available in combined results.

- A detail grant reads the requested record. `list_lists`, `list_tags`, `get_day_list`, `list_sessions` and `list_reminders` additionally control home-list labels, tag labels, untimed plans, timed work and notification settings in linked results. Event schedules belong to the event. Placement records carry their source ID and title. `list_tasks` enables task fields such as the deadline, checklist progress and whether a task placement was missed. The missed-work layout also needs this grant. A reminder’s task status is evaluated on the occurrence date.
- `search` includes only granted collections. `excluded` names unavailable collection kinds independently of the records on the server. Explicitly requesting an unavailable kind fails. Resolving list, tag and saved-view filters requires their collection grants. Filters testing for the absence of any placement require access to both placement types.
- `get_calendar` and `query_view` require the collection grants for each requested kind. For a complete agenda grant `get_day_list`, `list_sessions` and `list_events`. Explicit `kinds` can narrow a query. `find_free_time` requires both `list_sessions` and `list_events` so an unseen commitment cannot appear free.
- Alert reads require access to their source collection. Changing permissions affects the next request, including an existing cursor. Credential administration and device activity remain owner controls.
