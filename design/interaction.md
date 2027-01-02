# Planner interactions

[Product design](../DESIGN.md) · [User guide](../docs/guide.md) · [Keyboard shortcuts](#keyboard-shortcuts) · [Settings](#settings)

These are the interaction rules for the browser and the bundled Android interface. A task can appear in several places. Keep the same labels, keyboard actions and feedback wherever the action has the same effect. Where it differs, make the target clear before saving.

## Navigation

**Scheduling.** Keep the current tab, selected date, filters and scroll position when scheduling or moving work, including appointments and group changes. Leave **Unscheduled** open when a task gains a plan. Creating a new item for the displayed day still clears the Day filters to reveal it. **Show on calendar** and search results still open the selected placement.

**Resume.** Remember the active tab, selected list, tag, active saved view, dates, wide sidebar choice and the narrow and wide Calendar ranges locally per pairing. Reference lists, tags and views by ID. Each window restores its own place on reload, including its temporary Lists and Day filters and scroll position. A fresh window uses the last local selection except for custom filters, which stay in the originating window. Keep editors, transient panels and unsubmitted changes out of the saved location.

**Outside clicks and taps.** Dismiss searchable pickers, date and tag pickers, search, reminders, shortcuts and task menus when the press starts and ends outside the dialog. In **Planned work**, an outside tap or **×** closes the menu entirely. Escape and Android Back return to the task actions. Restore focus and consume the click. Keep editors and confirmation prompts open.

**Planned work.** After a removal, show the remaining entries in the same dialog. Close it when none remain. Each removal saves separately and Undo reverses the most recent one.

**Back during an action.** Dismiss the top dialog or menu first. Back ends a task selection or closes **Edit estimates**. Ask before discarding unsaved edits. Back never undoes a saved change.

**Browser Back.** Within Planner’s history, dismiss an open overlay sidebar before leaving the current screen. Otherwise restore the previous screen, list and dates. Keep the active view or custom filter during ordinary navigation. Going back across an [agent display request](../docs/commands.md#show-on-my-device) also restores the earlier view or filter.

**Android Back.** From Lists, Day or Calendar, open the sidebar without changing the screen, date or filters. With the sidebar open, close the overlay before handing the same Back press to Android to leave Planner. Keep a pinned sidebar visible on wide screens. The bottom tabs remember dates, filters and scroll positions. An explicit jump to scheduled work still opens that date and time.

### Sidebar

**Sidebar width.** On desktop, drag the right edge or use the arrow keys to resize the sidebar. Double-click to reset. Save the width locally per pairing. Keep space for the main pane when the window narrows and restore the chosen width when space permits. The phone drawer uses its own width and leaves space to tap outside.

**Sidebar selections.** Close the overlay after a selection by default. With **Keep sidebar open after selections** enabled on this device, leave it open for views, lists, shortcuts and tags, including **Apply** and **Save as view** in a custom filter opened from the sidebar. Preserve focus and scroll where possible. On phones put the filter badges in the open sidebar’s header so the rows stay in place. Let the owner tap outside or use **×** to dismiss it. Keep the pinned sidebar, header actions and calendar date navigation unchanged.

**Sidebar controls.** Keep Settings and the other footer controls fixed while the sidebar scrolls. In Calendar, start **Unscheduled** collapsed and remember its open state locally per pairing. Keep the count and **+** available when collapsed. Count open tasks without plans in the current view and list selection, leaving out those kept on their list. When only kept tasks remain, say how many. Render the first 10 in list order when expanded and another 10 with each **Show more** until all are accessible.

**Keep on list.** Let a task or a whole list stay out of Calendar’s **Unscheduled** section without a plan. Change only that section and its count. Keep the task in Lists, including its **Unscheduled** shortcut, saved views and overdue counts, and let it be scheduled freely. Leave search settings alone. Offer the task action in **⋯**, the command palette and under **More options** in the editor, and the list setting in **Edit list**. Offer the action only where it has an effect. Show **Kept on list** in place of **Unscheduled** on the row. Moving a task never changes its own setting.

## Lists and Day

**Task rows.** Give comparable tasks in Lists and Day the same spacing and height at each theme density on phones and desktop. Show the same filled star beside starred titles in Lists and Day, including every session and appointment in Day. Let content wrap and the schedule scroll into view. When the new task editor opens from either tab, focus the title so typing can start immediately.

**List names and tags.** In **Settings → This device**, turn on **Show list names** and **Show tags** by default. Each switch applies to both Lists and Day. Hide the source name when filtering to one list. Show task tags on untimed rows and every work session. On phones show two tags and a button to reveal the rest. Selecting a tag opens Lists filtered by that tag. Hiding labels leaves search and filters unchanged.

**Task filters.** Use the same **Open**, **Done**, **All** and **Filter tasks** controls below quick entry in Lists and Day. Start on Open and keep each tab’s filters independent. Match titles, notes, URLs, checklist steps, list names and tags. In Day, filter untimed entries by their own check or task completion. Under **On the calendar**, check each session independently. A finished session moves to **Done** even while its task stays open. A completed task or settled deadline still closes its rows. Keep appointments visible across status choices and apply text search to them. Keep the sidebar as the list browser on phones and desktop.

**Dates.** Keep **Today** available in both Day and Calendar. In Day, apply new tasks, Schedule and removal to the selected date. Show **On the calendar** only if a session or appointment matches. Leave 16 px between stacked sections. In Lists, **Add to Today** and **Remove from Today** always mean the current date.

### Ordering and focus

**Sorting in Lists.** Put one sort button beside **Filter tasks** with manual order, due date, title, starred and created. Show a bar with the direction and a way back only while sorted. Never write positions, and refuse reordering by drag, keyboard or drop until manual order returns. Still allow a drag to another list. Break date and star ties by manual order and put missing dates last in both directions. Show unknown creation dates as unknown. Keep the sort for this visit to the list, including a reload, and open other lists in manual order.

**Move to top and bottom.** Put these actions just above **Move to list** in the task menu. Use the same visible rows as dragging in a manually ordered list, the same open or completed group in Day, or the clicked date’s Day list in Calendar. Hide both actions when there is no other row to move past. Disable the action for the end the task already occupies. Keep focus with the task and the scroll position in place. Confirm the move briefly and offer one Undo.

**Reveal a task.** In Lists, scroll a new or newly located task into view once. Give it a brief background tint unless reduced motion is enabled. Reserve the persistent stripe for keyboard focus.

### Capture

**Adding in Lists and Day.** Show one floating **+** button on a phone. Let rows scroll behind the button all the way to the bottom navigation. Leave enough space at the end of the list to scroll the last row’s actions clear of the button. Keep notifications clear of it. On desktop, open the editor from **New task** at the right of the top toolbar. Keep the content headings free of duplicate add buttons. Place the edit pencil directly beside the list name. In Day, choose **Existing task** in the editor to select an open task in the current view. Omit tasks already on that Day list. Show an explanation if no tasks qualify. Keep the new task draft and the proposed placement for an existing task separate. Add the placement to the latest version of the selected task. Only new items need a tag choice in a view with several alternatives.

**Quick entry.** Enter or Add creates an unscheduled task in Lists. In Day it also creates a placement on the date shown, in the same undoable change. Prefer the selected list, then Inbox if eligible, then the first list in scope. Show the inline list selector only for multiple destinations. Apply the same defaults, tags and star as the full editor.

- Keep focus for another title and preserve the input on failure or tag picker dismissal. In Lists, preserve text and destination when adding, duplicating or locating a task in that list. Start empty in a different list, saved view or custom filter.
- Queue submissions in order in this workspace. Preserve their destinations across navigation. Offer Retry in both tabs after a lost reply until the task appears or the owner dismisses the retry. Resolve a refused submission before saving later titles.
- Resubmitting an unchanged draft after a lost reply uses the same request. After confirmation, entering that title again creates a new task.

**Several new tasks.** Pasting multiple lines opens **Add several tasks**. Search offers the same command in Lists and Day. Keep one editable line per task and a numbered preview. Offer to remove bullets, checkboxes and numbering. Recognize numbering only when every line has a marker.

Follow the view’s list, tags, star, date and Add to top setting. Keep the typed order at either end. Save the batch atomically with one Undo. Preserve the text after a failed save, rename or deletion of a list. Confirm before discarding. Leave any separate quick entry draft alone. After a lost reply an unchanged draft retries the original request even if view defaults have changed.

### Selection and review

**Select several tasks.** Start from **Select tasks** in a task’s menu, a long press, `X` or a modified click in Lists or the Day list. Show the selection controls only while selecting. The action bar floats over the desktop list and takes the place of the phone tabs. Offer **Add to day**, **Move**, **Tags** and **Complete** or **Reopen**. A selection belongs to one list or date and ends when that view changes. Never act on a selected task hidden by a filter, and show how many are hidden. Escape and Android Back close a review first, then end the selection.

**Review a group.** Show the effect on each task before adding, moving or tagging, and let the owner leave tasks out. Completing or reopening applies directly unless a repeating deadline is involved. Then name each date it settles or reopens and the next deadline first. Leave out a task already completed for the date on screen. Save the group in one atomic change with one Undo. Keep the tasks in order with their existing plans, deadlines and reminders. On Day, also offer to remove the entry from the date on screen. If any task changes elsewhere, or the view stops showing it at midnight or after an edit to the view, save nothing and show the latest versions for another review without the hidden tasks. If a text search depends on a list or tag name, recheck the matching record’s revision when saving. The search text stays on the device. Follow a chosen list or tag through a rename, and create only a tag typed as new.

### Searchable pickers

Use a searchable picker for list destinations, **Existing task**, **Calendar time zone** and **Tag for this view**. Start with the choices the action allows, in their usual order. Show each list’s color. Find tasks by title or home list and show both to distinguish similar entries. Accept tags with or without `#` and spaces for underscores in zone names. Save the listed zone identifier.

Open beside the field when there is room. Use a bottom sheet on phones and keep the search and choices above the keyboard. Let touch users browse before focusing search. Typing on a focused field starts a search. Show 50 results per page. Search across all pages. Highlight matches, show the current choice with a check and move through results with the arrow keys. Enter or a tap chooses once. Choosing the current value preserves the draft and any pending retry. **Clear task** removes the proposed placement.

Escape, Back or an outside tap closes just the picker and returns focus to the field. Searching and dismissing leave the value alone. Keep the form’s own Add, Move or Save action.

### Estimates

**Estimated effort.** Under **Planned work**, give a task an optional estimate of 1 to 1,440 whole minutes. Offer 1, 5, 10, 15, 30 and 60 minutes and a custom value. Use it as the initial duration when scheduling work, including converting a Day entry to a timed block. Keep deliberate duration choices and saved sessions intact. Changing the estimate leaves deadlines, reminders and existing bookings alone. **Show estimates** in **Settings → This device** starts off and applies to Lists and Day together.

**Quick estimates.** The timer button in Lists and Day opens **Edit estimates** in place. Keep the visible tasks, order and date fixed during entry. Include the Day list and calendar sessions, excluding planning suggestions. Show appointments for context. Give each task a Focus star to the left of its minutes. Toggling it saves immediately, leaves the active minutes field and keyboard alone, and survives discarding estimates. Keep the rows in place even in a filtered or sorted view. Repeated sessions share one live star and one estimate and count once in the total. Start at the first missing estimate, otherwise the first task. Presets and **Clear** advance without opening a phone keyboard. Enter advances while typing and never saves on the last row. Save all changed estimates together with one Undo. Keep unrelated edits from other devices and ask before overwriting a changed estimate. Confirm before discarding unsaved edits.

**Protect the draft.** Keep navigation, task actions, incoming display requests and Planner Undo from acting behind the editor. Preserve native text editing. On a phone, Previous and Next can move the highlight with the keyboard hidden. Clicking a row or a preset with a mouse keeps the next input ready for typing. A failed save keeps the draft. After a lost reply, retry the same request before allowing other edits.

## Task and schedule editors

Keep task capture simple. The one-line Add control still works. Opening an editor shows the title, list, due date and notes by default. **More options** reveals the other fields in place. Pin any of them to the quick editor and use **Customize** to reorder fields or reset the layout. Show a compact, selectable summary for populated fields that are tucked away.

**Item tags.** Show removable tags in the task and appointment editor. **Add tag** expands a searchable list of existing tags. On touch devices, wait for a tap in the search field before opening the keyboard. Keep the picker open between selections. Match names using the same rules as the catalog. Enter adds an existing or new name, or several comma-separated names, without submitting the editor. Save new tags, attachments and removals together with the item. Discarding the draft leaves the catalog unchanged. If a selected tag was renamed or deleted, ask the owner to remove it and choose again.

**Add to top** starts unchecked and pinned for new tasks. Remember the choice per device, independently of editor layout. Include it in Settings and apply it to quick entry as well. In Lists, insert first in the chosen home list. For an untimed Day or Calendar addition, including **Add to Today**, insert first on the selected date while preserving the home list order. Keep timed entries chronological. Hiding the field under More options preserves its value. Existing custom layouts keep their pins.

Honor the **Planned work** pin when adding a task from Day, opening a Day list title or editing task details from the menu. Unpinning keeps the selected day, draft changes and reminders. Select the summary to reopen the relevant placement. Opening a specific schedule from Calendar or **Planned work** shows its controls directly. Appointments, scheduling a session and placing an existing task always show the fields needed for that action.

**Scheduling fields.** When editing a saved time block always show the date, start and duration. Pin Placement by default for work sessions. Offer separate pins for Repeat, session or appointment reminder, Find free time, additional sessions, deferral and Session finished. Use More options for hidden controls and clickable summaries for saved choices. Keep validation and overlap warnings visible. New schedules and untimed Day entries retain the full scheduling form.

**Preference scope.** Use the shared layout by default and allow an override on a device. Apply layout changes immediately, independently of saving the task.

**Retry and discard.** A save error follows the open dialog. Retry sends the original request and finishes the original form only if it is still open and unchanged. Keep later edits visible. After lost replies, Add repeats the same request for an unchanged draft. A revised draft can be added separately. Give that item, its plans and its steps fresh IDs. When an edit succeeds after Retry, continue later edits from the confirmed revision only. Preserve the stale edit warning if another device has changed the record. Discarding a draft withdraws its retry, including after a later sync. A request already sent may still succeed. Repeated Escape or Back must respect the discard prompt and leave an unsaved editor accessible.

**Duplicate a task.** Offer **Duplicate task** in the task and Calendar session menus and in search. Copy the title, notes, link, tags, star, **Keep on list** setting and checklist to a new open task in the same list, with the title ready to edit. Every step starts unchecked. Leave the copy unscheduled unless the owner chooses **Include schedule details**. That adds the deadline with its repeat and unfinished plans from today on with their reminders, after listing each one and marking those past the deadline. A repeating plan starts at its next open occurrence and skips later dates already completed. Give every copied record a new ID. Never copy completion or its history, finished sessions or past plans, and never change the original. Say so if the active view will hide the copy. Undo removes only the copy.

### Checklists

**Editing.** Checklist is an optional field in the task editor. Find it under **More options**, pin it or reorder it with **Customize**. Changes belong to the draft until **Save**.

- Type in the empty row at the end to add a step. **Enter** splits the text at the caret or opens the next row. Pasting several lines adds one step for each line. Long text wraps in full.
- Drag the grip to reorder. Tap it for **Move up**, **Move down**, **Move to top** and **Move to bottom**. Use Alt+↑ and Alt+↓ in the text, or ↑ and ↓ on the grip.
- ↑ and ↓ at the start and end of the text go to the next step. Backspace in an empty row removes it. Announce moves and removals, and keep focus on a neighboring step.
- Never save an empty row or count it in the progress. Clearing a saved step asks for text or removal before saving.
- Trim spaces around text typed in the editor. Leave the exact text of an untouched step alone when saving other changes.

**Checking off.** Show compact progress such as **3/7** on task rows in Lists and Day and on Calendar blocks with enough room. In Lists and Day, select it to open the steps. In Calendar, open **Checklist** from the block menu. Each check saves at once. Steps tapped while a save is running go together in the next one. Every save has one Undo, which reverses all the steps it changed. If a save fails, keep all unsaved choices, pause further saves and keep the panel open until the owner chooses **Try again** or **Discard changes**.

## Calendar

**Calendar actions.** Tap a saved block to edit it. Give work sessions the same completion circle as Day when space permits. Keep the drag grip on the right. Long-press the body of a block on touch screens for its menu. Scrolling and dragging cancel the hold. Keep **⋯** beside the grip on desktop and in the block editor everywhere. Right-click and keyboard menu shortcuts work on any block. Unscheduling a work session retains the task. Deleting the task always requires confirmation. Appointments have their own menu and no task commands. Preserve the selected occurrence for recurring changes.

Dragging a Day list entry into a slot **moves** that placement. **Schedule → Add to Calendar** adds an independent block and preserves the Day list entry. Both leave the original task in its list. New devices start with **Both**. Following a link to a hidden placement can reveal both panes for this visit.

On phones in Calendar’s Day view, tap a date to switch days. Scroll either pane without changing the date. Use the week arrows to browse and **Today** to return to the current date.

The pane choice and empty-hour compression are independent per-device settings. The time scale also adjusts automatically for short sessions.

| Problem | Calendar control | What must remain possible |
| --- | --- | --- |
| A long Day list crowds the schedule | **Day list** and **Schedule** each use the full available space. **Both** grows the list to fit its contents up to half the available height, then scrolls the list independently. | Keep dates and Day/Week controls visible. Reorder by grip in Day list or Both. Drag tasks into time slots in Both. Holding near the grid edge scrolls time. |
| Back-to-back short sessions are hard to read | Automatically expand the occupied minutes to fit each block, with at least 44 pixels for the title and tap target. Keep ordinary hours at the chosen theme height. | Use the same scale for every date, the time ruler, current time, drag previews and drops. Keep the saved times unchanged with empty hours either shown or hidden. |
| Long gaps crowd the calendar | **Hide empty hours** compresses gaps of at least an hour across the displayed days, keeps week columns aligned and protects the current time. | Tap a gap to reveal it. Dragging temporarily opens the grid before calculating the drop time. Afterward, compress remaining gaps again. Collapsing the Day list never changes this setting. |

### Planning suggestions

- **Due** shows deadlines on the selected date, including fixed recurring dates. Show **Overdue** and **Missed** only on today’s date. Show nonempty sections above the Day list and on Calendar. In a multi-day calendar, show a count for each date and open one panel at a time. Give the compact headers a disclosure arrow, label and count. Remember the owner’s expanded sections on this device.
- A suggestion has no effect on the actual schedule. Hide tasks already on that date and show the deadline on the planned row. When the Open filter hides a completed routine, keep its outstanding deadline visible and exclude it from group adds. For past dates, show Due on the selected date without a drag grip or footer, and omit the count in multi-day Calendar. Show each candidate once. Prefer **Missed** for an overdue or due task with an unfinished plan, keep its deadline visible and show the most recent missed occurrence with older ones available individually. Exclude repeating Day work from missed counts.
- Match the row controls and metadata in Day. Drag into the Day list to choose an insertion position or into the grid to schedule a time. Keep suggestions in their computed order. Offer the same actions through the menu. Put **Add all** or **Move all** below the expanded rows. Add an untimed entry for a deadline, or move only the selected missed occurrence. Never move a future plan as a substitute. Warn before dropping session alerts. Save the section with one Undo.
- **Today** and **Tomorrow** put the selected work on the untimed Day list. Keep its existing Day clock, including a carried clock. Converting a missed session removes that occurrence's session alerts. Skip destinations where another plan already puts the task on the agenda. Leave both plans in place and offer editing.
- **More** offers Next Monday, Pick a date and scheduling. For a missed time block show the next free slot today, tomorrow at the same time and the original weekday next week. Change only that occurrence. For untimed work offer an explicit reminder today. Show concrete dates and times, omitting duplicate choices.
- **Plan multiple tasks** uses the same Day destinations and latest missed plan rule. Respect the list, active view and Add to top setting. Review the exact changes and affected deadlines before saving as one atomic batch with one Undo. Recheck the selected records and calendar day.
- Warn before planning beyond a deadline. Keep the deadline and due reminder independent. Moving the deadline requires an explicit edit. The same distinction applies to agents.

## Views and search

**One active view.** Put **Views** at the top of every sidebar with **Everything**, **Custom filter…** and the saved views. Selecting a view keeps the current screen and date. Highlight the selection, show its name or filter summary beside the navigation controls and let the owner clear it with **×** or **Everything**. Use the same filter on tasks and appointments. Apply it to task counts, tags, backlog, missed plans and overdue items. Keep date navigation, task status and text search separate. A view change stays in this window across tabs, Back and reloads. A rename keeps the selection by ID. Deleting the active view returns to Everything.

**Focus.** The header star and the switch above Views control one setting in this window. On phones, keep the star in the first row beside the sidebar button, even when badges wrap. Toggling in the drawer keeps it open. Focus shows only starred tasks and appointments across all tabs, counts and queues. New items start starred while it is on. Preserve the current view, list and quick-entry draft when toggling. An unstarred item leaves the results immediately.

**When opening a saved view.** Offer **Keep current setting** by default, **Turn on** and **Turn off**. Apply the choice when selecting or reselecting the view, including through search, Go to and creation. Renaming, editing, deleting or clearing a view, selecting Everything and applying a custom filter leave Focus alone. Restore the window’s switch on reload. An agent display sets its own value and Back restores the previous one.

**Browsing.** Start on **All tasks** with no list filter. Under **My lists**, hide lists excluded by the active view’s list rules. Keep every included list selectable, including lists with zero matching items. Selecting a list narrows Lists, Day and Calendar together. Keep the selected list when the active view includes it and clear it when excluded or deleted. Follow list renames by ID. **All tasks** in Lists or **All lists** on the schedule clears the list filter. Unscheduled and tag shortcuts still open Lists and apply only there.

**Header.** On phones, use one sidebar button in the toolbar and show the active tab in the bottom navigation. Keep the sidebar highlights and header badges in sync. Show layers for a saved view and sliders for a custom filter. Give both an accent background. Tapping the custom summary reopens the editor. Show the list’s own dot and a neutral background for a list. Each **×** clears just its own filter. Saving a task never turns on its list as a filter. When a task moves outside the selected list, keep that filter and name it in the notice. With no filters, show neither badge. Preserve the controls for long or identical names and give both badges a shared row on narrow phones.

**Visibility.** Editing an item out of a view keeps the filter and explains where the item went. Global search and reminder links can open items outside the active view directly. Overlap checks, available time and reminder delivery always use the full schedule.

**List colors.** In **New list** and **Edit list**, offer a color picker, a hex field and **Automatic**. Automatic uses the list name to choose a marker from the current theme. A chosen color belongs to the list across renames, themes and devices. Apply it to list dots wherever they appear, keeping task, appointment and status styles independent. Save the name and color together with one Undo.

### Editing filters

**Saved views and custom filters.** Choose one or more fixed lists, or **Everything except** to include current and future lists with explicit exclusions. Combine optional **All of**, **Any of**, **None of** tag groups. Each nonempty group must match. A tag goes in at most one group. Keep references by ID across renames. Show the number of matches before saving, with the first few on request. Lists shows the matching tasks, Day and Calendar show the matching placements and events. Adding through the view selects an eligible home list, preselects required tags and asks which alternative to use when there are several. With no eligible list, offer to change the view or add a list first.

**Custom filter…** Open the sidebar editor with a copy of the active rules. From **Everything**, prefer the owner’s last custom rules in this window over a more recent agent request. Let the owner choose existing lists and tags. Require at least one eligible list. **Apply** changes only this window, with no plan write. **Reset** clears the draft and applying an empty draft selects **Everything**. **Save as view** asks for a name and a Focus setting and creates a separate saved view. Follow list and tag IDs across renames. Drop deleted exclusions, keeping other rules. Clear an invalid or empty filter with a notice. Recheck time-sensitive conditions when saving group edits, just as for a saved view.

**Estimate filters.** In custom filters and saved views, **Estimate** starts at **Any**. Offer **Has estimate**, **No estimate**, **At most**, **At least**, **Exactly** and **Between**. Use inclusive limits of 1 to 1,440 whole minutes. Test the parent task on every placement. An active estimate condition excludes appointments and leaves completion status independent. A cleared estimate matches **No estimate** and drops out of numeric ranges. Keep the rule active when estimates change, including after **Edit estimates**. Filtering works even when **Show estimates** is off.

**Time slot.** In the same editor offer **Any**, **Has time slot** and **No time slot**. Lists count unfinished sessions on any date, including missed ones. Day and Calendar check each date separately. A task with both placements on a date belongs on the timed side only when filtering. Keep Missed available and use the original booking for each suggestion. Appointments count as timed. Keep this control in the filter editor.

**View conditions.** Add **Due within** a number of days, **Overdue**, **No upcoming plan**, **Recurring** and **Untagged** to the same editor. Evaluate them on every read in the calendar zone, including across midnight and as a session ends. Store the condition and never its results. Match either deadline condition when both are on and require everything else. Deadline conditions and **No upcoming plan** cover open tasks only. Explain that in the editor. Use the same rules for Lists, Day, Calendar, planning suggestions, search, the phone replica and agent queries. Before creating an item the active view would hide, name the rule that hides it, including a star or tag removed from the draft. Save it anyway and never add a date, tag or plan to make it fit.

### Global search

Make search accessible from every main view using ⌘K, Ctrl+K or a touch control. Search scheduled and unscheduled tasks, lists, tags, Day list entries, work sessions, appointments and meetings across contexts. Distinguish a task result that opens its home list from a session result that jumps to its date and time. Support keyboard selection and direct navigation.

Offer **Exclude items from global search by default** in **New list** and **Edit list**, off for new lists. Save and undo it with the other list fields. Follow list IDs across renames and use the current home list after a move. Omit task results including checklist matches, Day entries, sessions, appointments and reminder results before counting or paging. Keep list names, tags, views and commands available, including commands for a focused row.

When any current list is excluded, offer **Include excluded lists** even with no results. Toggling keeps the query and category, focuses the input and starts at the first match. Closing search clears the override. Leave list and Day filters, schedules, notification delivery and agent tools unchanged.

## Keyboard shortcuts

Support the planning workflow by keyboard across Lists, Day and Calendar. Make menus, dialogs and drag actions accessible without a pointer. Show shortcut hints on desktop. Keep the searchable shortcut guide, hardware keyboard support and touch actions available in both layouts.

Keys act on the visibly focused item. Keep the [shortcut guide](../web/src/preferences.tsx) and menu hints in step with these commands.

| Key | Action |
| --- | --- |
| Tab / Shift+Tab | Move between controls and regions. Enter a long list at its focused row without tabbing through every row. |
| ↑ / ↓ · Home / End | Move to the previous, next, first or last row of the focused list, Day list, search results or menu. Moving focus alone changes no data. |
| `G` | Open **Go to** for Lists, Day, Calendar, a particular list or a saved view. |
| Enter | Open the focused list, task, session or event. In a menu, choose the highlighted action. |
| Space | Match the focused row’s circle, including a routine’s check for one date. Finishing the session also checks a repeating Day entry for the same date. Keep ordinary button and checkbox behavior when a control has focus. |
| Shift+F10 · Menu key · `.` | Open the focused item’s actions, including moving to another list and managing planned work. Include **Move to top** and **Move to bottom** where manual ordering is available. Also allow Enter or Space on the visible menu button. |
| Esc | Close the innermost menu or dialog and return focus to its opener. Preserve unsaved-change prompts. |
| ⌘K / Ctrl+K · `/` | Search across Planner. Group available actions separately from item results. Use arrows and Enter to choose. |
| `N` | Create a task or appointment in the current context. |
| `T` | Add the focused task to Today. Repeating the action leaves one entry. Removal stays explicit. |
| `S` | Open Schedule for a task or reschedule the selected session. |
| `D` | Open the placement editor for rescheduling. Keep the deadline separate. |
| `M` | Open the destination picker to move a task to another list. Keep its existing plans. |
| Alt+Enter | Toggle Focus immediately in a minutes field in **Edit estimates**. |
| Alt+↑ / Alt+↓ | Move the focused task or Day list entry one position in a manually ordered list. Keep focus on it. |
| `X` | Select the focused task in Lists or the Day list, or remove it from the selection. While selecting, Space does the same. |
| Shift+↑ / Shift+↓ | Extend the selection from where it started. Shift+click selects the same kind of range. |
| ⌘A / Ctrl+A | While selecting, select every task shown. `T` then opens **Add to day** and `M` opens **Move**. Other single-task keys do nothing. |
| `A` | Add at an occupied time in Calendar. |
| Calendar arrows · Enter | In the time grid, move vertically through times and horizontally between days. Open a block or create at an empty slot. Make compressed hours reachable and expandable. |
| ⌘Z / Ctrl+Z | Undo the last reversible Planner action outside text editing. |
| `?` | Show the shortcut guide, highlighting commands available in the current view. |

**Focus and safety.** Keep focus visible and scroll the active item into view. If a completed task disappears from an Open filter, focus the next row, then the previous row if necessary, or the empty list’s add control. Announce the result. Holding a key must never repeatedly toggle completion. Let users disable single-character shortcuts. Preserve text entry, native editing shortcuts and input composition. Menus and dialogs handle their own keys without triggering actions behind them.

## Settings

Apply and remember each valid preference as the owner changes it. Settings has no page-wide Save, Apply or Cancel step. Closing the panel, pressing Escape or using Android Back leaves saved changes in place. Scheduling dialogs and other explicit actions such as **Add to Calendar** retain their own controls.

| Interaction | Behavior |
| --- | --- |
| Toggles, dropdowns and appearance choices | Apply immediately on selection. Moving focus through options alone changes nothing. |
| Text and numbers | Validate when editing finishes, such as on Enter or leaving the field. Keep the last valid setting if the new value is invalid. Explain the problem inline. |
| Sliders and color controls | Update the interface continuously. Save the final value at the end of the adjustment. |
| Corrections | Offer **Reset to default** per setting and section. Offer **Undo** for reversible changes that would be hard to reproduce manually. |
| Consequential actions | Confirm the specific action and its impact before revoking a device, deleting a theme or performing a similarly consequential operation. |

Keep the latest valid choice when changes happen quickly. If saving fails, indicate which change did not persist and offer a retry. Never report an unsaved change as saved. Clearly distinguish preferences for this device from those shared across the owner’s devices.

**Row confirmations.** Give each paired device independent switches for removing a Day list entry and unscheduling a work session. Start both on for Android and browsers with a coarse primary pointer, off otherwise. Resizing the window or rotating the phone leaves the choice alone. Use the in-app dialog for direct row actions in Lists and Day and Unschedule in a Calendar block’s menu. Identify the task, date, time if scheduled, affected reminders and list that keeps the task. Cancel and Back preserve the placement. Keep other menu, editor and command actions separate. A repeat uses just its occurrence picker. Always confirm deletion of a task.

### Theme support

Define the default theme centrally with CSS custom properties named for their purpose. Apply the same variables to desktop, phone, dialogs, menus and search. See the [appearance guide](../docs/appearance.md).

| Group | Keep independently adjustable |
| --- | --- |
| Typography | Font family, size, weight and line height for body text, headings, navigation, tasks, calendar entries and time labels. |
| Colors | Surfaces, text, borders, focus, selection, list markers, appointments, work sessions, current time, overdue, missed and completed states. Give each theme light and dark values. System chooses the palette that matches the device. |
| Layout | Spacing, corner radii, row density and calendar hour height. Keep touch targets usable. Use the rendered grid geometry for time labels, blocks and drag targets. |

### Theme builder

Select a theme in Appearance to apply and remember it. Show a side panel on desktop and a collapsible sheet on phones. Keep both palettes available for preview independently of the device’s System, Light or Dark preference.

- **Built-in themes.** The first actual customization creates and selects a named editable copy. Keep the original preset intact. Simply selecting a preset creates no copy.
- **Custom themes.** Let the owner name, rename and reuse themes. Expose the typography, light and dark colors and layout controls in [Theme support](#theme-support). Update the actual Planner shell and current view live, including the toolbar, sidebar and visible tasks or calendar blocks. Autosave valid edits to the selected custom theme. Preserve the active list, date, scroll position and unfinished task edits.
- **Recovery.** Make Undo, Reset and switching to a readable preset accessible even with poor color choices. Require confirmation to delete a custom theme.
