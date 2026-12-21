# Planner requirements

[Lists](design/Planner.html) · [Today](design/Planner.html#today) · [Calendar](design/Planner.html#calendar) · [Phone layout](design/Planner.html#phone) · [MCP permissions and tool coverage](design/mcp.md) · [Design review](design/review.md)

[Workstream scope](#workstream-scope) · [Deferred work](#deferred-work) · [Keyboard shortcuts](#keyboard-shortcuts) · [Settings](#settings) · [Theme builder](#theme-builder) · [Preparing for offline use](#preparing-for-offline-use) · [Android reminders](#android-reminders) · [Electron follow-up](#electron-desktop-follow-up) · [Decisions still open](#decisions-still-open)

**Product requirements · 20 December 2026**
Planner is a personal task manager and calendar. Keep a substantial backlog in lists, choose a few things to work on today, then reserve time around meetings. **A task has one home list. Planning it adds a reference to that task.** Moving or removing the reference leaves the task in its list.

Run the [standalone application](README.md) with your own database. The [interactive prototype](#try-the-mockup) preserves the earlier sample week for design comparisons. This document describes the workstream. The [implementation decisions](#implementation-decisions) below resolve earlier proposals and identify defaults that can be revisited.

## Workstream scope

The build has four milestones. **The theme builder is the final milestone.** Earlier milestones use the same appearance settings and CSS variables that the builder will edit. The [review notes](design/review.md#recommended-build-order) describe the checks to run along the way.

| Milestone | What the owner will be able to do |
| --- | --- |
| 1. Service and first planning workflow | Run one Rust service with an embedded React client and SQLite as the only database. Pair browsers and Android devices over the LAN and revoke them individually. Take a task from its home list to Today and a timed session, then remove each placement independently. Exercise this workflow through the browser, HTTP, the CLI and a real MCP client. Establish stable IDs, revisions, safe retries, change tracking and [theme variables](#theme-support) here. |
| 2. Lists, Day and Calendar | Organize unscheduled tasks across persistent lists with tags, notes, deadlines, saved views and a customizable quick editor. Plan in Day and Week views with untimed Day lists, multiple work sessions, appointments, meetings and allowed overlaps. Use touch, keyboard shortcuts, Undo and global search. Find missed plans and overdue deadlines separately. Defer work without moving deadlines. Refresh changed data on connected clients while preserving edits. Apply settings immediately, including System, Light and Dark. |
| 3. Recurrence, reminders and Android | Schedule recurring sessions and events, change individual occurrences and manage recurring deadlines. Set default and custom alerts, separate due reminders and pause delivery without losing schedules. Use in-app reminders and local Android notifications, including already scheduled alerts while disconnected. Finish the lightweight Android wrapper with Back returning to the exact previous view and opening the sidebar at the root. Verify migrations and backup restoration. |
| 4. [Theme builder](#theme-builder) | Choose built-in themes, create and name personal themes, edit typography, colors and layout directly against the running app, and keep valid changes automatically. Verify both palettes, keyboard and touch usability, persistence and recovery from an unreadable choice on desktop and phone. |

**Across milestones.** Each planning feature includes the same rules and full content in the UI and shared operation layer. Extend [HTTP, CLI and MCP coverage](design/mcp.md) as each feature lands. Publish input and output schemas for every MCP tool. Give agents separate credentials with read-only access by default, read/write or custom tool grants, explicit deletion permission and immediate permission changes and revocation. Agents can query the same views, search and filters the owner uses.

### Deferred work

| Follow-up | What the current workstream covers |
| --- | --- |
| [Full offline Android](#preparing-for-offline-use) with a bundled UI, local SQLite copy, queued edits, two-way sync and conflict resolution | The server holds the plan. Editing requires connectivity. Build the data model for future sync and let Android deliver reminders already scheduled locally. |
| [Electron desktop client](#electron-desktop-follow-up) with tray operation and native background reminders | Desktop uses the browser. Android is the first native client. |
| [Agent-controlled navigation](design/mcp.md#show-a-view-on-connected-devices) and following a view across devices | Agents can read views and change planning data within their grants. Refreshing that data preserves the open view on each device. |

**Activity.** The recent [activity history](#optional-activity-history) uses existing change records. A separate audit system is deferred.

**Other possibilities.** [Decisions still open](#decisions-still-open) covers additions such as subtasks and multi-day events. The implementation decisions describe which defaults apply now.

**Outside the product scope.** Planner is for one owner. Shared calendars, task assignment, Google Calendar and Outlook integration, a separate notes collection, cloud push services and PostgreSQL are excluded.

## Try the mockup

The [standalone planner](design/Planner.html) remembers sample edits in this browser when local storage is available. The Sedes edition is published as *Planner · Lists, Today and Calendar*, revision 4, in the Pages thread. Its in-thread state is temporary. Both use Wednesday, January 13, 2027 at 11:15 AM as the sample clock. Use **Sample week → Reset sample** to start over.

| Start here | Try this | What to look for |
| --- | --- | --- |
| [Task editor](design/Planner.html) | Open **Draft FAQ**. Switch between **Edit** and **Preview** under Notes. Use **More options** to pin Tags, then **Customize** to reorder the fields. | Close and reopen the editor. Compare **Shared layout** and **This phone only** in the phone layout. Edits to the layout take effect immediately. |
| [Repeating sessions](design/Planner.html) | Choose **Schedule** on a task. Set the time to 1 PM on Wednesday, choose **Weekly**, then **Add to Calendar**. Move just one occurrence and inspect the next week. | The dentist appointment outside Work triggers a notice. Overlap is allowed. Future occurrences still belong to the same task. |
| [Notification preview](design/Planner.html) | Open the bell, choose **5 min before**, check **Also at start** and try **Pause all** and **Resume**. | The muted bell changes while the scheduled times remain. This preview sends no device alerts. |
| [Lists → Atlas](design/Planner.html) | On **Draft FAQ**, choose **Add to Today**, then **Schedule → Add to Calendar** for today. | One Atlas task now shows two placements. A date alone is an untimed entry. A clock and time show a session’s start. Select a time to open that block. |
| [Today](design/Planner.html#today) | Within the same open mockup, remove **Draft FAQ** from Today, then unschedule its block. Try the reverse order too. | Each action removes just one placement. The task returns to **Unscheduled** and remains in Atlas. |
| [Calendar](design/Planner.html#calendar) | Find **Launch brief**. Compare **Work** with **Atlas**. Open a time block, then try **Next week**. | Several sessions reference one task. Its Friday deadline stays put and Planner warns before a move past it. |
| [Phone layout](design/Planner.html#phone) | Choose **Calendar → Day**, turn on **Hide empty hours** and drag **Send mockups** by its grip toward 10 AM. Then collapse the Day list. | Hidden hours open for the drag. The Day list control acts independently of hour compression. |
| [Search and appearance](design/Planner.html) | Press **⌘K** or **Ctrl+K**, or tap the magnifier. Try `#design`, `unscheduled` and `Launch brief`. Open the appearance icon beside Search. | Search spans lists, tasks and calendar entries. Switch among **System**, **Light** and **Dark** without changing the plan. |

Use the navigation controls inside one instance for multi-step examples. The prototype simulates reminders, recurrence and time. The reminder panel previews the coming 30 days of repeating schedules. It has no Planner server, database, live notifications, device pairing, MCP endpoint or Android package.

## Product requirements

### Personal use and full access to content

Design for one person and their authorized agents. Every limit or extra prompt should address a concrete problem, such as preventing accidental deletion or keeping a large calendar responsive. Avoid arbitrary caps on lists, tasks, text length, history or search results. Ordinary reads and reversible edits within existing permissions should work without repeated approval.

- Preserve the full text the owner enters. A compact row or search result can show a preview. Opening the item must reveal the entire value for reading, copying and editing. Never save a shortened preview over the original.
- Make all permitted planning data retrievable through the UI, HTTP, CLI and [MCP](design/mcp.md#views-search-and-queries). Keep titles, dates, identifiers and content legible. Protect credentials and respect deliberately restricted agent grants.
- If a real technical limit applies, explain it and offer a way to continue. Preserve the input when a save fails. For large result sets, show when more remains and make the last result reachable.

### Lists, Day and Calendar

- **Lists** is a primary destination for browsing and organizing many persistent lists. Create and rename lists, capture tasks quickly, filter and reorder them, and deliberately move a task to a different list. Tasks can stay unscheduled indefinitely, including tasks with deadlines. An unscheduled sidebar is useful while planning, but must never be the only place to manage the backlog.
- **Day** is the primary agenda for a single date. Start on today and follow midnight in the Planner time zone. Use the previous and next arrows or choose a date from the heading. Keep the chosen date across tabs. Back restores the previous date within the active saved view. **Today** resumes following the current date. Show open tasks first in the Day list and timed work and appointments in start order. Show source links unless the user selected a specific list. Dragging within the open or completed group changes the same per-date order as Calendar.
- **Task rows.** Give comparable tasks in Lists and Day the same spacing and height at each theme density on phones and desktop. Show the same filled star beside starred titles in Lists and Day, including every session and appointment in Day. Let content wrap and the schedule scroll into view. When **+** opens the new task editor from either tab, focus the title so typing can start immediately.
- **Sidebar width.** On desktop, drag the right edge or use the arrow keys to resize the sidebar. Double-click to reset. Save the width locally per pairing. Keep space for the main pane when the window narrows and restore the chosen width when space permits. The phone drawer uses its own width and leaves space to tap outside.
- **Sidebar controls.** Keep Settings and the other footer controls fixed while the sidebar scrolls. In Calendar, start **Unscheduled** collapsed and remember its open state locally per pairing. Keep the count and **+** available when collapsed. Count open tasks without plans in the current saved view and list selection. Render the first 10 in list order when expanded and another 10 with each **Show more** until all are accessible.
- **Task filters.** Use the same **Open**, **Done**, **All** and **Filter tasks** controls below quick entry in Lists and Day. Start on Open and keep each tab’s filters independent. Match titles, notes, URLs, list names and tags. On Day, filter both sections by the task’s completion state. A finished session can belong to an open task. Keep appointments visible across status choices and apply text search to them. Keep the sidebar as the list browser on phones and desktop.
- **Quick entry.** Share one compact bar between Lists and Day. Enter or Add creates an unscheduled task in Lists. Day creates the task and its untimed entry for the displayed date in one undoable action. Prefer the selected list, then Inbox when eligible, then the first list in scope. Show the inline list selector only for multiple destinations. Apply the same defaults, tags and star as the full editor. Keep focus for the next title and preserve input on failure or tag picker dismissal.
- **Adding in Lists and Day.** Show one floating **+** button on a phone. Keep it visible while scrolling and clear of row actions and notifications. On desktop, keep the **+** at the far right of the Day list and Lists headers. Both open the same editor as **New task**. Place the edit pencil directly beside the list name. On Day, use **+ → Existing task** to choose an open task in the current view. Omit tasks already on that Day list. Show an explanation if no tasks qualify. Keep the new task draft and the proposed placement for an existing task separate. Add the placement to the latest version of the selected task. Only new items need a tag choice in a view with several alternatives.
- **Outside clicks and taps.** Dismiss date and tag pickers, search, reminders, attention, shortcuts and task menus when the press starts and ends outside the dialog. In **Planned work**, an outside tap or **×** closes the menu entirely. Escape and Android Back return to the task actions. Restore focus and consume the click. Keep editors and confirmation prompts open.
- **Resume.** Remember the active tab, selected list, tag, active saved view, schedule list filter, dates, wide sidebar choice and the narrow and wide Calendar ranges locally per pairing. Reference lists, tags and views by ID. Each window restores its own place and Back history on reload, including its temporary Lists and Day filters and scroll position. A fresh window uses the last local selection. Keep editors, transient panels and unsubmitted changes out of the saved location.
- **Day and agent agenda queries** show each timed session and suppress its task’s untimed row for that date only. Keep the Day list entry, its reminder and position until explicitly removed. Show its reminder on the first session. Unscheduling the final session reveals the untimed row again. Calendar retains both placements.
- **Calendar** has Day and Week views. Align each date’s untimed **Day list** above its time grid. These tasks occupy no time and reserve no availability. Show personal appointments and meetings alongside planned work, visually distinguishing a meeting from work on a task. Support creating directly on a date or time slot, dragging between days, and choosing a time without dragging.
- **Day** uses the selected date for **+**, **Schedule** and removal. Show **On the calendar** only for dates and views with timed sessions or appointments. Leave 16 px between the sections when stacked. Opening Calendar from Day carries the date and filter into Calendar. A user can schedule a session and keep the untimed entry. **Add to Today** and **Remove from Today** in Lists always mean the current date. Keep **Today** as a shortcut in both Day and Calendar.
- Personal use only. Shared calendars, task assignments, Outlook and Google Calendar integration are outside the agreed scope.

### Task identity and time

| Concept | Required behavior |
| --- | --- |
| Task | One stable identity and one persistent home list. Edits and completion are visible everywhere that task appears. Only an explicit list move changes its home. |
| Day list entry | An ordered reference to a task for one date without a time. The Day tab and Calendar share this entry. Moving or removing this entry leaves other plans intact. |
| Work session | A scheduled time for exactly one task. A task can have any number of one-time or repeating sessions, including none. Each session has its own schedule and reminders. |
| Due date | Optional deadline on the task. A plan can exist without a deadline and vice versa. Set, change or clear the deadline explicitly in the task editor. Planning, deferring and removing a session never silently change it. |
| Appointment or meeting | An event with its own title, notes, schedule and reminders. Creating an event requires no task or completion checkbox. |

**Example.** The mockup’s **Launch brief** is one Atlas task, due Friday, January 15. Monday’s 12:45–2 PM session is finished. Wednesday’s 11:30 AM–1 PM and Thursday’s 2–3:30 PM sessions are planned. Finishing Monday’s session leaves the task open. Moving Thursday’s session changes neither Wednesday’s block nor Friday’s due date.

### Scheduling a task

**Start with the work.** A task title opens the editor. Keep daily actions on the row and occasional actions such as **Schedule** in the **⋯** menu. Scheduling opens the editor focused on the proposed session and can expand to full task details without losing edits. **Add session** proposes another time on the selected date. The calendar draws a block for each scheduled occurrence. Its title, notes, URL, tags and source list come from the task. Each occurrence has an identity so the owner can move, finish or remove just that occurrence. Removing the last session leaves the task, its deadline and any Day list entries intact.

**Start with a time.** Selecting a time in Calendar fills in a proposed time. Pick an existing task, create a task in a list, or enter an appointment. Save a new task and its first session together. Cancelling creates nothing. There is no inventory of empty blocks to create or assign. Events and task sessions share date, time, repeat and reminder controls.

**Allow overlaps.** Tasks and appointments can occupy part or all of the same interval, including identical start and end times. Show an inline overlap notice when creating, dragging, repeating or moving work, even if the other commitment is outside the current filter. An overlap alone never blocks saving or requires confirmation. Keep each item individually selectable and editable on desktop and phone. Offer a way to add another item at an occupied time. **Find free time** still looks for an opening across all commitments.

**Repeat a scheduled time.** One task can have a weekly session every Monday from 8 to 9 AM, a separate Wednesday series and an extra Friday afternoon session. Give each its own repeat rule and reminders. Finishing Monday’s work leaves the task open and the other sessions in place. A repeat schedules more time for the same task. It never duplicates the task or advances its deadline. Appointments can also repeat.

For a recurring schedule, offer **This occurrence**, **This and future occurrences** and **Entire series** when changing times or removing plans. Keep completed history. A change to one series leaves every other schedule intact. The [agent operations](design/mcp.md#shared-write-behavior) follow the same rules.

**Acceptance check.** Add the Monday series and a one-time Friday session to an unscheduled task. Move just one Monday to Tuesday. Verify the following Monday and Friday are unchanged. Remove the series and Friday’s session. Find the original task in its list with the same notes and deadline. Open and cancel a new appointment in an empty slot and verify nothing was created.

### Quick task editor

Keep task capture simple. The one-line Add control still works. Opening an editor shows the title, list, due date and notes by default. **More options** reveals the other fields in place. Pin any of them to the quick editor and use **Customize** to reorder fields or reset the layout. Show a compact, selectable summary for populated fields that are tucked away.

**Add to top** starts unchecked and pinned for new tasks. Remember the choice per device, independently of editor layout. Include it in Settings and apply it to quick entry as well. In Lists, insert first in the chosen home list. For an untimed Day or Calendar addition, including **Add to Today**, insert first on the selected date while preserving the home list order. Keep timed entries chronological. Hiding the field under More options preserves its value. Existing custom layouts keep their pins.

Honor the **Planned work** pin when adding a task from Day, opening a Day list title or editing task details from the menu. Unpinning keeps the selected day, draft changes and reminders. Select the summary to reopen the relevant placement. Opening a specific schedule from Calendar or **Planned work** shows its controls directly. Appointments, scheduling a session and placing an existing task always show the fields needed for that action.

**Preference scope.** Use the owner’s shared layout by default and allow an override on a device. Apply layout changes immediately, independently of saving the task. The mockup simulates shared, desktop and phone layouts within one browser. Open **Draft FAQ** and switch between desktop and phone layouts to try it. The standalone file remembers the layouts locally when storage is available. The Sedes preview resets on reload.

### Item links

Each task or appointment can have one HTTP or HTTPS URL shared by all its placements. Offer **URL** under **More options** and allow pinning it. Show a link icon beside the title only when there is a link. Open the link on request and keep the title for editing. Small calendar blocks can leave the link in the editor. Search the address along with notes.

**[Share to Planner on Android](docs/android.md#share-to-planner).** Open plain text or a link from another app as an editable, unscheduled task. Start in Inbox if available, otherwise the first list. Let the owner choose any list independently of the current screen and saved view. Prepopulate the title, first web link and remaining text without fetching content. Keep an open edit intact and present waiting shares in order. Only **Add** writes the task through the normal editor and Undo path. Preserve the previous screen and explain when the saved task falls outside its view.

### Task notes

Give each task one optional multiline **Notes** field. Opening the task from Lists, Day or any work session shows the same notes. The notes stay with the task when it moves lists or loses a placement. Include their full contents in search and authorized detail reads. No separate Notes collection is planned.

**Formatting.** Store the exact text as entered. Plain text works as written. Offer a formatted Markdown preview for headings, emphasis, lists, links and code. In task details, show the formatted note when reading and the original text when editing. Let the owner switch between **Edit** and **Preview** without losing changes. Keep the list compact with a note indicator. A bullet or checkbox in a note has no effect on task completion or scheduling.

### Attention, deferral and reminders

Show overdue work prominently in Day and Calendar. Distinguish the following conditions with text as well as color. A task can have both an overdue deadline and a missed plan.

- **Overdue** means an incomplete task is past its deadline. **Confirm venue** is overdue even though it appears on today’s list.
- **Missed** means a planned session ended unfinished. **Check metrics** missed its 8–8:45 AM slot and has no overdue deadline. An untimed entry left on a past day is unfinished for that day.
- Offer **Later today** and **Next week** on the relevant plan. Show the proposed date or time. If a change would put work beyond the deadline, warn before saving and let the user cancel or proceed with the deadline unchanged. Moving the deadline is a separate, explicit edit. The same distinction applies to agents.

| Shortcut | Timed session in the mockup | Untimed task in the mockup |
| --- | --- | --- |
| Later today | Find the next free block of the same duration. If none fits, offer manual scheduling. | Place or keep it on today’s Day list and set a reminder two hours from the sample clock. No block is booked. |
| Next week | Preserve the weekday, start and duration in the following week. | Move to the same weekday next week and keep it untimed. |

Support independent reminders for work sessions and deadlines, plus recurring reminders such as a monthly bill. Rescheduling a session should carry its relative reminder with it and leave the due reminder alone. The mockup also previews appointment alerts, timed reminders on untimed entries and a reminder overview. In **Everything → Pay power bill**, completing the example advances its next monthly due date. Use in-app reminders in the browser and [native local notifications on Android](#android-reminders). No external push service is required.

### Pause all notifications

**Settings → Notifications → Allow notifications** controls delivery across Planner. Turning it off silences in-app and device alerts for work sessions, events, deadlines, Day list entries and recurring reminders, including custom alerts. Keep every reminder, repeat rule, lead time and override intact. The calendar, reminder list and overdue indicators remain visible. Continue to allow scheduling and editing while alerts are paused.

**Recommended behavior.** Show a muted bell with a quick **Resume notifications** action. Remember the switch across restarts. When turned back on, deliver only upcoming alerts using the current schedule. Skip alerts whose trigger times passed during the pause.

**Acceptance check.** Pause before a meeting’s 8:55 reminder and resume at 8:58. Expect no catch-up alert. The 9:00 start alert still fires. Repeat across a restart, move a different meeting while paused and verify only its new time is used.

### Notifications for scheduled time

Offer a single preference for timed sessions and events so the owner can get an alert whenever something starts without configuring each item. Keep due reminders and reminders on untimed Day list entries independent.

**Proposed controls**

- Under **Default reminders for scheduled time**, choose **None**, **At start**, **5 minutes before**, **15 minutes before** or a custom lead time. Allow a heads-up and an at-start alert together. This timing preference is independent of [Allow notifications](#pause-all-notifications).
- On a task or event, choose **Use default**, **Off** or **Custom**. A particular session, series or occurrence can override its parent. The most specific choice replaces inherited timings. Show the effective times and where they came from.
- Apply changes to future alerts that inherit the setting, including existing schedules. Moving a session moves its relative alerts. Removing it cancels them. Filtering the calendar never silences reminders.
- When several items start together, the notification can group them, with each item named. Deliver a given occurrence’s alert only once per device and trigger time. Keep alerts for distinct items even when they coincide.

**Acceptance check.** Set the default to **At start**. Schedule a work session and a meeting at 9 AM. Set only the meeting to **5 minutes before** and **At start**. Expect the meeting at 8:55 and both items at 9. Mute one meeting occurrence and verify the work session, later meetings and any deadline reminder remain unchanged.

### Context, tags and search

**List colors.** In **New list** and **Edit list**, offer a color picker, a hex field and **Automatic**. Automatic uses the list name to choose a marker from the current theme. A chosen color belongs to the list across renames, themes and devices. Apply it to list dots wherever they appear, keeping task, appointment and status styles independent. Save the name and color together with one Undo.

Switch quickly between a broad context such as **Work** and one project such as **Atlas**. Changing views changes what is visible. It must never copy or relocate anything. Optional tags are additional labels for cross-list filtering. Adding or removing `#design` must preserve the home list and every placement.

**Saved views.** Choose one or more fixed lists, or **Everything except** to include current and future lists with explicit exclusions. Combine optional **All of**, **Any of**, **None of** tag groups and **Starred only**. Each nonempty group must match. A tag goes in at most one group. Keep references by ID across renames. Show the number of matches before saving. Lists shows the matching tasks, Day and Calendar show the matching placements and events. Adding through the view selects an eligible home list, preselects required tags and asks which alternative to use when there are several. With no eligible list, offer to change the view or add a list first.

**One active view.** Put **Saved views** at the top of every sidebar. Selecting a view keeps the current screen and date. Highlight the selection, show its name beside the navigation controls and let the owner clear it with **×** or **Everything**. Use the same filter on tasks and appointments. Apply it to task counts, tags, backlog, missed plans and overdue items. Keep date navigation, task status and text search separate. A view change stays in this window across tabs, Back and reloads. A rename keeps the selection by ID. Deleting the active view returns to Everything.

**Browsing.** Under **My lists**, hide lists excluded by the active view’s list rules. Keep every included list selectable, including those with zero matching items. Highlight the selected list and the saved view independently. Keep the current list when a view still includes it. Otherwise, return to **All tasks** in Lists and **All lists** in Day and Calendar. Day and Calendar share their own list selection. Select a list by name in the sidebar and choose **All lists** to see the whole schedule within the active view. The header shows only the active saved view. The sidebar pencil edits a saved view from any screen.

**Visibility.** Editing an item out of a view keeps the filter and explains where the item went. Global search and reminder links can open hidden items directly. Overlap checks, available time and reminder delivery always use the full schedule.

**Mockup.** Work combines Atlas and Operations. Atlas alone shows the same **Launch review** appointment, **Send mockups** Day list entry and **Launch brief** sessions. Operations’ **Team sync** drops out. Focus collects starred items. A saved view can combine lists and an optional tag. This borrows the reference model from Assistant’s Lists and Focus. Planner uses saved filters and lists for project switching.

**Global search** must be reachable from every main view using ⌘K, Ctrl+K or a touch control. Search scheduled and unscheduled tasks, lists, tags, Day list entries, work sessions, appointments and meetings across contexts. Distinguish a task result that opens its home list from a session result that jumps to its date and time. Support keyboard selection and direct navigation. The sample’s ranking, keywords and result groups are illustrative.

### Agent access to planning data

An agent with the full read-only preset can answer the same planning questions as the owner. It can discover and run built-in and saved views, read their settings and ordered results, search across contexts, combine filters such as tags and due dates, and retrieve complete records and their relationships. The agent does not need the owner to open a view first. Adding a new kind of planning data or a user-facing filter includes adding its agent read and query coverage.

Make common queries easy to express in one call. For example, an agent should be able to ask for open, unscheduled tasks tagged **design** in **Work**, or retrieve next week’s appointments, Day lists and work sessions together. Apply the same view rules to the UI, HTTP, CLI and MCP. Custom grants can narrow access. Device and credential administration stay separate.

Every MCP tool must publish **both input and output JSON Schemas** and return validated structured results. See [view and query requirements](design/mcp.md#views-search-and-queries) and [tool contracts](design/mcp.md#published-tool-contracts).

**Later option.** An owner could separately authorize an agent to [show a filtered view across connected devices](design/mcp.md#show-a-view-on-connected-devices). Looking up a view or refreshing changed data leaves the owner’s navigation alone. Whether ordinary navigation should also follow across devices is open.

### Keyboard shortcuts

**Required from the first build.** Support the complete planning workflow by keyboard across Lists, Day and Calendar. Use ↑ and ↓ to move through lists and tasks. Make every menu, dialog and drag action accessible without a pointer. Show inline shortcut hints on desktop and omit them in the phone layout. Keep the searchable shortcut guide, hardware keyboard support and touch actions available in both layouts.

**Proposed defaults.** Keys act on the visibly focused item. Show only relevant actions in each menu. Offer the same commands by name through ⌘K / Ctrl+K so less frequent actions are available without memorizing a key.

| Key | Action |
| --- | --- |
| Tab / Shift+Tab | Move between controls and regions. Enter a long list at its focused row without tabbing through every row. |
| ↑ / ↓ · Home / End | Move to the previous, next, first or last row of the focused list, Day list, search results or menu. Moving focus alone changes no data. |
| `G` | Open **Go to** for Lists, Day, Calendar, a particular list or a saved view. |
| Enter | Open the focused list, task, session or event. In a menu, choose the highlighted action. |
| Space | On a task row, complete or reopen the task everywhere. On a work session, finish or reopen only that session. Keep ordinary button and checkbox behavior when a control has focus. |
| Shift+F10 · Menu key · `.` | Open the focused item’s actions, including moving to another list and managing planned work. Keep reordering on the drag grip and Alt+↑ / Alt+↓. Also allow Enter or Space on the visible menu button. |
| Esc | Close the innermost menu or dialog and return focus to its opener. Preserve unsaved-change prompts. |
| ⌘K / Ctrl+K · `/` | Search across Planner. Group available actions separately from item results. Use arrows and Enter to choose. |
| `N` | Create a task in the current list or choose a home list when needed. |
| `T` | Add the focused task to Today. Repeating the action leaves one entry. Removal stays explicit. |
| `S` | Open Schedule for a task or reschedule the selected session. |
| `D` | Open the defer choices for a placement, including Later today and Next week. Keep the deadline separate. |
| `M` | Open the destination picker to move a task to another list. Keep its existing plans. |
| Alt+↑ / Alt+↓ | Move the focused task or Day list entry one position in a manually ordered list. Keep focus on it. |
| Calendar arrows · Enter | In the time grid, move vertically through times and horizontally between days. Open a block or create at an empty slot. Make compressed hours reachable and expandable. |
| ⌘Z / Ctrl+Z | Undo the last reversible Planner action outside text editing. |
| `?` | Show the shortcut guide, highlighting commands available in the current view. |

**Focus and safety.** Keep focus visible and scroll the active item into view. If a completed task disappears from an Open filter, focus the next row, then the previous row if necessary, or the empty list’s add control. Announce the result. Holding a key must never repeatedly toggle completion. Let users disable single-character shortcuts. Preserve text entry, native editing shortcuts and input composition. Menus and dialogs handle their own keys without triggering actions behind them.

**Keyboard acceptance check.** From the sidebar, open Atlas and find Draft FAQ using arrows. Add it to Today, schedule it, then remove only the session from the actions menu. Verify the Today entry and original list remain. Complete and reopen the task, check focus after filtering, and type shortcut letters and spaces into a title without changing any other item. Repeat with a hardware keyboard on Android.

**Mockup today.** Press **?** for the implemented shortcuts. Try arrows in Lists and the time grid, Space to complete a task or finish a session, T to add to Today, S to schedule, period for task actions and A to add at an occupied time. The full searchable command set and native Android checks are planned.

### Desktop, mobile and appearance

Keep the compact Pages toolbar, typography, sidebar, dialogs and notices. Design phone navigation and interaction for touch. The mockup uses desktop tabs and a phone bottom bar. Offer **System**, **Light** and **Dark** across Lists, Day, Calendar, search and editors. System follows device changes. The standalone file remembers explicit choices when storage is available.

Calendar has two independent display settings on each device.

| Problem | Calendar control | What must remain possible |
| --- | --- | --- |
| A long Day list crowds the schedule | **Day list** and **Schedule** each use the full available space. **Both** grows the list to fit its contents up to half the available height, then scrolls the list independently. | Keep dates and Day/Week controls visible. Reorder by grip in Day list or Both. Drag tasks into time slots in Both. Holding near the grid edge scrolls time. |
| Long gaps crowd the calendar | **Hide empty hours** compresses gaps of at least an hour across the displayed days, keeps week columns aligned and protects the current time. | Tap a gap to reveal it. Dragging temporarily opens the grid before calculating the drop time. Afterward, compress remaining gaps again. Collapsing the Day list never changes this setting. |

Dragging a Day list entry into a slot **moves** that placement. **Schedule → Add to Calendar** adds an independent block and preserves the Day list entry. Both leave the original task in its list. New devices start with **Both**. Following a link to a hidden placement can reveal both panes for this visit.

### Settings

**Approved behavior.** Apply and remember each valid preference as the owner changes it. Settings has no page-wide Save, Apply or Cancel step. Closing the panel, pressing Escape or using Android Back leaves saved changes in place. Scheduling dialogs and other explicit actions such as **Add to Calendar** retain their own controls.

| Interaction | Behavior |
| --- | --- |
| Toggles, dropdowns and appearance choices | Apply immediately on selection. Moving focus through options alone changes nothing. |
| Text and numbers | Validate when editing finishes, such as on Enter or leaving the field. Keep the last valid setting if the new value is invalid. Explain the problem inline. |
| Sliders and color controls | Update the interface continuously. Save the final value at the end of the adjustment. |
| Corrections | Offer **Reset to default** per setting and section. Offer **Undo** for reversible changes that would be hard to reproduce manually. |
| Consequential actions | Confirm the specific action and its impact before revoking a device, deleting a theme or performing a similarly consequential operation. |

Keep the latest valid choice when changes happen quickly. If saving fails, indicate which change did not persist and offer a retry. Never report an unsaved change as saved. Clearly distinguish preferences for this device from those shared across the owner’s devices.

**Row confirmations.** Give each paired device independent switches for removing a Day list entry and unscheduling a work session. Start both on for Android and browsers with a coarse primary pointer, off otherwise. Resizing the window or rotating the phone leaves the choice alone. Use the in-app dialog for direct row actions in Lists and Day. Identify the task, date, time if scheduled, affected reminders and list that keeps the task. Cancel and Back preserve the placement. Keep menu, editor and command actions separate. A repeat uses just its occurrence picker. Always confirm permanent task deletion.

**Acceptance check.** Change several preferences, close Settings with Back and reopen it. Verify persistence after restart. Try invalid text, a failed write, rapid changes and an individual reset. No unrelated setting should revert.

### Theme support

**From the first build**, define the Pages-style default theme centrally with CSS custom properties. Components use variables named for their purpose. For example, a task title can inherit the main font through `--font-task`, then a theme can override it without changing headings or time labels. Apply the same variables to desktop, phone, dialogs, menus and search.

| Group | Keep independently adjustable |
| --- | --- |
| Typography | Font family, size, weight and line height for body text, headings, navigation, tasks, calendar entries and time labels. |
| Colors | Surfaces, text, borders, focus, selection, list markers, appointments, work sessions, current time, overdue, missed and completed states. Give each theme light and dark values. System chooses the palette that matches the device. |
| Layout | Spacing, corner radii, row density and calendar hour height. Keep touch targets usable. Use the rendered grid geometry for time labels, blocks and drag targets. |

**Acceptance check.** Override the task font, work-session colors and calendar density in one test theme without editing any component. Check both palettes on desktop and a narrow phone. Verify readable labels, visible keyboard focus, recognizable status cues without color, and that a drop at 10 AM still lands at 10 AM.

#### Theme builder

**Milestone 4 completes the planned workstream.** Provide a collection of built-in themes alongside the owner’s named custom themes. Follow the [settings rules](#settings). Selecting a theme immediately applies and remembers it. Switching back is another selection.

- **Built-in themes.** The first actual customization creates and selects a named editable copy. Keep the original preset intact. Simply selecting a preset creates no copy.
- **Custom themes.** Let the owner name, rename and reuse themes. Expose the typography, light and dark colors and layout controls in [Theme support](#theme-support). Update the actual Planner shell and current view live, including the toolbar, sidebar and visible tasks or calendar blocks. Autosave valid edits to the selected custom theme. Preserve the active list, date, scroll position and unfinished task edits.
- **Recovery.** Make Undo, Reset and switching to a readable preset accessible even with poor color choices. Require confirmation to delete a custom theme.

**Recommended interaction.** Use a desktop side panel or collapsible phone sheet. Show inline examples for states missing from the current screen, such as an overdue task or meeting. Let the owner inspect each palette independently of their System, Light or Dark preference.

**Acceptance check.** From Calendar, select two presets in turn. Customize the task font, session color and hour height. Verify immediate updates, one custom copy and unchanged presets. Close with Escape or Android Back and reopen Planner. The edited theme should still be selected. Switch back to the original preset and verify the custom theme remains available. On desktop and phone, repeat the [palette and drag checks](#theme-support), recover from poor contrast with Undo or Reset, and confirm that changing themes preserves an unfinished task edit in another tab or paired device. Appearance belongs in the toolbar and stays outside the task editor.

The prototype demonstrates appearance modes. The [appearance guide](docs/appearance.md) describes preset selection and customization in the app.

## Technical direction

Use the Pages application pattern for a standalone Planner service on the owner’s machine. These are implementation references, with SQLite and Planner’s own authentication as explicit requirements.

| Area | Direction |
| --- | --- |
| Web | React 19, TypeScript, Vite, Inter and Lucide. Planner adapts Pages’ [shared controls](web/src/app/ui.tsx), [styles](web/src/app/styles.css) and [shell layout](web/src/app/shell.css). |
| Service | Follow [the Rust stack](Cargo.toml) with Tokio, Axum, Serde, SQLx and embedded web assets. Use one typed operation layer for HTTP and MCP so rules for dates, placements and authorization agree. The UI and CLI use the HTTP API. |
| Storage | **SQLite only.** Keep persistent lists, tasks, placements, events, reminders, saved themes, device registrations and agent permissions on the server. No PostgreSQL service or configuration. Use [SQL migrations](migrations/) and an in-process snapshot for search and filtering. |
| Agent interface | Follow Pages’ [typed contracts](src/registry.rs) and [MCP service](src/mcp.rs) using rmcp. Full planning coverage is required. See the [permission model and tools](design/mcp.md). |
| Clients | Responsive browser UI and a small native Android WebView wrapper modeled on Dispatch. Android is the first native client. [Electron is a separate desktop follow-up](#electron-desktop-follow-up). |

### Preparing for offline use

**Initial requirements.** The server on the owner’s machine is authoritative. The browser and first Android wrapper can depend on a connection for viewing and editing plans. Android can deliver reminders already scheduled on the device while disconnected. Establish the following foundations in the shared data model and operation layer from the start.

| Foundation | Required behavior |
| --- | --- |
| Stable identities | Accept client-generated UUIDs for new records. Give tasks, Day list entries, work sessions, events and reminders independent identities so one session can change without replacing the others. |
| Revisions | Return a server revision for each record. Check the expected revision on changes and surface a conflict if it has moved. An old edit must never silently overwrite a newer edit or recreate a deleted record. |
| Safe retries | Give each write an operation ID. Repeating the same operation after a lost response must have only one effect. Reject reuse of the ID for a different change. Apply this to UI and MCP writes. |
| Incremental changes | Record committed changes and deletions in the same SQLite transaction as each write. Use an ordered server cursor so a future client can request changes since its last completed sync. Retain deletion markers for removed records and placements. These markers are separate from any user-facing Trash policy. |
| UI and data access | Route reads and edits through a shared data-access layer. Keep networking, retries and storage details out of view components so a future Android client can use local SQLite behind the same interface. |

**Check before adding sync.** Retry creating a session after losing the reply and verify that only one block exists. Change that block from another client and check that a stale move is rejected. Unschedule it and verify the change history identifies the removed block while retaining the task, its other sessions and its deadline.

**Future Android option.** Bundle the React interface in the WebView so it can open without the server. Maintain a local SQLite copy and a durable queue of pending edits. Read from the copy, save an offline change and its queued operation together, and show what is still pending. When the server is reachable, exchange record changes, recheck authorization and reconcile pending edits. The server remains authoritative. A second HTTP server on the phone is unnecessary.

For example, the phone could move Thursday’s **Launch brief** session while the desktop edits Monday’s session. Both changes can stand. If both devices move Thursday’s session to different times, retain both proposed times for a decision. Revoking a device stops further server access, but cannot erase an offline copy while the phone is disconnected.

The bundled Android UI, full local copy of planning data, two-way synchronization, offline edits and conflict-resolution screens are deferred. Decide how to protect local data, handle revoked devices, recover after a long absence and retain pending edits during a full refresh before shipping offline support.

### Android navigation

In the Android wrapper, keep the current destination and the two most recently visited distinct destinations in this window. Identify each by tab and, within Lists, by list ID or shortcut. Changing the active saved view or narrowing the schedule adds no Back step. Back keeps those filters active. Move a revisit to the front and remove its older entry. A date, Calendar range, text, tag or task status change updates the current visit. Back restores the previous destination’s date, range, filters and scroll positions. Follow renamed lists by ID and skip deleted or excluded list destinations. A reload retains this short history. Ordinary web browsers keep their native page history.

Back first dismisses the active dialog or overlay and respects unsaved edits. **Inbox → Day → Inbox → Calendar** returns to Inbox and then Day. Navigating back preserves saved changes, Today entries and time blocks. At the root, Back opens the sidebar. Pressing Back again with the root sidebar open hands control to Android to leave Planner.

Use Dispatch’s connection setup, shared web UI, keyboard and system insets, and retry or edit-connection flow as references. Its current Android HTTP settings permit loopback only for cleartext traffic. Planner must also allow its configured LAN HTTP server. Verify system appearance, native controls and Back behavior on Android during implementation.

### Android reminders

**First Android wrapper.** Deliver native local notifications for upcoming reminders while the Planner screen is closed or in the background. Use Android scheduling without a cloud push integration. A reminder already scheduled on the phone should work away from the LAN, subject to Android permissions and scheduling limits.

**Proposed flow**

1. The server calculates upcoming reminder occurrences for the paired device. The native wrapper fetches them when it connects, resumes or learns of changes. A small WebView bridge can request a refresh after an edit. The native side owns scheduling and cancellation.
2. Keep only the reminder details needed for delivery and rescheduling. Use a stable occurrence ID and revision so refreshing never duplicates a notification. Replace moved alarms and cancel obsolete ones. Rebuild pending alarms after reboot. See Android’s [alarm scheduling guide](https://developer.android.com/develop/background-work/services/alarms) and [notification permission guidance](https://developer.android.com/develop/ui/compose/notifications/notification-permission).
3. Show Planner’s [global notification switch](#pause-all-notifications) separately from Android permission and exact timing availability. If Android permission is denied, in-app alerts still follow Planner’s switch. Tapping an alert should open the relevant task or event when reachable.
4. Refresh on reconnect. A phone away from the server can miss a new reminder or still show one changed elsewhere. Clear pending notifications on local unpairing or when the phone learns that the server revoked its credential.
5. Sync the global switch to connected clients. Persist the last known value on Android and check it before posting each alert, including alarms scheduled before a pause. A disconnected phone keeps its last known setting until it syncs. On reconnect, apply the current switch and schedule before resuming delivery.
6. Give each phone a separate **Background reminders** switch under **This phone**. It defaults on. Turning it off stops background downloads, clears that phone’s local queue and notifications, and leaves foreground alerts, pairing, the server plan and other devices untouched. Re-enabling downloads upcoming alerts. Use a rolling 30-day queue on each phone and arm only the earliest pending time. See [scheduling and phone replacement](docs/android.md#what-gets-scheduled).

**Acceptance check.** Schedule a session reminder and a separate due reminder. Move the session, refresh twice, close the screen and disconnect from the LAN. Verify one alert for the revised session and one for the unchanged deadline. Reconnect and verify a cancelled future occurrence no longer fires. Also test denied permissions and a device restart.

### Electron desktop follow-up

Evaluate an optional Electron desktop client after the planned workstream. Reuse Planner’s web UI and reminder occurrences. A proposed **Keep running in tray** option would let the desktop [main process show native notifications](https://www.electronjs.org/docs/latest/api/notification) after the window closes. Explicitly quitting would stop that delivery. Decide desktop platforms, startup behavior and how to avoid duplicate alerts across devices when planning this follow-up.

### Device pairing and LAN access

**Approved.** Serve the app over plain HTTP on the local network with configurable non-loopback binding. HTTPS is optional. Enroll each browser or Android client separately under the single owner. Keep device authority separate from agent credentials.

1. Generate a short-lived, single-use code on the server. Enter it on the connecting client. Consume it once and issue that client a named credential. Sedes’ five-minute code, attempt limits and rate limiting are useful starting points.
2. On later visits, reuse the client credential and check its current authority on the server. **Paired device credentials remain valid until individually revoked. There is no 90-day expiry.** Losing local credentials requires pairing again.
3. Let the owner list and revoke clients independently. Reject further use and close active connections for that client. Clearing local state alone does not revoke a server credential.

**Device access.** SQLite stores credential hashes. The browser uses an HttpOnly, SameSite cookie with origin and request checks. A [paired phone](docs/android.md) stores one long-lived credential protected by Android Keystore and exchanges it for a linked WebView cookie. Revoking the phone closes both sessions. Limit the listener to the intended network and configure its public origin when using DNS.

**Transport trade-off.** Pairing controls who gets a credential. Plain HTTP provides no encryption, reliable server identity or protection against modification in transit. Someone able to observe the traffic could read plans or reuse a captured credential until revoked. Someone able to alter traffic could change the web app or requests. This applies to enrollment, subsequent visits and networked agents. Use this mode on a trusted LAN. [MDN explains the protections provided by TLS](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Transport_Layer_Security).

## Implementation decisions

These are the implementation defaults where Kevin left a choice open.

- **Identity and organization.** A persistent list is a home for tasks and appointments. Saved views combine list selection, tag groups and an optional star requirement. Lists and views share a case-insensitive namespace. They retain stable IDs through renames. Events have notes and a schedule, with no completion state. The task editor and event editor preserve plain Markdown source and offer a preview.
- **Planning.** Unfinished entries stay on their original date at midnight. Day has its own date and view selectors. Closing a task keeps placements and suppresses reminders. Monthly tasks advance one occurrence per completion. A finished work session remains distinct from a finished task.
- **Calendar.** Monday starts the week. A typical slot is one hour, adjusted near midnight. Edit duration in the form. Later today and free-time suggestions start with a 09:00–17:00 workday. Free-time queries can override these hours. Split work at midnight. Use the [calendar zone and recurrence rules](docs/time.md) for date-only deadlines, DST, repeats and detached occurrences. Clients use the same server-calculated reminder times. Android schedules 30 days and requests a refresh every 30 minutes, subject to platform scheduling.
- **List and view management.** Kevin explicitly requested that agents can create, rename and delete both lists and saved views. Each action has its own permission. Deleting a saved view keeps all records. A list must be empty, unused by saved views and not the last list. Move its tasks and meetings and update dependent views first.
- **Deletion and recovery.** Removing a placement preserves its source task. Deletion is permanent. A browser can undo its last reversible planning change if intervening edits permit it. There is no Trash or automatic restoration of an agent deletion. Use a [SQLite backup](docs/server.md#backup-and-restore) for point-in-time recovery. A restored database has a new epoch and requires fresh client pairing.
- **Appearance and settings.** System, Light or Dark, keyboard preference, layout overrides, Calendar display, empty-hour compression and row confirmations belong to this device. The calendar zone, shared editor layout, notifications, theme selection and saved themes follow the owner. Settings take effect immediately.
- **Access and updates.** [Pairing and operation](docs/server.md) and the [agent contract](design/mcp.md) specify client identities and grants. A change stream signals commits. Clients reload the current snapshot after a gap or refocus. Changes to an edited record cause a revision conflict and leave the local edit available. UI batches run the same named planning commands as HTTP, CLI and MCP inside one transaction.

### Optional activity history

The owner can inspect recent activity by device, action and time. It uses committed changes, omits notes, credentials and individual keystrokes, and adds no duplicate entry when a client retries. Agent and device administration and the owner activity screen stay separate from planning queries.

## Decisions still open

### Product questions to settle first

Revisit priorities, attachments, subtasks, all-day or overnight events, drag resizing, working-hour preferences, per-item activity history, archive/Trash, portable export and list-specific agent restrictions if they become useful. None is required for the four milestones. The [deferred work](#deferred-work) section covers offline editing, Electron and remote navigation.

## Reference implementations

Reviewed locally on 20 December 2026. These references do not require running the other applications.

| Checkout and revision | Relevant files |
| --- | --- |
| Pages `334e3cb03247` | Architecture, web dependencies and embedded UI |
| Assistant `a34199311e5c` | `packages/plugins/official/lists/web/index.ts` and `packages/web-client/src/controllers/listPanelController.ts` for Lists and Focus |
| Dispatch `f564865043cd` | `android/app/src/main/java/dev/agentdispatch/app/MainActivity.java`, `ConnectionSettings.java` and `android/app/src/main/res/xml/network_security_config.xml` |
| Sedes `c94c42d53692` | `src/cli/auth-cli.ts`, `src/server/authentication/`, `src/client/authentication/AuthenticationGate.tsx` and `docs/operator/operations.md` for pairing, revocation and separate Tool clients |
