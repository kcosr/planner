# Planner requirements

[Lists](design/Planner.html) · [Today](design/Planner.html#today) · [Calendar](design/Planner.html#calendar) · [Phone layout](design/Planner.html#phone) · [MCP permissions and tool coverage](design/mcp.md) · [Design review](design/review.md)

[Workstream scope](#workstream-scope) · [Deferred work](#deferred-work) · [Keyboard shortcuts](#keyboard-shortcuts) · [Settings](#settings) · [Theme builder](#theme-builder) · [Preparing for offline use](#offline-planning-and-sync) · [Android reminders](#android-reminders) · [Electron follow-up](#electron-desktop-follow-up) · [Decisions still open](#decisions-still-open)

**Product requirements · 20 December 2026**
Planner is a personal task manager and calendar. Keep a substantial backlog in lists, choose a few things to work on today, then reserve time around meetings. **A task has one home list. Planning it adds a reference to that task.** Moving or removing the reference leaves the task in its list.

Run the [standalone application](README.md) with your own database. The [interactive prototype](#try-the-mockup) preserves the earlier sample week for design comparisons. This document describes the workstream. The [implementation decisions](#implementation-decisions) below resolve earlier proposals and identify defaults that can be revisited.

## Workstream scope

The five milestones below cover planning, theme customization and offline use. The [review notes](design/review.md#recommended-build-order) describe the checks to run along the way.

| Milestone | What the owner will be able to do |
| --- | --- |
| 1. Service and first planning workflow | Run one Rust service with an embedded React client and SQLite as the only database. Pair browsers and Android devices over the LAN and revoke them individually. Take a task from its home list to Today and a timed session, then remove each placement independently. Exercise this workflow through the browser, HTTP, the CLI and a real MCP client. Establish stable IDs, revisions, safe retries, change tracking and [theme variables](#theme-support) here. |
| 2. Lists, Day and Calendar | Organize unscheduled tasks across persistent lists with tags, notes, deadlines, saved views and a customizable quick editor. Plan in Day and Week views with untimed Day lists, multiple work sessions, appointments, meetings and allowed overlaps. Use touch, keyboard shortcuts, Undo and global search. Find missed plans and overdue deadlines separately. Defer work without moving deadlines. Refresh changed data on connected clients while preserving edits. Apply settings immediately, including System, Light and Dark. |
| 3. Recurrence, reminders and Android | Schedule recurring sessions and events, change individual occurrences and manage recurring deadlines. Set default and custom alerts, separate due reminders and pause delivery without losing schedules. Use in-app reminders and local Android notifications, including already scheduled alerts while disconnected. Finish the lightweight Android wrapper with Back dismissing dialogs before opening the sidebar. Verify migrations and backup restoration. |
| 4. [Theme builder](#theme-builder) | Choose built-in themes, create and name personal themes, edit typography, colors and layout directly against the running app, and keep valid changes automatically. Verify both palettes, keyboard and touch usability, persistence and recovery from an unreadable choice on desktop and phone. |
| 5. [Offline planning and sync](#offline-planning-and-sync) | Bundle the interface and rules with Android. Support private plans, local scheduling and editing, reviewed imports, incremental sync, conflict resolution and manual backups. Use the same change feed on desktop. |

**Across milestones.** Each planning feature includes the same rules and full content in the UI and shared operation layer. Extend [HTTP, CLI and MCP coverage](design/mcp.md) as each feature lands. Publish input and output schemas for every MCP tool. Give agents separate credentials with read-only access by default, read/write or custom tool grants, explicit deletion permission and immediate permission changes and revocation. Agents can query the same views, search and filters the owner uses.

### Deferred work

| Follow-up | What the current workstream covers |
| --- | --- |
| [Electron desktop client](#electron-desktop-follow-up) with tray operation and native background reminders | Desktop uses the browser. Android is the first native client. |
| Following ordinary navigation across devices | A permitted agent can [open one screen](design/mcp.md#show-a-view-on-connected-devices). Each pairing otherwise keeps its own place. |

**Activity.** The recent [activity history](#optional-activity-history) uses existing change records. A separate audit system is deferred.

**Other possibilities.** [Decisions still open](#decisions-still-open) covers additions such as attachments and multi-day events. The implementation decisions describe which defaults apply now.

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
- **Day** is the primary agenda for a single date. Start on today and follow midnight in the Planner time zone. Use the previous and next arrows or choose a date from the heading. Keep the chosen date across tabs. Browser Back restores the previous date within the active view. **Today** resumes following the current date. Show open tasks first in the Day list and timed work and appointments in start order. Dragging within the open or completed group changes the same per-date order as Calendar.
- **Task rows.** Give comparable tasks in Lists and Day the same spacing and height at each theme density on phones and desktop. Show the same filled star beside starred titles in Lists and Day, including every session and appointment in Day. Let content wrap and the schedule scroll into view. When the new task editor opens from either tab, focus the title so typing can start immediately.
- **List names and tags.** In **Settings → This device**, turn on **Show list names** and **Show tags** by default. Each switch applies to both Lists and Day. Hide the source name when filtering to one list. Show task tags on untimed rows and every work session. On phones show two tags and a button to reveal the rest. Selecting a tag opens Lists filtered by that tag. Hiding labels leaves search and filters unchanged.
- **Sidebar width.** On desktop, drag the right edge or use the arrow keys to resize the sidebar. Double-click to reset. Save the width locally per pairing. Keep space for the main pane when the window narrows and restore the chosen width when space permits. The phone drawer uses its own width and leaves space to tap outside.
- **Sidebar selections.** Close the overlay after a selection by default. With **Keep sidebar open after selections** enabled on this device, leave it open for views, lists, shortcuts and tags, including **Apply** and **Save as view** in a custom filter opened from the sidebar. Preserve focus and scroll where possible. On phones put the filter badges in the open sidebar’s header so the rows stay in place. Let the owner tap outside or use **×** to dismiss it. Keep the pinned sidebar, header actions and calendar date navigation unchanged.
- **Sidebar controls.** Keep Settings and the other footer controls fixed while the sidebar scrolls. In Calendar, start **Unscheduled** collapsed and remember its open state locally per pairing. Keep the count and **+** available when collapsed. Count open tasks without plans in the current view and list selection, leaving out those kept on their list. When only kept tasks remain, say how many. Render the first 10 in list order when expanded and another 10 with each **Show more** until all are accessible.
- **Keep on list.** Let a task or a whole list stay out of Calendar’s **Unscheduled** section without a plan. Change only that section and its count. Keep the task in Lists, including its **Unscheduled** shortcut, search, saved views and overdue counts, and let it be scheduled freely. Offer the task action in **⋯**, the command palette and under **More options** in the editor, and the list setting in **Edit list**. Offer the action only where it has an effect. Show **Kept on list** in place of **Unscheduled** on the row. Moving a task never changes its own setting.
- **Move to top and bottom.** Put these actions just above **Move to list** in the task menu. Use the same visible rows as dragging in a manually ordered list, the same open or completed group in Day, or the clicked date’s Day list in Calendar. Hide both actions when there is no other row to move past. Disable the action for the end the task already occupies. Keep focus with the task and the scroll position in place. Confirm the move briefly and offer one Undo.
- **Sorting in Lists.** Put one sort button beside **Filter tasks** with manual order, due date, title, starred and created. Show a bar with the direction and a way back only while sorted. Never write positions, and refuse reordering by drag, keyboard or drop until manual order returns. Still allow a drag to another list. Break date and star ties by manual order and put missing dates last in both directions. Show unknown creation dates as unknown. Keep the sort for this visit to the list, including a reload, and open other lists in manual order.
- **Reveal a task.** In Lists, scroll a new or newly located task into view once. Give it a brief background tint unless reduced motion is enabled. Reserve the persistent stripe for keyboard focus.
- **Task filters.** Use the same **Open**, **Done**, **All** and **Filter tasks** controls below quick entry in Lists and Day. Start on Open and keep each tab’s filters independent. Match titles, notes, URLs, checklist steps, list names and tags. In Day, filter untimed entries by their own check or task completion. Under **On the calendar**, check each session independently. A finished session moves to **Done** even while its task stays open. A completed task or settled deadline still closes its rows. Keep appointments visible across status choices and apply text search to them. Keep the sidebar as the list browser on phones and desktop.
- **Quick entry.** Share one compact bar between Lists and Day. Enter or Add creates an unscheduled task in Lists. Day creates the task and its untimed entry for the displayed date in one undoable action. Prefer the selected list, then Inbox when eligible, then the first list in scope. Show the inline list selector only for multiple destinations. Apply the same defaults, tags and star as the full editor. Keep focus for the next title and preserve input on failure or tag picker dismissal. Queue submitted titles in order while a save is pending. Keep their original destinations across navigation. If a reply goes missing, keep Retry available in both Lists and Day until the task appears or the owner dismisses the retry. If a refused title has already left the field, offer to retry it or dismiss it before saving the rest. This queue lives only in the open workspace. Adding an unchanged draft again after a lost reply must not create a second task. Once a save is confirmed, the same title is a new task. In Lists, also keep the text and chosen list while another task is added, duplicated or located in the same list. Start empty in a different list, saved view or custom filter.
- **Several new tasks.** Pasting two or more lines into quick entry opens **Add several tasks** instead of joining them into one title. Search offers the same dialog in Lists and Day. Keep one editable line per task beside a numbered preview. Offer to remove bullets, checkboxes and numbering, treating numbers as markers only when every line has one. Follow the view’s list, tags, star, date and Add to top setting, and keep the typed order at either end. Add everything in one atomic change with one Undo. Keep the text through a failed save or a list renamed or deleted elsewhere, and ask before discarding edits. Leave an unrelated quick entry draft alone. Repeating a save whose reply was lost must not add the tasks twice. An unchanged draft retries the original request even if another device has changed the view defaults. **Retry** in an error notice finishes the entry, copy or group it saves, and leaves anything edited or opened since then as it is.
- **Select several tasks.** Start from **Select tasks** in a task’s menu, a long press, `X` or a modified click in Lists or the Day list. Show the selection controls only while selecting. The action bar floats over the desktop list and takes the place of the phone tabs. Offer **Add to day**, **Move**, **Tags** and **Complete** or **Reopen**. A selection belongs to one list or date and ends when that view changes. Never act on a selected task hidden by a filter, and show how many are hidden. Escape and Android Back close a review first, then end the selection.
- **Review a group.** Show the effect on each task before adding, moving or tagging, and let the owner leave tasks out. Completing or reopening applies directly unless a repeating deadline is involved. Then name each date it settles or reopens and the next deadline first. Leave out a task already completed for the date on screen. Save the group in one atomic change with one Undo. Keep the tasks in order with their existing plans, deadlines and reminders. On Day, also offer to remove the entry from the date on screen. If any task changes elsewhere, or the view stops showing it at midnight or after an edit to the view, save nothing and show the latest versions for another review without the hidden tasks. If a text search depends on a list or tag name, recheck the matching record’s revision when saving. The search text stays on the device. Follow a chosen list or tag through a rename, and create only a tag typed as new.
- **Adding in Lists and Day.** Show one floating **+** button on a phone. Let rows scroll behind the button all the way to the bottom navigation. Leave enough space at the end of the list to scroll the last row’s actions clear of the button. Keep notifications clear of it. On desktop, open the editor from **New task** at the right of the top toolbar. Keep the content headings free of duplicate add buttons. Place the edit pencil directly beside the list name. On Day, choose **Existing task** in the editor to select an open task in the current view. Omit tasks already on that Day list. Show an explanation if no tasks qualify. Keep the new task draft and the proposed placement for an existing task separate. Add the placement to the latest version of the selected task. Only new items need a tag choice in a view with several alternatives.
- **Outside clicks and taps.** Dismiss date and tag pickers, search, reminders, shortcuts and task menus when the press starts and ends outside the dialog. In **Planned work**, an outside tap or **×** closes the menu entirely. Escape and Android Back return to the task actions. Restore focus and consume the click. Keep editors and confirmation prompts open.
- **Resume.** Remember the active tab, selected list, tag, active saved view, dates, wide sidebar choice and the narrow and wide Calendar ranges locally per pairing. Reference lists, tags and views by ID. Each window restores its own place on reload, including its temporary Lists and Day filters and scroll position. Browsers retain their own Back history. A fresh window uses the last local selection except for custom filters, which stay in the originating window. Keep editors, transient panels and unsubmitted changes out of the saved location.
- **Day and agent agenda queries** show each timed session and suppress its task’s untimed row for that date only. Keep the Day list entry, its reminder and position until explicitly removed. Show its reminder on the first session. Unscheduling the final session reveals the untimed row again. Calendar retains both placements.
- **Calendar** has Day and Week views. Calendar’s standalone **Day list** shows open entries. They reserve no time. In **Both**, hide the upper entry while its task has a session on that date. Keep the entry, reminder and order intact. Keep finished time slots on the grid. Review completed tasks and routine dates through **Done** or **All** in Day. Show personal appointments and meetings alongside planned work, visually distinguishing a meeting from work on a task. Support creating directly on a date or time slot, dragging between days, and choosing a time without dragging.
- **Day** uses the selected date for new tasks, **Schedule** and removal. Show **On the calendar** only for dates and views with timed sessions or appointments. Leave 16 px between the sections when stacked. Opening Calendar from Day carries the date and filter into Calendar. A user can schedule a session and keep the untimed entry. **Add to Today** and **Remove from Today** in Lists always mean the current date. Keep **Today** as a shortcut in both Day and Calendar.
- Personal use only. Shared calendars, task assignments, Outlook and Google Calendar integration are outside the agreed scope.

### Task identity and time

| Concept | Required behavior |
| --- | --- |
| Task | One stable identity and one persistent home list. Edits and completion are visible everywhere that task appears. Only an explicit list move changes its home. |
| Day list entry | An ordered reference to a task on one or more repeating dates without reserving time. The Day tab and Calendar share this entry. Moving or removing this entry leaves other plans intact. |
| Work session | A scheduled time for exactly one task. A task can have any number of one-time or repeating sessions, including none. Each session has its own schedule and reminders. |
| Checklist | Ordered steps inside one task, each with its own identity, text and check mark. A step has no list, date, session, deadline or reminder. |
| Due date | Optional deadline on the task. A plan can exist without a deadline and vice versa. Set, change or clear the deadline explicitly in the task editor. Planning, deferring and removing a session never silently change it. |
| Repeating deadline | A rule on the due date of one task: daily, weekly, monthly, yearly or a number of days after completion. Completing the task moves the deadline and leaves the task open. It is separate from repeating work sessions. |
| Completion | One entry in a repeating task's history, with the deadline it settled and the actual date in Planner's zone. It has an identity so the owner can correct or remove it. |
| Appointment or meeting | An event with its own title, notes, schedule and reminders. Creating an event requires no task or completion checkbox. |

**Example.** The mockup’s **Launch brief** is one Atlas task, due Friday, January 15. Monday’s 12:45–2 PM session is finished. Wednesday’s 11:30 AM–1 PM and Thursday’s 2–3:30 PM sessions are planned. Finishing Monday’s session leaves the task open. Moving Thursday’s session changes neither Wednesday’s block nor Friday’s due date.

### Scheduling a task

**Estimated effort.** Under **Planned work**, give a task an optional estimate of 1 to 1,440 whole minutes. Offer 1, 5, 10, 15, 30 and 60 minutes and a custom value. Use it as the initial duration when scheduling work, including converting a Day entry to a timed block. Keep deliberate duration choices and saved sessions intact. Changing the estimate leaves deadlines, reminders and existing bookings alone. **Show estimates** in **Settings → This device** starts off and applies to Lists and Day together.

**Quick estimates.** The timer button in Lists and Day opens **Edit estimates** in place. Keep the visible tasks, order and date fixed during entry. Include the Day list and calendar sessions, excluding planning suggestions. Show appointments for context. Repeated sessions share one estimate and count once in the total. Start at the first missing estimate, otherwise the first task. Presets and **Clear** advance without opening a phone keyboard. Enter advances while typing and never saves on the last row. Save all changed estimates together with one Undo. Keep unrelated edits from other devices and ask before overwriting a changed estimate. Confirm before discarding unsaved edits.

**Start with the work.** A task title opens the editor. Keep daily actions on the row and occasional actions such as **Schedule** in the **⋯** menu. Scheduling opens the editor focused on the proposed session and can expand to full task details without losing edits. **Add session** proposes another time on the selected date. The calendar draws a block for each scheduled occurrence. Its title, notes, URL, tags and source list come from the task. Each occurrence has an identity so the owner can move, finish or remove just that occurrence. Removing the last session leaves the task, its deadline and any Day list entries intact.

**Start with a time.** Selecting a time in Calendar fills in a proposed time. Pick an existing task, create a task in a list, or enter an appointment. Save a new task and its first session together. Cancelling creates nothing. There is no inventory of empty blocks to create or assign. Events and task sessions share date, time, repeat and reminder controls.

**Allow overlaps.** Tasks and appointments can occupy part or all of the same interval, including identical start and end times. Show an inline overlap notice when creating, dragging, repeating or moving work, even if the other commitment is outside the current filter. An overlap alone never blocks saving or requires confirmation. Keep each item individually selectable and editable on desktop and phone. Offer a way to add another item at an occupied time. **Find free time** still looks for an opening across all commitments.

**Repeat an untimed entry.** A routine such as **Replace cat water** belongs on the Day list with an optional clock reminder. Repeat daily, weekly or monthly with an optional inclusive end date. Reorder a routine within one date without detaching it. Keep its repeat label, series controls and reminders. A date has its own check mark, visible by going back to that date. Checking or reopening it leaves the task, its deadline and other dates alone. A missed routine stays on its original day and never joins the missed queue. Lists keeps the whole-task check mark. Under **On the calendar**, the circle finishes just the selected session and checks the routine for that date in one undoable edit. Leave other sessions, deadlines and the parent task untouched. A checked routine alone cannot mark another session done. Reopening a session leaves the routine check intact. Keep **Finish this session** and **Complete task** available separately in the menu.

**Repeat a scheduled time.** One task can have a weekly session every Monday from 8 to 9 AM, a separate Wednesday series and an extra Friday afternoon session. Give each its own repeat rule and reminders. Finishing Monday’s work leaves the task open and the other sessions in place. A repeat schedules more time for the same task. It never duplicates the task or advances its deadline. Appointments can also repeat.

For a recurring schedule, offer **This occurrence**, **This and future occurrences** and **Entire series** when changing times or removing plans. Keep completed history. A change to one series leaves every other schedule intact. The [agent operations](design/mcp.md#shared-write-behavior) follow the same rules.

**Repeat a deadline.** Use this for one job that returns, such as a monthly bill or a filter to replace 90 days after the last change. Keep one task and its notes, and add each completion to a readable history. Fixed rules keep their intended day through short months and leap years. Completing late settles only the oldest deadline, so a fixed rule moves on by one date each time. The history and checklist progress stay. Offer to skip missed dates and never do it automatically. Undo restores the deadline that completion settled. Correcting an entry moves the deadline only if it was counted from that entry. Stopping the repeat keeps the deadline and the history. A Day list entry reads as done for a date that a completion covers, with the task still open for its next deadline.

**Acceptance check.** Add the Monday series and a one-time Friday session to an unscheduled task. Move just one Monday to Tuesday. Verify the following Monday and Friday are unchanged. Remove the series and Friday’s session. Find the original task in its list with the same notes and deadline. Open and cancel a new appointment in an empty slot and verify nothing was created.

### Quick task editor

**Retry and discard.** A save error follows the open dialog. Retry sends the original request and finishes the original form only if it is still open and unchanged. Keep later edits visible. After lost replies, Add repeats the same request for an unchanged draft. A revised draft can be added separately. Give that item, its plans and its steps fresh IDs. When an edit succeeds after Retry, continue later edits from the confirmed revision only. Preserve the stale edit warning if another device has changed the record. Discarding a draft withdraws its retry, including after a later sync. A request already sent may still succeed. Repeated Escape or Back must respect the discard prompt and leave an unsaved editor accessible.

Keep task capture simple. The one-line Add control still works. Opening an editor shows the title, list, due date and notes by default. **More options** reveals the other fields in place. Pin any of them to the quick editor and use **Customize** to reorder fields or reset the layout. Show a compact, selectable summary for populated fields that are tucked away.

**Add to top** starts unchecked and pinned for new tasks. Remember the choice per device, independently of editor layout. Include it in Settings and apply it to quick entry as well. In Lists, insert first in the chosen home list. For an untimed Day or Calendar addition, including **Add to Today**, insert first on the selected date while preserving the home list order. Keep timed entries chronological. Hiding the field under More options preserves its value. Existing custom layouts keep their pins.

Honor the **Planned work** pin when adding a task from Day, opening a Day list title or editing task details from the menu. Unpinning keeps the selected day, draft changes and reminders. Select the summary to reopen the relevant placement. Opening a specific schedule from Calendar or **Planned work** shows its controls directly. Appointments, scheduling a session and placing an existing task always show the fields needed for that action.

**Calendar actions.** Tap a saved block to edit it. Give work sessions the same completion circle as Day when space permits. Keep the drag grip on the right. Long-press the body of a block on touch screens for its menu. Scrolling and dragging cancel the hold. Keep **⋯** beside the grip on desktop and in the unchanged block editor everywhere. Right-click and keyboard menu shortcuts work on any block. Unscheduling a work session retains the task. Deleting the task always requires confirmation. Appointments have their own menu and no task commands. Preserve the selected occurrence for recurring changes.

**Duplicate a task.** Offer **Duplicate task** in the task and Calendar session menus and in search. Copy the title, notes, link, tags, star, **Keep on list** setting and checklist to a new open task in the same list, with the title ready to edit. Every step starts unchecked. Leave the copy unscheduled unless the owner chooses **Include schedule details**. That adds the deadline with its repeat and unfinished plans from today on with their reminders, after listing each one and marking those past the deadline. A repeating plan starts at its next open occurrence and skips later dates already completed. Give every copied record a new ID. Never copy completion or its history, finished sessions or past plans, and never change the original. Say so if the active view will hide the copy. Undo removes only the copy.

**Scheduling fields.** When editing a saved time block always show the date, start and duration. Pin Placement by default for work sessions. Offer separate pins for Repeat, session or appointment reminder, Find free time, additional sessions, deferral and Session finished. Use More options for hidden controls and clickable summaries for saved choices. Keep validation and overlap warnings visible. New schedules and untimed Day entries retain the full scheduling form.

**Preference scope.** Use the owner’s shared layout by default and allow an override on a device. Apply layout changes immediately, independently of saving the task. The mockup simulates shared, desktop and phone layouts within one browser. Open **Draft FAQ** and switch between desktop and phone layouts to try it. The standalone file remembers the layouts locally when storage is available. The Sedes preview resets on reload.

### Item links

Each task or appointment can have one HTTP or HTTPS URL shared by all its placements. Offer **URL** under **More options** and allow pinning it. Show a link icon beside the title only when there is a link. Open the link on request and keep the title for editing. Small calendar blocks can leave the link in the editor. Search the address along with notes.

**[Share to Planner on Android](docs/android.md#share-to-planner).** Open plain text or a link from another app as an editable, unscheduled task. Start in Inbox if available, otherwise the first list. Let the owner choose any list independently of the current screen and saved view. Prepopulate the title, first web link and remaining text without fetching content. Keep an open edit intact and present waiting shares in order. Only **Add** writes the task through the normal editor and Undo path. Preserve the previous screen and explain when the saved task falls outside its view.

**[Links already saved](docs/android.md#share-a-link-you-already-saved).** Keep the shared draft and show existing tasks with the same address above it. Include completed tasks and tasks outside the active view, and make every match reachable. Offer **Open**, **Add note** and **Add separate task**. Never merge, pick a match or contact the site automatically. Compare whole addresses, ignoring only spellings that name the same address. Appointments are not duplicates of a shared task. An added note keeps the task’s current text and every other field, including after a stale read or an offline edit. If the task no longer has the shared link, keep the draft and ask instead. An unfinished note stays in the draft until it is used or explicitly left out. Close the draft once the note is saved, unless the owner changed anything else in it. Agents get the same check and append through [`url` and `append_note`](docs/commands.md#add-to-an-existing-note).

### Task notes

Give each task one optional multiline **Notes** field. Opening the task from Lists, Day or any work session shows the same notes. The notes stay with the task when it moves lists or loses a placement. Include their full contents in search and authorized detail reads. No separate Notes collection is planned.

**Formatting.** Store the exact text as entered. Plain text works as written. Offer a formatted Markdown preview for headings, emphasis, lists, links and code. In task details, show the formatted note when reading and the original text when editing. Let the owner switch between **Edit** and **Preview** without losing changes. Keep the list compact with a note indicator. A bullet or checkbox in a note has no effect on task completion or scheduling. Use a [checklist](#task-checklists) for steps to check off.

### Task checklists

Give each task one optional, ordered **Checklist** for the steps inside it. Opening the task from Lists, Day or any work session shows the same steps. Appointments have none.

**Independent of the task.** Checking the last step leaves the task open. Completing or reopening a task leaves every step as it was, including when a repeating deadline advances. Steps never create, move or finish planned work. Deleting a task deletes its steps.

**Editing.** Checklist is an optional field in the task editor. Find it under **More options**, pin it or reorder it with **Customize**. Changes belong to the draft until **Save**.

- Type in the empty row at the end to add a step. **Enter** splits the text at the caret or opens the next row. Pasting several lines adds one step for each line. Long text wraps in full.
- Drag the grip to reorder. Tap it for **Move up**, **Move down**, **Move to top** and **Move to bottom**. Use Alt+↑ and Alt+↓ in the text, or ↑ and ↓ on the grip.
- ↑ and ↓ at the start and end of the text go to the next step. Backspace in an empty row removes it. Announce moves and removals, and keep focus on a neighboring step.
- Never save an empty row or count it in the progress. Clearing a saved step asks for text or removal before saving.
- Trim spaces around text typed in the editor. Leave the exact text of an untouched step alone when saving other changes.

**Checking off.** Show compact progress such as **3/7** on task rows in Lists and Day and on Calendar blocks with enough room. In Lists and Day, select it to open the steps. In Calendar, use **⋯ → Checklist**. Each check saves at once. Steps tapped while a save is running go together in the next one. Every save has one Undo, which reverses all the steps it changed. If a save fails, keep all unsaved choices, pause further saves and keep the panel open until the owner chooses **Try again** or **Discard changes**.

**Finding steps.** Search and **Filter tasks** match step text and return the task.

**Acceptance check.** Add seven steps to a task with a work session and check three. Verify **3/7** in Lists, Day and Calendar. Reorder a step by touch and by keyboard. Check the rest and verify the task and session are still open. Complete the task and verify the steps are unchanged. Undo a removal and verify the step returns to its place with the same ID. The HTML mockup predates checklists.

### Attention, deferral and reminders

Show overdue work prominently in Day and Calendar. Distinguish the following conditions with text as well as color. A task can have both an overdue deadline and a missed plan.

- **Overdue** means an incomplete task is past its deadline. **Confirm venue** is overdue even though it appears on today’s list.
- **Missed** means a planned session ended unfinished. **Check metrics** missed its 8–8:45 AM slot and has no overdue deadline. An untimed entry left on a past day is unfinished for that day.
- **Due** shows deadlines on the selected date, including fixed recurring dates. **Overdue** and **Missed** are available only on today’s date. Show nonempty sections above the Day list and on Calendar. In a multi-day calendar, show a count for each date and open one panel at a time. Give the compact headers a disclosure arrow, label and count. Remember the owner’s expanded sections on this device.
- A suggestion has no effect on the actual schedule. Hide tasks already on that date and show the deadline on the planned row. When the Open filter hides a completed routine, keep its outstanding deadline visible and exclude it from group adds. For past dates, show Due on the selected date without a drag grip or footer, and omit the count in multi-day Calendar. Show each candidate once. Prefer **Missed** for an overdue or due task with an unfinished plan, keep its deadline visible and show the most recent missed occurrence with older ones available individually. Exclude repeating Day work from missed counts.
- Match the row controls and metadata in Day. Drag into the Day list to choose an insertion position or into the grid to schedule a time. Keep suggestions in their computed order. Offer the same actions through the menu. Put **Add all** or **Move all** below the expanded rows. Add an untimed entry for a deadline, or move only the selected missed occurrence. Never move a future plan as a substitute. Warn before dropping session alerts. Save the section with one Undo.
- **Today** and **Tomorrow** put the selected work on the untimed Day list. Keep its existing Day clock, including a carried clock. Converting a missed session removes that occurrence's session alerts. Skip destinations where another plan already puts the task on the agenda. Leave both plans in place and offer editing.
- **More** offers Next Monday, Pick a date and scheduling. For a missed time block show the next free slot today, tomorrow at the same time and the original weekday next week. Change only that occurrence. For untimed work offer an explicit reminder today. Show concrete dates and times, omitting duplicate choices.
- **Plan multiple tasks** uses the same Day destinations and latest missed plan rule. Respect the list, active view and Add to top setting. Review the exact changes and affected deadlines before saving as one atomic batch with one Undo. Recheck the selected records and calendar day.
- Warn before planning beyond a deadline. Keep the deadline and due reminder independent. Moving the deadline requires an explicit edit. The same distinction applies to agents.

Support independent reminders for work sessions and deadlines, plus recurring reminders such as a monthly bill. Rescheduling a session should carry its relative reminder with it and leave the due reminder alone. The mockup also previews appointment alerts, timed reminders on untimed entries and a reminder overview. In **Everything → Pay power bill**, completing the example advances its next monthly due date. Use in-app reminders in the browser and [native local notifications on Android](#android-reminders). No external push service is required.

### Pause all notifications

Under **Settings → Reminders and notifications**, choose **Pause all** or **Resume**. Pausing silences in-app and device alerts for work sessions, events, deadlines, Day list entries and recurring reminders, including custom alerts. Keep every reminder, repeat rule, lead time and override intact. The calendar, reminder list and overdue indicators remain visible. Continue to allow scheduling and editing while alerts are paused.

**Recommended behavior.** Show a muted bell with a quick **Resume notifications** action. Remember the switch across restarts. When turned back on, deliver only upcoming alerts using the current schedule. Skip alerts whose trigger times passed during the pause.

**Acceptance check.** Pause before a meeting’s 8:55 reminder and resume at 8:58. Expect no catch-up alert. The 9:00 start alert still fires. Repeat across a restart, move a different meeting while paused and verify only its new time is used.

### Notifications for scheduled time

Offer a single preference for timed sessions and events so the owner can get an alert whenever something starts without configuring each item. Keep due reminders and reminders on untimed Day list entries independent.

**Proposed controls**

- Under **Default reminders for scheduled time**, choose **None**, **At start**, **5 minutes before**, **15 minutes before** or a custom lead time. Allow a heads-up and an at-start alert together. This timing preference is independent of [Pause all](#pause-all-notifications).
- On a task or event, choose **Use default**, **Off** or **Custom**. A particular session, series or occurrence can override its parent. The most specific choice replaces inherited timings. Show the effective times and where they came from.
- Apply changes to future alerts that inherit the setting, including existing schedules. Moving a session moves its relative alerts. Removing it cancels them. Filtering the calendar never silences reminders.
- When several items start together, the notification can group them, with each item named. Deliver a given occurrence’s alert only once per device and trigger time. Keep alerts for distinct items even when they coincide.

**Acceptance check.** Set the default to **At start**. Schedule a work session and a meeting at 9 AM. Set only the meeting to **5 minutes before** and **At start**. Expect the meeting at 8:55 and both items at 9. Mute one meeting occurrence and verify the work session, later meetings and any deadline reminder remain unchanged.

### Acting on an alert

An alert offers the next step for its kind with one tap. The same rules apply in the browser, on Android and to agents.

- A work session offers **Finish session** for that occurrence alone. A routine offers **Complete** for the date that rang. The current deadline or an ordinary Day list entry offers **Complete**, unless an older repeating deadline would leave that day open. An appointment has no completion. **Snooze 10 min** and **More…** are always available.
- **More…** adds 30 minutes, one hour, the start time, later today, tomorrow morning and any date and time. It also offers rescheduling and dismissal. Show the resulting time beside each choice.
- A snooze moves one alert. It leaves the session, repeats, other alerts and deadline unchanged. Rescheduling and completing are separate choices.
- Compare the alert with the current plan before saving. Check it in the same transaction as the save. A copy that was moved, handled or superseded changes nothing. A repeated tap saves once.
- On Android these choices save offline and sync later. Require an unlocked phone to mark work done on every supported version. Update or withdraw an open notification when its work changes.

**Acceptance check.** Let a repeating session ring on a phone in airplane mode. Finish it from the notification, reconnect and verify that only that occurrence ended. Snooze the next one to tomorrow morning, restart the phone and expect one alert at 9 AM in Planner's calendar zone. Move a session on the desktop while its notification is open and verify that the old button changes nothing.

### Context, tags and search

**List colors.** In **New list** and **Edit list**, offer a color picker, a hex field and **Automatic**. Automatic uses the list name to choose a marker from the current theme. A chosen color belongs to the list across renames, themes and devices. Apply it to list dots wherever they appear, keeping task, appointment and status styles independent. Save the name and color together with one Undo.

Switch quickly between a broad context such as **Work** and one project such as **Atlas**. Changing views changes what is visible. It must never copy or relocate anything. Optional tags are additional labels for cross-list filtering. Adding or removing `#design` must preserve the home list and every placement.

**Saved views and custom filters.** Choose one or more fixed lists, or **Everything except** to include current and future lists with explicit exclusions. Combine optional **All of**, **Any of**, **None of** tag groups and **Starred only**. Each nonempty group must match. A tag goes in at most one group. Keep references by ID across renames. Show the number of matches before saving, with the first few on request. Lists shows the matching tasks, Day and Calendar show the matching placements and events. Adding through the view selects an eligible home list, preselects required tags and asks which alternative to use when there are several. With no eligible list, offer to change the view or add a list first.

**Estimate filters.** In custom filters and saved views, **Estimate** starts at **Any**. Offer **Has estimate**, **No estimate**, **At most**, **At least**, **Exactly** and **Between**. Use inclusive limits of 1 to 1,440 whole minutes. Test the parent task on every placement. An active estimate condition excludes appointments and leaves completion status independent. A cleared estimate matches **No estimate** only. Keep the rule active when estimates change, including after **Edit estimates**. Filtering works even when **Show estimates** is off.

**Time slot.** In the same editor offer **Any**, **Has time slot** and **No time slot**. Lists count unfinished sessions on any date, including missed ones. Day and Calendar check each date separately. A task with both placements on a date belongs on the timed side only when filtering. Keep Missed available and use the original booking for each suggestion. Leave the three main screens free of new controls.

**View conditions.** Add **Due within** a number of days, **Overdue**, **No upcoming plan**, **Recurring** and **Untagged** to the same editor. Evaluate them on every read in the calendar zone, including across midnight and as a session ends. Store the condition and never its results. Match either deadline condition when both are on and require everything else. Deadline conditions and **No upcoming plan** cover open tasks only. Explain that in the editor. Use the same rules for Lists, Day, Calendar, planning suggestions, search, the phone replica and agent queries. Before creating an item the active view would hide, name the rule that hides it, including a star or tag removed from the draft. Save it anyway and never add a date, tag or plan to make it fit.

**Custom filter…** Open the sidebar editor with a copy of the active rules. From **Everything**, prefer the owner’s last custom rules in this window over a more recent agent request. Let the owner choose existing lists and tags. Require at least one eligible list. **Apply** changes only this window, with no plan write. **Reset** clears the draft and applying an empty draft selects **Everything**. **Save as view** asks for a name and creates a separate saved view. Follow list and tag IDs across renames. Drop deleted exclusions, keeping other rules. Clear an invalid or empty filter with a notice. Recheck time-sensitive conditions when saving group edits, just as for a saved view.

**One active view.** Put **Views** at the top of every sidebar with **Everything**, **Focus**, **Custom filter…** and the saved views. Selecting a view keeps the current screen and date. Highlight the selection, show its name or filter summary beside the navigation controls and let the owner clear it with **×** or **Everything**. Use the same filter on tasks and appointments. Apply it to task counts, tags, backlog, missed plans and overdue items. Keep date navigation, task status and text search separate. A view change stays in this window across tabs, Back and reloads. A rename keeps the selection by ID. Deleting the active view returns to Everything.

**Browsing.** Start on **All tasks** with no list filter. Under **My lists**, hide lists excluded by the active view’s list rules. Keep every included list selectable, including lists with zero matching items. Selecting a list narrows Lists, Day and Calendar together. Keep the selected list when the active view includes it and clear it when excluded or deleted. Follow list renames by ID. **All tasks** in Lists or **All lists** on the schedule clears the list filter. Starred, Unscheduled and tag shortcuts still open Lists and apply only there.

**Header.** On phones, use one sidebar button in the toolbar and show the active tab in the bottom navigation. Keep the sidebar highlights and header badges in sync. Show layers for a saved view and sliders for a custom filter. Give both an accent background. Tapping the custom summary reopens the editor. Show the list’s own dot and a neutral background for a list. Each **×** clears just its own filter. Saving a task never turns on its list as a filter. When a task moves outside the selected list, keep that filter and name it in the notice. With no filters, show neither badge. Preserve the controls for long or identical names and give both badges a shared row on narrow phones.

**Visibility.** Editing an item out of a view keeps the filter and explains where the item went. Global search and reminder links can open hidden items directly. Overlap checks, available time and reminder delivery always use the full schedule.

**Mockup.** Work combines Atlas and Operations. Atlas alone shows the same **Launch review** appointment, **Send mockups** Day list entry and **Launch brief** sessions. Operations’ **Team sync** drops out. Focus collects starred items. A saved view can combine lists and an optional tag. This borrows the reference model from Assistant’s Lists and Focus. Planner uses saved filters and lists for project switching.

**Global search** must be reachable from every main view using ⌘K, Ctrl+K or a touch control. Search scheduled and unscheduled tasks, lists, tags, Day list entries, work sessions, appointments and meetings across contexts. Distinguish a task result that opens its home list from a session result that jumps to its date and time. Support keyboard selection and direct navigation. The sample’s ranking, keywords and result groups are illustrative.

### Agent access to planning data

An agent with the full read-only preset can answer the same planning questions as the owner. It can discover and run built-in and saved views, read their settings and ordered results, search across contexts, combine filters such as tags and due dates, and retrieve complete records and their relationships. The agent does not need the owner to open a view first. Adding a new kind of planning data or a user-facing filter includes adding its agent read and query coverage.

Make common queries easy to express in one call. For example, an agent should be able to ask for open, unscheduled tasks tagged **design** in **Work**, or retrieve next week’s appointments, Day lists and work sessions together. Apply the same view rules to the UI, HTTP, CLI and MCP. Custom grants can narrow access. Device and credential administration stay separate.

Every MCP tool must publish **both input and output JSON Schemas** and return validated structured results. See [view and query requirements](design/mcp.md#views-search-and-queries) and [tool contracts](design/mcp.md#published-tool-contracts).

**Read selected tasks.** With explicit [Custom permission](docs/commands.md#read-selected-tasks), an agent can act on tasks selected in Lists or Day. Report the same visible rows as the selection bar, in order. Keep changes local until the owner leaves Planner or an agent asks. Keep a single report per pairing in server memory and withdraw it on return. A selected Day routine identifies just that occurrence. An agent can [move several Day entries](docs/commands.md#move-selected-day-entries) together. If any entry fails its checks, leave all dates unchanged.

**Show on my device.** The owner can [grant an agent permission to open one screen](design/mcp.md#show-a-view-on-connected-devices). Use `show_on_device` with the named pairing or the sole connected one. The agent can specify a saved view, apply a custom filter or open a task’s checklist for the owner to use. An empty checklist opens the task editor at **Checklist**. Ask which device when more than one is available. Navigate immediately when idle. Offer **Open** and **Dismiss** while the owner is busy or browsing the sidebar. **Open** can dismiss the sidebar. Protect drafts and selections. Keep browser history and the Android Back button. Looking up a view or refreshing data leaves navigation alone.

### Keyboard shortcuts

**Required from the first build.** Support the complete planning workflow by keyboard across Lists, Day and Calendar. Use ↑ and ↓ to move through lists and tasks. Make every menu, dialog and drag action accessible without a pointer. Show inline shortcut hints on desktop and omit them in the phone layout. Keep the searchable shortcut guide, hardware keyboard support and touch actions available in both layouts.

**Proposed defaults.** Keys act on the visibly focused item. Show only relevant actions in each menu. Offer the same commands by name through ⌘K / Ctrl+K so less frequent actions are available without memorizing a key.

| Key | Action |
| --- | --- |
| Tab / Shift+Tab | Move between controls and regions. Enter a long list at its focused row without tabbing through every row. |
| ↑ / ↓ · Home / End | Move to the previous, next, first or last row of the focused list, Day list, search results or menu. Moving focus alone changes no data. |
| `G` | Open **Go to** for Lists, Day, Calendar, a particular list or a saved view. |
| Enter | Open the focused list, task, session or event. In a menu, choose the highlighted action. |
| Space | On a task row, complete or reopen the task everywhere. On a session in Day or Calendar, match its circle. Finishing the session also checks a repeating Day entry for the same date. Keep ordinary button and checkbox behavior when a control has focus. |
| Shift+F10 · Menu key · `.` | Open the focused item’s actions, including moving to another list and managing planned work. Include **Move to top** and **Move to bottom** where manual ordering is available. Also allow Enter or Space on the visible menu button. |
| Esc | Close the innermost menu or dialog and return focus to its opener. Preserve unsaved-change prompts. |
| ⌘K / Ctrl+K · `/` | Search across Planner. Group available actions separately from item results. Use arrows and Enter to choose. |
| `N` | Create a task in the current list or choose a home list when needed. |
| `T` | Add the focused task to Today. Repeating the action leaves one entry. Removal stays explicit. |
| `S` | Open Schedule for a task or reschedule the selected session. |
| `D` | Open the placement editor for rescheduling. Keep the deadline separate. |
| `M` | Open the destination picker to move a task to another list. Keep its existing plans. |
| Alt+↑ / Alt+↓ | Move the focused task or Day list entry one position in a manually ordered list. Keep focus on it. |
| `X` | Select the focused task in Lists or the Day list, or remove it from the selection. While selecting, Space does the same. |
| Shift+↑ / Shift+↓ | Extend the selection from where it started. Shift+click selects the same kind of range. |
| ⌘A / Ctrl+A | While selecting, select every task shown. `T` then opens **Add to day** and `M` opens **Move**. Other single-task keys do nothing. |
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
| Back-to-back short sessions are hard to read | Automatically expand the occupied minutes to fit each block, with at least 44 pixels for the title and tap target. Keep ordinary hours at the chosen theme height. | Use the same scale for every date, the time ruler, current time, drag previews and drops. Keep the saved times unchanged with empty hours either shown or hidden. |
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
| Clients | Responsive browser UI and a native Android client with a bundled WebView interface and local SQLite storage. Android is the first native client. [Electron is a separate desktop follow-up](#electron-desktop-follow-up). |

### Offline planning and sync

A browser reads the server. The Android app reads its own SQLite copy every time, including when online. Choose phone-only use or pair for a shared plan. The APK contains the complete interface and the [same Rust planning rules](offline/src/lib.rs) used on the server. Only the native client contacts the selected server address. See [the reviewed design](design/android-offline.md) and [phone setup and recovery](docs/android.md).

- **Server addresses.** Pair once. Show **Home** and **Tailscale** together in one form. Require at least one address. **Check and save** verifies all new URLs for the same server before saving either field. Keep the active URL when the owner moves it between fields. In **Sync details**, [choose Home or Tailscale](docs/android.md#switch-between-home-and-tailscale) to start sync. Remember the selection on this phone for foreground and background use. Never switch on connection failure. Keep the same plan, drafts, reminders, pending changes and review decisions.
- **Save.** Preserve stable IDs and record revisions. Commit each command group, reminder inputs, Undo data and the pending action in one local transaction before publishing a result. Keep the last confirmed data and a working copy with pending edits. Store large records in chunks so a long note can survive process restart.
- **Updates.** A foreground event stream signals a new server sequence. Read coalesced changes since the last applied cursor, including deletions. Replace changed parent items with all of their plans. Bootstrapping a device or changing the record format requires a complete snapshot. Never advance the cursor from a save receipt alone.
- **Delivery.** Persist the exact request before sending it. Retry an uncertain transmission under the same operation ID. A definitive rejection allows a new attempt with updated guards. Recheck current authorization and identity on every attempt.
- **Differences.** Merge independent fields, placements and [checklist steps](design/android-offline.md#checklist-steps). Moving Thursday’s session on a phone and editing Monday’s on desktop can both succeed. If both devices move the same session to different times, show the original, phone and server proposals for review. Continue sending independent work.
- **Recovery.** A failed address check leaves local planning and reminders available. Lock the plan and pause reminders on verified revocation, a verified epoch change or rollback, or local key loss. Require local owner authentication to [keep a private copy](docs/android.md#keep-a-private-copy) from either a locked or a paired plan. Pairing that copy again requires an import review. Keep the pre-import copy until the owner explicitly removes it or discards the plan. A browser export contains only server-accepted work. A phone export includes its local changes.

### Android navigation

In the Android wrapper, Back first dismisses the top dialog or menu and respects the unsaved-edit prompt. If tasks are selected, the next Back ends the selection. Otherwise from Lists, Day or Calendar it opens the sidebar without changing the screen, date or filters. Back with the sidebar open returns control to Android to leave Planner. The bottom tabs switch screens directly and remember dates, filters and scroll positions. An explicit jump to scheduled work still opens that date and time. Browsers retain their native history.

Use Dispatch’s connection setup, shared web UI, keyboard and system insets, and retry or edit-connection flow as references. Its current Android HTTP settings permit loopback only for cleartext traffic. Planner must also allow its configured LAN HTTP server. Verify system appearance, native controls and Back behavior on Android during implementation.

### Android reminders

Android builds a rolling 30-day schedule from the working copy. Rebuild it after local saves and sync, clock or time zone changes, reboot and periodic maintenance. A delivery record for each plan, occurrence and effective time prevents normal retries from duplicating an alert. Check the global switch and current permissions before delivery. Tapping an alert opens the relevant local task or event. Its buttons follow [Acting on an alert](#acting-on-an-alert).

Keep **Background reminders** and **Background sync** independent. Reminders can continue without network access. While disconnected, the phone can only honor changes it knows about. In-app alerts can still appear when Android notification permission is denied. See [scheduling and phone replacement](docs/android.md#what-gets-scheduled).

**Acceptance check.** Schedule a session reminder and a separate due reminder. Move the session, refresh twice, close the screen and disconnect from the LAN. Verify one alert for the revised session and one for the unchanged deadline. Reconnect and verify a cancelled future occurrence no longer fires. Also test denied permissions and a device restart.

### Electron desktop follow-up

Evaluate an optional Electron desktop client after the planned workstream. Reuse Planner’s web UI and reminder occurrences. A proposed **Keep running in tray** option would let the desktop [main process show native notifications](https://www.electronjs.org/docs/latest/api/notification) after the window closes. Explicitly quitting would stop that delivery. Decide desktop platforms, startup behavior and how to avoid duplicate alerts across devices when planning this follow-up.

### Device pairing and LAN access

**Approved.** Serve the app over plain HTTP on the local network with configurable non-loopback binding. HTTPS is optional. Enroll each browser or Android client separately under the single owner. Keep device authority separate from agent credentials.

1. Generate a short-lived, single-use code on the server. Enter it on the connecting client. Consume it once and issue that client a named credential. Sedes’ five-minute code, attempt limits and rate limiting are useful starting points.
2. On later visits, reuse the client credential and check its current authority on the server. **Paired device credentials remain valid until individually revoked. There is no 90-day expiry.** Losing local credentials requires pairing again.
3. Let the owner list and revoke clients independently. Reject further use and close active connections for that client. Clearing local state alone does not revoke a server credential.

**Device access.** SQLite stores credential hashes. The browser uses an HttpOnly, SameSite cookie with origin and request checks. A [paired phone](docs/android.md) stores one long-lived credential protected by Android Keystore. Native code [verifies the selected address](design/android-offline.md#server-addresses) before sending that credential for sync or owner administration. Limit the listener to the intended network and configure its public origin when using DNS.

**Transport trade-off.** Pairing controls who gets a credential. Plain HTTP provides no encryption, reliable server identity or protection against modification in transit. Someone able to observe the traffic could read plans or reuse a captured credential until revoked. Someone able to alter traffic could change the web app or requests. This applies to enrollment, subsequent visits and networked agents. Use this mode on a trusted LAN. [MDN explains the protections provided by TLS](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Transport_Layer_Security).

## Implementation decisions

These are the implementation defaults where Kevin left a choice open.

- **Identity and organization.** A persistent list is a home for tasks and appointments. Saved views combine list selection, tag groups, conditions on deadlines, plans and tags, and an optional star requirement. A list and a saved view can share a name. Names are unique within each type after Unicode case folding and normalization. Both types reserve Everything, Focus, All tasks, Unscheduled and Starred. They retain stable IDs through renames. Events have notes and a schedule, with no completion state. The task editor and event editor preserve plain Markdown source and offer a preview.
- **Planning.** Unfinished entries stay on their original date at midnight. Day has its own date and view selectors. Closing a task keeps placements and suppresses reminders. Tasks with a repeating deadline advance one occurrence per completion and keep a history. A finished work session remains distinct from a finished task.
- **Checklists.** A step is a child of its task with a stable ID and its own revision, so clients can change different steps at the same time. Any step change also advances the task’s revision. Order is manual and new steps go last. A removed step’s ID is never reused, except by Undo. Importing a private plan keeps each step ID the shared plan isn’t using. A recovered copy, a copy saved from a sync difference and an ID already in use get new ones. All of these keep their check marks. A duplicated task gets new step IDs and starts with every step unchecked. Removing a step has its own agent permission.
- **Calendar.** Monday starts the week. A typical slot is one hour, adjusted near midnight. Edit duration in the form. Later today and free-time suggestions start with a 09:00–17:00 workday. Free-time queries can override these hours. Split work at midnight. Use the [calendar zone and recurrence rules](docs/time.md) for date-only deadlines, DST, repeats and detached occurrences. Android and the server calculate reminder times from the same rules. Background sync timing depends on Android scheduling.
- **List and view management.** Kevin explicitly requested that agents can create, rename and delete both lists and saved views. Each action has its own permission. Deleting a saved view keeps all records. A list must be empty, unused by saved views and not the last list. Move its tasks and meetings and update dependent views first.
- **Deletion and recovery.** Removing a placement preserves its source task. Deletion is permanent. A browser can undo its last reversible planning change if intervening edits permit it. There is no Trash or automatic restoration of an agent deletion. Use a [SQLite backup](docs/server.md#backup-and-restore) for point-in-time recovery. A restored database has a new epoch and requires fresh client pairing.
- **Appearance and settings.** System, Light or Dark, keyboard preference, layout overrides, Calendar display, empty-hour compression, list name, tag and estimate visibility, and row confirmations belong to this device. The calendar zone, shared editor layout, notifications, theme selection and saved themes follow the owner. Settings take effect immediately.
- **Access and updates.** [Pairing and operation](docs/server.md) and the [agent contract](design/mcp.md) specify client identities and grants. A change stream signals commits. Clients check their last applied cursor after a gap or refocus. Changes to an edited record cause a revision conflict and leave the local edit available. UI batches run the same named planning commands as HTTP, CLI and MCP inside one transaction.

### Optional activity history

The owner can inspect recent activity by device, action and time. It uses committed changes, omits notes, credentials and individual keystrokes, and adds no duplicate entry when a client retries. Agent and device administration and the owner activity screen stay separate from planning queries.

## Decisions still open

### Product questions to settle first

Revisit priorities, attachments, nested or scheduled subtasks, all-day or overnight events, drag resizing, working-hour preferences, per-item activity history, archive/Trash, portable export and list-specific agent restrictions if they become useful. The [deferred work](#deferred-work) section covers Electron and remote navigation.

## Reference implementations

Reviewed locally on 20 December 2026. These references do not require running the other applications.

| Checkout and revision | Relevant files |
| --- | --- |
| Pages `334e3cb03247` | Architecture, web dependencies and embedded UI |
| Assistant `a34199311e5c` | `packages/plugins/official/lists/web/index.ts` and `packages/web-client/src/controllers/listPanelController.ts` for Lists and Focus |
| Dispatch `f564865043cd` | `android/app/src/main/java/dev/agentdispatch/app/MainActivity.java`, `ConnectionSettings.java` and `android/app/src/main/res/xml/network_security_config.xml` |
| Sedes `c94c42d53692` | `src/cli/auth-cli.ts`, `src/server/authentication/`, `src/client/authentication/AuthenticationGate.tsx` and `docs/operator/operations.md` for pairing, revocation and separate Tool clients |
