# Changelog

Changes since the first Planner builds are grouped here. See the [release guide](docs/release.md) for how versions are assigned.

## [Unreleased]

### Upgrade notes

- [Back up the plan and update the server](docs/server.md), then reload browser tabs and install the matching [Android APK](docs/android.md). The upgrade converts saved views and Undo to storage format 13. Sync requires protocol 10 and device display requires version 6.
- Agents should replace `view: "Focus"` with `starred: true` in queries or top-level `focus: true` in `show_on_device`. Send `focus_on_open` with `update_view`. See [saved views](docs/commands.md#manage-lists-and-saved-views).

### Added

- In **New list** or **Edit list**, choose **Exclude items from global search by default**. **Include excluded lists** brings them back for one search. Browsing and agent searches stay the same. [#25](https://github.com/kcosr/planner/pull/25)
- Toggle **Focus** to see only starred tasks and appointments in any view or list. Saved views can turn Focus on, turn it off or keep your current setting when selected. Existing starred-only views turn it on. [#24](https://github.com/kcosr/planner/pull/24)

- Search list destinations, calendar time zones and batch tags. Find an existing task by title or home list in one picker when planning a day or booking a session. [#20](https://github.com/kcosr/planner/pull/20)
- Star or unstar tasks while editing estimates in Lists and Day. Focus changes save immediately and survive discarding the minutes. [#19](https://github.com/kcosr/planner/pull/19)
- Pick existing tags or enter new ones while editing a task or appointment. Select several at once and save them with the item. New tags keep the capitalization you type. [#18](https://github.com/kcosr/planner/pull/18)

### Fixed

- Remove several entries from **Planned work** without reopening the dialog. It closes when the last entry is removed. [#23](https://github.com/kcosr/planner/pull/23)
- Scheduling or moving work keeps the current tab, date and filters, including when planning several tasks or working through Unscheduled. [#22](https://github.com/kcosr/planner/pull/22)
- On Android, leaving Planner with Back closes the sidebar overlay so it stays out of the way when you return. [#21](https://github.com/kcosr/planner/pull/21)

## [0.4.0] - 2026-12-27

### Upgrade notes

- [Back up the plan and update the server](docs/server.md) before reloading browser tabs or installing the matching [Android app](docs/android.md). Saved time-slot filters require sync protocol 8. Device display and selection sharing require display version 5. Older servers cannot read the new saved views. Keep the backup. [#14](https://github.com/kcosr/planner/pull/14)

### Added

- Organize tasks in Lists, plan a day and book work sessions alongside appointments. Use reminders, recurring deadlines, checklists and bulk actions. Review missed work and plan it again. [#1](https://github.com/kcosr/planner/pull/1) [#2](https://github.com/kcosr/planner/pull/2)
- Work offline on Android and switch between Home and Tailscale without pairing twice. [#4](https://github.com/kcosr/planner/pull/4) [#7](https://github.com/kcosr/planner/pull/7)
- Ask an authorized agent to open a view or checklist on a device, share a selection or move Day entries together. [#3](https://github.com/kcosr/planner/pull/3) [#9](https://github.com/kcosr/planner/pull/9) [#11](https://github.com/kcosr/planner/pull/11)
- Enter estimates for several tasks in Lists or Day and save them with one Undo. Filter by estimate, missing estimate or time slot in saved views, temporary filters and agent queries. [#6](https://github.com/kcosr/planner/pull/6) [#12](https://github.com/kcosr/planner/pull/12) [#14](https://github.com/kcosr/planner/pull/14)

### Changed

- Keep the sidebar open across selections on a device and move tasks to the top or bottom from their menu. [#10](https://github.com/kcosr/planner/pull/10) [#11](https://github.com/kcosr/planner/pull/11)
- Calendar expands short time slots for readability. Both shows booked tasks once. Checking a session also finishes its same-day routine and leaves other sessions open. [#14](https://github.com/kcosr/planner/pull/14)
- Track the server, web client, offline library and Android app under one product version. [#15](https://github.com/kcosr/planner/pull/15)
- Check Rust, web and Android dependencies for security advisories before releasing. Update Vite and the Android build tools. [#16](https://github.com/kcosr/planner/pull/16)

### Fixed

- The server now bundles SQLite 3.54.1 to fix [a memory disclosure when opening a mismatched database and write-ahead log](https://rustsec.org/advisories/RUSTSEC-2026-0459.html). Upgrades preserve pending Undo edits. [#16](https://github.com/kcosr/planner/pull/16)
- Scrolling a single day keeps the selected date. Switching screens through an agent keeps the active tab highlighted. [#5](https://github.com/kcosr/planner/pull/5) [#13](https://github.com/kcosr/planner/pull/13)
- Reordering a recurring Day entry preserves the series. [#8](https://github.com/kcosr/planner/pull/8)
