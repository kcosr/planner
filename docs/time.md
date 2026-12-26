# Dates, repeat rules and reminders

Planner uses one calendar time zone across clients. Pick a named zone such as `America/New_York`. Today changes at midnight in that zone. Deadlines and Day list entries are calendar dates. Changing the zone keeps local dates and scheduled wall-clock times and recalculates the instants used for upcoming alerts.

## Scheduling rules

**Day** starts on the current date. Tap the date to choose one from the month or enter it directly. The arrows step one day at a time. **Today** follows the current date again, including at midnight. A date you choose stays selected when you switch tabs or reload. Browser Back keeps the active view or custom filter during ordinary navigation. Going back across an [agent display request](commands.md#show-on-my-device) in the browser also restores the prior view.

Below quick entry in **Day** and **Lists**, choose **Open**, **Done** or **All**. Type in **Filter tasks** to narrow the results by title, notes, URL, checklist step, list or tag. In Day, the status applies to tasks in both sections. Appointments stay visible across status changes and the text filter searches them too. Quick entry returns to **Open** and clears the text filter so you can see the new task.

Planner remembers the last tab, list, tag, active saved view and dates in this browser or Android app. Calendar remembers its range separately for narrow and wide screens. Each window keeps separate filters for Lists and Day across reloads, along with the scroll position. A fresh window starts on **Open** with no filter text. Finish edits before reloading because open forms and unsaved input are temporary.

In **Day**, choose **New task** in the desktop toolbar or tap the floating **+** on a phone. Choose **Existing task** to add an open task from the current view. The picker skips tasks already on that date’s Day list. Choose **Everything** under **Views** and **All lists** under **My lists** to pick from anywhere. **Task** and **Existing task** each start on the date you’re viewing and keep their own changes while you switch between them. **Add** saves only the choice on screen.

A saved view or [custom filter](#custom-filters) applies to tasks, appointments and the schedule across all three tabs. Tap a name under **My lists** to narrow all three tabs to that list. Clear the colored-dot badge to see every matching list. Choose **Everything** to keep the selected list and clear the other rules. Use **⋯ → Show in** to open the source list. **×** removes just the Day list entry. In Lists, **Add to Today** always means the actual current date.

In the task editor, open **Planned work** under **More options** to set **Estimated effort**. Choose a preset or **Custom…** for 1 to 1,440 whole minutes. A 30-minute estimate gives a new session a 30-minute duration. You can change that duration for the session. Later estimate edits leave saved times alone. Choose **None** to clear the estimate. To see it on rows in Lists and Day, enable **Settings → This device → Show estimates**. It starts off.

Under **Settings → This device**, **Show list names** and **Show tags** start on. Each switch applies to Lists and Day on this device. Filtering to one list hides its name on every row. Day shows a task’s tags on its untimed row or on each work session. On a phone, tap **+N** to see tags beyond the first two. Tap a tag to open Lists filtered by that tag. You can still search by tag or list name when the labels are hidden.

For quick entry, type a title and press **Enter** or tap **Add**. In **Lists** the task starts unscheduled. In **Day** the same action also adds one untimed entry to the date on screen. One **Undo** reverses both changes. The field stays ready for the next title. If a save can’t be confirmed, the title stays in the field and adding it again won’t create a second task.

Quick entry and the new task editor use the selected list. If several lists qualify, they prefer **Inbox** and let you change the destination. Inbox is a regular list created on first setup. If you rename it, delete it or exclude it from a view, Planner uses the first eligible list in your list order. New tasks inherit required tags and stars from the saved view or custom filter. If several **Any of** tags qualify, choose one when prompted. Dismissing the tag picker keeps the title you typed. In **Lists**, so does adding, duplicating or finding another task in the same list. Changing lists, views or custom rules clears it.

On phones the round **+** stays visible while you scroll. Use it for extra details, appointments or existing tasks.

Tap the task title to edit it. For a new timed session, choose **⋯ → Schedule** or press **S** on an untimed task. Check the suggested time or use **Find free time**. **Edit task details** expands the same form and keeps your changes. To book more time on the same day, tap a session title and choose **Add session**.

**On the calendar** appears only when the selected date and filter include a timed session or appointment. Day shows each session and hides the task’s untimed row for that date while keeping its position and reminder. The bell beside the first session shows the Day list reminder. **Unschedule** the last session to see the untimed row again. To remove only the untimed entry, open **⋯** on a session and choose **Remove from** the date. **Planned work** and Calendar still show every placement.

Under **Settings → This device → Confirmations**, choose separately whether to ask before removing a Day list entry or unscheduling a work session. Both switches start on in the Android app and on touch-first browsers, and off with a mouse or trackpad. Each paired device remembers its choices.

These prompts cover **×** on date and time chips in Lists, the **Remove** and **Unschedule** row actions in Day, and **Unschedule** in a Calendar block’s menu. Check the task, date, time and affected reminder before confirming. The task stays in its list and keeps its other plans. You can still remove individual plans from **Planned work**, the editor and the command palette. Repeating sessions and Day entries ask which occurrences to remove just once. Deleting a task always requires confirmation.

### Move a task to the top or bottom

Open a list such as **Inbox**, then choose **⋯ → Move to top** or **Move to bottom** on the task. With a filter on, the task moves just before the first match or just after the last one. The other tasks stay in their relative order. Use **Undo** to put the task back.

These actions appear in manual order when there’s another task to move past. To use them from **All tasks**, **Starred** or **Unscheduled**, first open the task’s own list.

### Sort Lists temporarily

In **Lists**, tap the arrows beside **Filter tasks** and choose an order. The bar below shows the current sort. Tap its name to reverse the direction, or **×** to return to **Manual order**.

- **Due date** starts with the earliest deadline. Tasks without a deadline come last in both directions.
- **Title** ignores letter case.
- **Starred** puts starred tasks first.
- **Created** starts with the newest and shows each task’s creation date in the Planner time zone. Planner recovers older creation dates from its change log when possible. Tasks marked **Created date unknown** come last in both directions.

Tasks with the same date or star keep your manual order. Sorting changes only what you see. It never saves new positions, so your order is intact when you return. Return to manual order to reorder tasks with the task menu, by dragging or with Alt + ↑/↓. You can still drag a task to another list. The sort lasts while you stay in the same list, including after switching tabs or reloading. Another list opens in its manual order.

### Keep tasks out of Unscheduled

Calendar’s **Unscheduled** section shows open tasks waiting for a plan. For a task that can stay on its list indefinitely, choose **⋯ → Keep on list** or check **Keep on list** in the task editor under **More options**. To cover a whole list, open it, tap the pencil and turn on **Keep tasks on this list**. New tasks in that list are covered too, so their menus leave out **Keep on list**.

This changes that Calendar section and its count only. **Lists → Unscheduled** still includes these tasks and labels them **Kept on list**. They also stay in their lists, search, saved views and overdue counts. You can plan them as usual, and their plans, deadlines and reminders appear everywhere. Moving a task out of a kept list ends the list’s effect. A task you kept individually stays kept wherever it goes.

### Custom filters

Choose **Views → Custom filter…** in the sidebar. To see just **Daily** and **Holiday Travel** without errands, choose **Selected lists**, select both lists and add the existing tag `#errands` to **None of**. To hide Work but include new lists automatically, use **Everything except** and select **Work**. Leave at least one list available.

**Apply** changes only this window. If you started with a saved view, its rules stay intact. Your selected list stays active if it still qualifies. Tap the filter summary in the header to edit the rules or **×** to clear them. From **Everything**, reopen **Custom filter…** to reuse your last rules in this window, even after an agent shows a different filter. **Reset** clears the form. Tap **Apply** with no rules to return to **Everything**.

Reloading this window restores only the active filter. A new browser window or a fresh start of the Android app leaves it behind. To reuse the rules across devices, choose **Save as view**, give the view a name and tap **Save view**. A filter follows lists and tags through renames. If an excluded list or tag is deleted, the other rules stay in effect. Planner clears an empty or invalid filter and tells you why.

### Saved view conditions

Custom filters and saved views use the same conditions. Planner checks them continuously as dates pass. Dates follow the Planner time zone and roll over at its midnight.

- **Time slot** starts at **Any**. In Lists, **Has time slot** includes unfinished sessions on any date, even after their end time. **No time slot** finds tasks with no unfinished session. In Day and Calendar each date stands alone. If you put a task on today's Day list and book it for tomorrow, it has no time slot today. A task with both placements on the same date appears on the timed side. Appointments count as timed.
- **Missed** uses the original booking. If yesterday's session is still unfinished and the task isn't already planned for today, you can find it in today's **Missed** section with **Has time slot**. Yesterday's unfinished one-time Day entries appear with **No time slot**.
- **Estimate** starts at **Any**. Choose **No estimate** to find tasks that need a time, then use **Edit estimates** in Lists or Day. Once you save, only tasks still missing an estimate remain. Choose **Has estimate** to see tasks with a time. For a specific number of minutes use **At most**, **At least**, **Exactly** or **Between**. Both ends of a range count. Each session uses its task’s estimate. Appointments appear only with **Any**.
- **Due within** matches deadlines from today through the chosen number of days. Enter 0 for today only. 7 reaches the same weekday next week. A deadline on a fixed repeat also matches by its next date after today. One that repeats after completion has only its current date.
- **Overdue** matches open tasks past their deadline. With **Due within** also selected, either deadline matches.
- **No upcoming plan** matches tasks with nothing planned from now on. That includes tasks whose plans are all past or finished. An untimed entry for today and a session in progress count as upcoming, unless completing a repeating task already settled that date. A session runs for its full number of minutes even when the clocks change.
- **Recurring** matches tasks and appointments with a repeating plan or deadline.
- **Untagged** matches items with no tags. It can’t be combined with **All of** or **Any of**.

Every other condition narrows the results. **Due within**, **Overdue** and **No upcoming plan** show open tasks only, so completed tasks and appointments stay out of those views. Calendar hides them too while such a view is active. Choose **Everything** to see the full schedule. Free-time checks and reminders always use everything.

If you add something the active view would hide, Planner says why before you save. For example, a new task has no deadline yet, so a **Due within** view hides it. The same goes for a star or tag you remove from the draft. The task is still saved in its list.

### Calendar actions and scheduling fields

Calendar automatically gives short sessions and appointments enough height to read and tap. The time ruler expands alongside them. On a single day, check the start labels on the left and the minute counts on short blocks. Week columns share the same scale. **Hide empty hours** still folds gaps. Dragging uses the times on the ruler, and your booked durations stay the same.

Tap a time block to edit it. On a phone, long-press the title for actions or drag the dotted grip to move the block. On desktop, choose **⋯**, right-click or press **Shift+F10**. You can also open the block and use **⋯** in the editor header before changing any fields.

- **Unschedule** removes that session and its reminders. **Delete task** asks before deleting the whole task, including all its sessions and Day entries. **Delete appointment** affects only the selected appointment. When removing repeating times, select the occurrence, this and future occurrences, or the entire series.
- **Next week** keeps the weekday and time, moving future blocks forward a week. For a missed session, choose **Reschedule** to see Day list and timed options. **Later today** finds an opening today for a work session.
- **Show in** opens a task’s list. For an appointment, it filters Calendar to the appointment’s source list.

Open **Customize → Scheduling fields** to choose which controls appear when editing a saved time block. **More options** reveals unpinned controls. Tap a summary to change just that setting, such as a weekly repeat or a reminder. Hiding a control keeps its value. Choose **Shared layout** or a device override. When creating a schedule, the full set of scheduling controls is available immediately.

In **Calendar**, choose **Day list** for just the tasks, **Schedule** for just the time grid, or **Both** to drag from one to the other. Calendar’s list shows only open entries. In **Both**, a task with a time slot on that date appears only on the grid. Remove its last slot and its open Day entry reappears in the original order. Choose **Day list** to see all open Day entries together. To review or reopen completed entries, use **Done** or **All** in the Day tab. Finished time slots stay on the time grid. In Both, the list grows as needed up to half the space below the controls. Scroll a longer list independently of the hours. On narrow screens, the double-chevron button controls **Hide empty hours**. Planner remembers the two choices separately on each device.

On phones in **Calendar → Day**, tap a date at the top to switch days. Use the arrows to change weeks or tap **Today** to return to the current date. Scrolling either pane keeps the selected date.

The **Calendar** link inside Day opens that date. On Android, the bottom Calendar tab returns to the date you last viewed there. Both routes keep the current list and active filter. The status and text filters stay in Day. Opening a placement from Lists or Day can temporarily show Both so you can see the destination. Your saved choice still applies when you return to Calendar.

- A Day list entry reserves no time. A task can appear on multiple dates, once per date, alongside any number of timed work sessions. A meeting or appointment uses its own scheduled times.
- Each date has its own manual order. New entries go to the end unless you choose **Add to top**. Use **⋯ → Move to top** or **Move to bottom**, drag the dotted grip or press Alt + ↑/↓. Reordering a day leaves other dates and the source list alone.
- **Day** moves a task within its open or completed group. **Calendar** uses the same order for visible open entries. The move applies to the date in the column you chose.
- The circle in Lists or beside a one-time Day entry completes the task and keeps its placements. Reopen it from **Done** in its list or on any planned date. For a repeating Day entry the circle checks only that date. A task with a [repeating deadline](#repeating-deadlines) stays open for its next date.
- In **Day → On the calendar** or on the **Calendar** grid, tap the circle or press **Space** on a session to finish that time slot. This also checks a repeating Day entry for the same date. The parent task and other sessions stay open. Use **Undo** to reverse the whole edit. Reopening the session alone leaves the routine checked.
- In the session menu, choose **Finish this session** to finish only the time slot or **Complete task** to complete the task itself. For a narrow block without room for a circle, use the menu or open the date in Day. Appointments have no completion circle.
- A block can end at midnight. Split overnight work across two dates. Planner permits overlapping commitments and treats two adjacent blocks as separate intervals. Free-time calculations include commitments outside the selected view.
- Timed blocks use their advertised number of elapsed minutes. A 60-minute session starting at 1:45 AM during a spring clock change can end at 3:45 AM. The server resolves a skipped 2:20 AM to 3:20 AM during a one-hour jump. For a repeated local time, the earlier instant wins. A recurring 9 AM meeting remains at 9 AM as clocks change.
- A session becomes missed when its end passes unfinished. An unfinished Day list entry remains on its original date. A deadline becomes overdue on the following calendar day if the task is still open. Moving an entry or block leaves its deadline alone.

## Repeat work without a time block

For **Replace cat water**, open the task, choose **Planned work → Day list**, pick the first date and set **Repeat on Day list** to daily. You can also choose weekly or monthly and set a last date. Set **Day list reminder** to 8 AM if you want a morning alert. Leave it empty if you only want the task on the list. An alert for this routine clears at midnight in Planner’s time zone. Snoozing into tomorrow carries it over and keeps it tied to the original date.

Drag **Replace cat water** above **Breakfast** today and it still says **Daily**. Day and Calendar remember the change for today alone. You can still edit the series from today’s row, and a snoozed reminder keeps its time.

To finish that date, check the circle in Day or Calendar or tap **Complete** on a reminder. Planner keeps that date as a separate **Routine** entry, even if you uncheck it. Tomorrow’s entry stays open. If you miss a date, that entry stays on its original day without adding to **Missed**. Visit the date and use **All** to see or change the check mark. In **Lists** the circle still acts on the whole task. To stop future dates without completing the task, remove the next entry and choose **This and future occurrences**.

For **Pay electricity bill**, use a [repeating deadline](#repeating-deadlines) when an unpaid bill should stay overdue. You can plan the work ahead of the deadline. Checking off a repeating Day entry leaves the deadline unchanged.

## Add or change several tasks

Paste two or more lines into quick entry in **Lists** or **Day** to open **Add several tasks**. Each line becomes one task and blank lines are skipped. **Remove bullets and numbering** starts on when Planner finds list markers. Numbers count as markers only if every line has one, so a title like “3. draft of the brief” stays whole in a mixed list. Edit the text and check the numbered preview before adding. **Ctrl+Enter** or **⌘Enter** adds the tasks from the text box.

The tasks follow the current view like quick entry, including its list, tags, star and the date on screen in Day. They keep the order you typed. With **Add to top** on, the group goes first in that order. If the save fails, the text stays in the dialog and trying again won’t add the tasks twice.

To change existing tasks together, start a selection in **Lists** or the **Day list**:

| Start with | Add or remove more |
| --- | --- |
| **⋯ → Select tasks**, or hold a task on a touchscreen | Tap other tasks |
| Ctrl or ⌘ click a task | Click for one, Shift+click for a range |
| **X** on a focused task | **X** or **Space** for one, **Shift+↑/↓** for a range, **Ctrl+A** or **⌘A** for every task shown |

- **Add to day** adds an untimed entry for the date you choose and leaves out tasks already planned or completed for it. In Day, **Remove from** the date on screen moves those entries. Timed sessions stay where they are.
- **Move** changes the home list. Tasks keep their order, plans and tags.
- **Tags** adds or removes the tags you change and leaves the rest alone. Type a name to find or create a tag.
- **Complete** or **Reopen** applies to the selected dates of repeating Day entries in Day and to whole tasks in Lists. If a selected task has a [repeating deadline](#repeating-deadlines), Planner first shows the date each completion settles and the next deadline. Tasks already completed for the date on screen stay as they are.

Uncheck a task in the review to leave it out. The group saves together with one **Undo**. If one of the tasks changes elsewhere or leaves the view before you save, nothing is saved. **Review latest** shows the current versions and leaves out tasks the view no longer shows. Tasks hidden by a filter stay selected but are never changed. Changing the list, date, view or custom filter ends the selection. So does **Escape** or Back.

## Duplicate a task

Choose **⋯ → Duplicate task** on a task or a Calendar session. The copy goes in the same list as a new open task with the same notes, link, tags, star, **Keep on list** setting and checklist. Every step starts unchecked. The copy follows your **Add to top** setting. The original stays as it is.

Choose **Include schedule details** to copy the deadline, its repeat and unfinished plans from today on, with their reminders. Planner lists each one first and marks any that fall after the deadline. If the calendar date changes before you save, review the dates again. A repeating session starts at its next open date and leaves out later dates you already completed. Copied sessions overlap the original until you move them. Completion history, finished sessions and past plans stay with the original.

## Reschedule missed work

Day and Calendar show expandable suggestions above the Day list. In **Week** or **5 days**, choose the count under today or a future date. Empty sections disappear. The current list and active filter apply throughout.

- **Due** shows tasks due on the selected date, including future dates of a fixed repeat. A task already planned for that date shows its deadline on the actual row. When **Open** hides a checked routine, its unpaid deadline stays visible. **Day entry complete** means the routine is done and the task still has its deadline.
- **Overdue** shows open tasks past their deadline, oldest first, on today’s screen only.
- **Missed** shows the latest unfinished session or one-time Day entry per task, on today’s screen only. Expand **older plans** to choose a different date. When the task is also due or overdue, its deadline appears here.

Drag into the Day list or the Calendar grid, or use **⋯** on the task. Past dates show deadlines for reference. The action below the expanded rows adds eligible tasks with deadlines in that section to the Day list or moves the displayed missed occurrences there. Earlier and future plans stay in place. On a **Missed** row, use **Schedule** or press **S** to give the missed entry a time or move the missed session to a new slot. Check the prompt before dropping session alerts or planning beyond a deadline. One **Undo** reverses the group.

Choose **⋯ → Reschedule…** for more dates and times.

- **Today** and **Tomorrow** move the selected plan to that Day list without reserving time. A missed session loses its session alerts. Planner keeps any original Day reminder. If the task has no missed plan, Planner adds an untimed entry and leaves future sessions alone.
- **Already planned** means another entry or session puts the task on that date. Both plans stay in place. Tap the title to edit, finish or remove the old plan.
- **Already completed** means an earlier completion covers that date. Another Day entry would appear under Done and its reminder would be silent. Choose a different day or schedule a timed session.
- **More** offers **Next Monday** and **Pick a date**. For a missed session, choose **Later today** to use the next opening between 9 AM and 5 PM, or choose the original time tomorrow or on the same weekday next week. Check the suggested date and time first. These shortcuts keep the duration and change just that occurrence. **Schedule…** opens the editor for a custom time.
- For untimed work, **Remind me today** puts it on today's Day list and sets the displayed reminder for two hours from now, up to 11:59 PM. The ordinary Day shortcuts never set a new reminder.

For a different date or a subset, use **Plan multiple tasks** beside the action at the bottom of an expanded section today, select a Day list date and check the tasks you want. The checklist follows the active view and list. Check which plans and reminders will change. Tasks already planned or completed for the chosen date are skipped. Planner keeps the checklist order and places the group first if **Add to top** is on. One **Undo** reverses the group.

Deadlines and due reminders stay unchanged. An overdue task remains flagged until you complete it or change its deadline. On Android you can reschedule offline and review any conflicting deadlines after reconnecting.

## Changing a repeat

A task can have several independent schedules. Each schedule can repeat daily, weekly or monthly. An end date includes that day. Identify one occurrence by the plan ID and its calendar date.

| Choice | Effect |
| --- | --- |
| This occurrence | Skip just that date in the series. For an edit or completion, keep the changed block as its own plan. |
| This and future occurrences | End the original series immediately before that date. For an edit, start the revised schedule as a new series. |
| Entire series | Change the series from its first occurrence. Previously detached edits and finished occurrences remain independent. |

When converting a repeating Day entry into a time block after its original start date, choose **This occurrence** or **This and future occurrences**. Earlier dates stay untimed, so unchecked entries on those dates stay out of **Missed**.

When changing the repeat frequency, a skipped date that belongs to the revised series stays skipped. A moved or completed occurrence therefore keeps its own history.

Monthly schedules remember their original day. January 31 is followed by February 28 or 29, then March 31. Moving a monthly series to a new date sets a new anchor. Changing just the time at the February occurrence keeps the old anchor.

## Repeating deadlines

Use a repeating deadline for one job that comes back, such as a bill or a filter change. Set **Due date**, then choose **Repeat**. It stays one task with the same notes, tags and list. Completing it records the date you did the work and moves the deadline on.

| Repeat | Next deadline |
| --- | --- |
| Daily, Weekly | The next day, or the same weekday a week later |
| Monthly, Yearly | The same intended day. Shorter months use their last day, so January 31 is followed by February 28 or 29, then March 31. February 29 falls on February 28 between leap years. |
| Days after completion | That many days after the date you actually finished |

A yearly deadline uses a day that exists in its month. Moving a January 31 yearly deadline to February 28 sets it to February 28. Choose February 29 to follow leap years. Saved yearly rules that were clipped to a month's end keep their schedule. Planner reads a February 30 or 31 rule as February 29, and an April, June, September or November 31 rule as the 30th.

Fixed dates follow the calendar however late you finish. Each completion settles one date, so a late one never skips a deadline. To catch up, choose **Skip to…** in the task or its **⋯** menu. This moves to the first date that is today or later. Skipping adds nothing to the history, and Planner never skips by itself.

**Completion history** in the task shows each completion with the deadline it settled. The dates use Planner's time zone. A phone keeps the date you finished even if it syncs days later. Completing leaves checked steps checked, so clear them yourself for the next round.

- **Undo completion** on the latest entry removes it and restores its deadline. A closed task stays closed. **Undo** in the message after completing does the same.
- **Change completion date** corrects a mistake. If the current deadline was counted from that completion, it moves too.
- **Remove from history** deletes one entry and leaves the deadline alone.

Edits in the form apply when you save. To stop, choose **Doesn’t repeat**. The current deadline and history stay. Moving the deadline to another date also moves its intended day or weekday.

A Day list entry reads as done once a completion covers its date, while later entries stay open. Entries before a deadline you still owe remain unfinished. Repeating work sessions are separate. Finishing one leaves the deadline alone, and completing the task leaves its sessions in place.

## Notifications

Select the default lead times for scheduled work and events. An item's custom setting replaces the default. A session or appointment time can override the item's setting. Choosing **Off** on a block silences the inherited alerts for that block. Lead times count elapsed minutes before the start, even if the alert falls on the previous date.

A Day list reminder uses a local clock. Keeping that reminder during conversion to a timed session preserves the original clock in addition to relative alerts. Two alerts at exactly the same instant for one occurrence are combined. A second commitment at the same time keeps its own alert.

A task's own deadline reminder fires on the due date or the previous date, at 9 AM by default. Change the deadline reminder clock independently of timed sessions. Daily, weekly, monthly and yearly deadlines generate reminders for their upcoming dates. A deadline that repeats after completion has one for its current date. Completing an occurrence cancels its deadline reminder and any Day list reminder for a date it settled. Finished sessions and completed tasks have no pending alerts.

**Pause all** leaves the schedule available to inspect. Clients check the delivery switch before posting alerts. On resume, only future alerts are eligible. A disconnected device can continue to use its last known settings until it reconnects.

A browser timer or Android alarm can run late when a device sleeps. Both clients deliver pending alerts up to 30 minutes after the trigger. Older triggers expire quietly. This grace period only covers a schedule already loaded by a client. Opening a fresh browser tab fetches upcoming alerts.

### Snoozing

A browser alert offers **Finish session** or **Complete** where it applies, **Snooze 10 min** and **More…** for every other choice. You can also move an upcoming alert before it rings. Open the bell and choose **Snooze or change** beside it. If another device dismisses or snoozes the alert before your choice is saved, Planner changes nothing and says that the reminder changed. See [Android notifications](android.md#act-on-a-notification) for the phone.

Snooze an alert for 10 minutes, 30 minutes or one hour, or choose one of these times when it applies:

| Choice | Time |
| --- | --- |
| When it starts | The start of the session or appointment, if you have no other alert then |
| Later today | About three hours from now on the half hour, between 9 AM and 9 PM. Hidden when that is less than 90 minutes away. |
| Tomorrow morning | 9 AM on the next day |
| Pick a date and time | Any later time. Starts an hour from now, or an hour after an alert that hasn’t rung yet, rounded up to the next half hour. |

Planner uses its calendar zone for these times, even on a device set to another zone. The minute choices count elapsed time across a clock change. If a chosen local time is skipped by a clock change, the reminder moves forward by the skipped amount. If it occurs twice, the reminder uses the first. A snooze never moves the session, its repeats or the deadline.

A notification or card describes the alert at the moment it appeared. If that alert has since moved or been handled elsewhere, its buttons change nothing.

### Alert identity

Dismissing or snoozing one alert affects that trigger alone. A snooze can cross days. Moving or deleting the source invalidates obsolete triggers. The server generates a stable alert ID from the source item, placement, occurrence date and original trigger instant. Clients should treat it as an opaque ID. A snooze retains the ID, changes the delivery time and advances the revision for that trigger. Use the latest alert revision when snoozing again or dismissing.

### Reminder history and Undo

Planner keeps a dismissal for 30 days after the alert time. If you snoozed the alert, the 30 days start at the delayed time, even if you then dismissed it. The next planning change clears expired records. Pausing notifications leaves future snoozes and dismissals intact. Queries for older dates show the original schedule once that history expires.

If a change removes a trigger, Planner clears its snooze or dismissal in the same transaction. This includes completing a task, skipping an occurrence and changing the reminder's time or time zone. Unrelated reminders stay in place. Undoing the edit restores the unexpired actions for triggers that exist again, preserving any newer action. Retrying a committed request with the same operation ID returns its original receipt and leaves the current reminder schedule alone.
