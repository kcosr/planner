# Planner for Android

Planner includes the interface and planning rules in the APK. Lists, Day, Calendar, search, editing, Undo and reminders work offline. The phone saves changes in its private SQLite database before showing a successful save. Devices, agents and shared activity require a connection to your Planner server.

## Start on this phone

- **Use on this phone** starts a private plan without a server. Choose a calendar time zone, such as `America/New_York`, then tap **Create plan**. Your Inbox starts empty. This is your only copy until you [export a backup](#backups) or connect to a server.
- **Connect to Planner** opens a shared plan. Complete the first download while you can reach the server. After that, reopening Planner works even in airplane mode.
- **Restore backup** opens an encrypted phone backup as a private plan.

To open **This phone**, go to **Settings → Encrypted backup and phone settings**. You can also open **Sync details** beside the bell and tap **Phone settings and encrypted backup**.

## Pair your phone

1. [Run Planner](../README.md#run-locally) on a machine the phone can reach. For one LAN address, use a command like `planner serve --listen 192.168.1.25:4180`. For two addresses, see [LAN and Tailscale](server.md#lan-and-tailscale). On the phone, `localhost` means the phone itself. For a DNS name or TLS reverse proxy, configure the server's `--origin` to match the address you enter.
2. Issue a code from **Devices and agents** on a paired device, or run `planner pair` with the same database path as the server. The first start of a new server also prints one. Each code works once for five minutes.
3. Choose **Connect to Planner**. Enter the origin including `http://` or `https://`, without a path, give the phone a recognizable name and enter the six digits. Tap **Pair and open Planner**.
4. Planner uses your device lock for recovery when available. If prompted, choose a recovery passphrase and keep it safe. If you choose **Skip recovery setup**, you cannot unlock this copy after revocation or [keep a private copy](#keep-a-private-copy) on this installation.
5. Wait for the plan to open. If the download was interrupted, reconnect and choose **Sync now**. Allow notifications if you want reminders while Planner is closed.

The WebView loads the installed interface. Native code handles the connection and keeps the device credential out of JavaScript. Use plain HTTP only on a trusted network. An observer can read plan data or copy credentials. For HTTPS, use a certificate the phone trusts. See the [server guide](server.md) for network setup.

**Update the server first**, then install the matching APK over the existing app. Keep your app data and pairing. Agent display requests and selection sharing require display version 6. Both sides need sync protocol 10 to share [global search exclusions](guide.md#work-through-a-list). Even with one saved address, the app checks the server before sending the phone’s credential or plan. Sync pauses until verification succeeds and the protocol versions match. You can keep working offline.

**Upgrading from the online-only app** also requires a complete first download. The phone can still deliver previously downloaded reminders while waiting for that first copy. Check both background switches in **This phone** after upgrading.

### Switch between Home and Tailscale

Tap the cloud beside the bell to open **Sync details**. With both addresses saved, tap **Home** or **Tailscale** to switch and sync immediately. The phone remembers your choice for foreground and background sync. It never switches on a failed connection. Turn on Tailscale separately when you need it.

Both addresses must reach the same running Planner server. Keep your existing pairing. For [two IP addresses](server.md#lan-and-tailscale), leave the server’s `--origin` or `PLANNER_ORIGIN` unset. Setting one hostname there makes that URL the only one Planner accepts.

1. Tap **Server addresses** in **Sync details** or **Settings → This phone**.
2. Enter your local network URL under **Home** and your Tailscale URL under **Tailscale**. Include `http://` or `https://` and any nonstandard port. Leave either field blank if you only need one. Clear a field to remove an address.
3. Tap **Check and save**. Only new URLs need to be reachable. If a check fails, both saved addresses stay unchanged.

If the addresses are reversed, correct both fields before tapping **Check and save**. The phone keeps using the same URL even if you move it to the other field. If you replace or remove the active URL, the phone syncs using its replacement or the remaining address. Your pairing, drafts, pending changes and reminders stay intact.

The MCP URL you can copy from **Devices and agents** follows your selection. Agents you already configured keep their own URLs.

### Bring a private plan into a shared plan

From **This phone**, tap **Connect to Planner** and pair. You can keep working locally while the import awaits review. **Cancel connection** keeps the private plan. If cancellation happens offline, revoke the unused registration from another device.

In **Review import**, check the server address, counts and reminder examples. For each conflicting list name, choose the existing list or rename the incoming one. For example, both plans may have an Inbox. Rename a saved view if another saved view has that name. A list and a saved view can share a name. Matching tag names usually share a tag. If a saved view uses the two tags in different filter groups, choose a distinct name for the incoming tag so the view keeps its meaning. A matching task title alone never combines tasks.

When recovering a previous copy, Planner skips identical items and includes new phone work. If the server was restored to an earlier point or the copy came from a different server history, compare the versions even for items that had already synced. The phone may have the newer copy. The preview counts include optional copies. Both groups below start unchecked.

- **Different versions** shows phone edits to tasks, appointments, lists, tags and saved views. Check the proposed copy names and any changes to names, colors, **Keep on list** or filters. Select the versions you want to import as separate copies. Existing server records stay unchanged.
- **Missing from the server** shows previously synced tasks, appointments, lists, tags and saved views that the server no longer has. Someone may have deleted them intentionally. Select only the records you want to restore as new copies. Planner also includes any lists and tags needed by imported items and saved views.

For example, if you changed the Inbox color on the phone, you can import **Inbox (phone)** with your color. Newly imported tasks from that list go into the copy. Leave it unchecked to place them in the server’s Inbox. Existing server tasks stay in their current lists. Imported items and saved views use your selected list and tag copies wherever they referred to the originals.

If a phone list keeps its tasks out of **Unscheduled** and you import it into a server list that doesn’t, the server list stays unchanged. Each imported task is kept on its list individually.

Check any snoozes or dismissals that cannot carry over. Local start times stay the same in the server's calendar zone, so the actual time on your phone may change.

Tap **Import into Planner** to queue the additions as one server transaction. Existing server items and shared settings stay in place. New lists keep their search setting. Items joined to an existing list follow that server list’s search setting. Imported items keep their creation dates. If the phone’s clock was ahead, a date still in the future becomes the time of the import. The phone keeps its editor layout, confirmations and **Add to top** preference. If the plan changes during review, reopen **Review import**. After submission, check **Sync details** for confirmation before removing either copy.

The phone stores a separate copy of your plan as it was just before import. It receives no edits and sends no reminders. In **This phone**, choose **Export original phone copy** to save it separately. Use **Remove original phone copy** only when you no longer need that copy. Planner keeps one original at a time, so export and remove a previous original before importing again.

## Sync and resolve differences

With Planner open, saving on a paired phone starts sync immediately. The server signals connected clients when something changes. Each client normally requests only changed and removed records since its last download. A changed task includes all its placements. Initial setup, a data format change or a repair can require a complete download. An interrupted download leaves the previous plan available.

Open **Sync details** to see the last successful sync, any error and the counts below. Choose **Sync now** to retry. A submitted change awaiting confirmation is safe to retry. Planner reuses its operation ID, so there is no need to re-enter the task.

| Status | What to do |
| --- | --- |
| **Pending** | Changes are saved on this phone. Reconnect to share them. |
| **Blocked** | Resolve the earlier difference this edit depends on. Unrelated changes can still sync. |
| **To review** | Open the item under **Resolve differences**. Compare **Original**, **This phone** and **Server**. |

For example, a title change on the phone and a notes change on the desktop can both survive. Checking different steps of one checklist also merges. Two different edits to the same notes need your decision, and so does a checklist step that one side changed and the other removed. If the step was removed elsewhere, **Use this phone** adds it back with your change and **Use server** leaves it removed. If you changed it more than once, **Use server** can bring up your next change to it. If you removed the step here, **Use this phone** deletes it with the change made elsewhere and **Use server** keeps the changed step. Choose **Use this phone**, **Use server**, **Edit a combined version** or **Save a copy** where offered. Read the action button before applying a deletion. If a group lost its original list, **Save a copy** lets you choose a new home for the whole group. Copies leave out any tags that no longer exist. **Decide later** keeps the difference for review. If the comparison changed, choose **Review latest versions**.

**Background sync** in **This phone** lets Android check the server while Planner is closed. Planner requests a check every 30 minutes and can request earlier work after an edit. Android decides when these jobs run. Turn it off to sync only while Planner is open. Opening the app and reconnecting in the foreground also trigger a check.

## Backups

| Where to export | What the file contains | How to restore |
| --- | --- | --- |
| Android **This phone → Export backup** | An encrypted `.planner` copy including locally saved work and reminder choices. Pairing credentials stay on the device. | On a phone with no active plan, choose **Restore backup**, select the file and enter its passphrase. |
| Browser **Settings → Server backup → Export Backup** | A sensitive, unencrypted `planner.sqlite` snapshot of changes the server has received. | Follow [Backup and restore](server.md#backup-and-restore) to restore into a new server database, then pair devices again. |

When exporting a phone backup, set and repeat a passphrase of at least 12 characters, then choose a destination in the Android file picker. Wait for **Backup saved**. Keep the file off the phone and store its passphrase separately. The backup passphrase is independent of the recovery method set up during pairing. Restored copies stay private until you explicitly connect and review an import.

Android backups are manual. The app excludes its private database from Android backup and device transfer. Check **Backup size limit on this phone**. Planner limits both export and restore to one fifth of the app's memory limit, which can differ between phones. If export reports that the plan is too large, keep the local copy. Sync all changes to a server and export a server snapshot. Before changing phones, sync pending work or export a backup and check that the replacement phone opens the expected plan.

## Connection problems and recovery

[Read selected tasks](commands.md#read-selected-tasks) lets an authorized agent use a selection after you switch to chat. Select tasks in Lists or Day, then switch apps. The phone sends task IDs when you leave, or when an agent asks while Planner is open. Returning to Planner withdraws the previous report once connected. If a warning says agents may see an earlier selection, reconnect, let sync finish and check the selection again. The phone never queues a selection for later upload.

[Show on my device](commands.md#show-on-my-device) works while the paired app is visible and connected. An agent with this separate permission can open a task, its checklist, Lists, Day or Calendar. If the checklist is empty, the editor opens at **Checklist**. If only checklist requests are unavailable or requests stop arriving after a server upgrade, install the matching APK. Older apps can’t receive requests from servers that support [custom filters](time.md#custom-filters). Finish any current edit before opening an offer. Dismissing an offer or switching addresses clears the offer and leaves the draft alone. Android Back keeps its usual behavior. Background sync never opens an old request.

- **Offline** leaves the local plan usable. Check the server, network and last successful sync. Before relying on changes made on another device, reconnect and check **Sync details**.
- If you see **Couldn’t verify this Planner server**, check the URL, the server’s [origin setting](server.md#lan-and-tailscale), server version, HTTPS certificate and both clocks. Tap **Sync now** or [change the address](#switch-between-home-and-tailscale). A failed check alone leaves your copy and local reminders available.
- If Planner asks for an update, [update the server first](#pair-your-phone), then the app. If the interface cannot open, update Android System WebView and choose **Reopen Planner**. Keep the local app data while troubleshooting.

### Keep a private copy

If the old server is gone or [a rebuild](server.md#rebuilding-the-server) requires a new pairing, check whether you can still open your plan.

- **Plan opens.** In **This phone**, choose **Stop syncing and keep a private copy**. Review pending changes and any uploads awaiting confirmation. A sent change may already be on the server. Confirm and verify your original device lock or recovery passphrase. If verification is unavailable, the pairing stays intact. Use **Export backup** to save your work.
- **Plan locked.** Planner pauses reminders and locks the plan if it verifies a revocation, a new database history or a rollback. Losing the phone credential can also lock the plan. Choose **Recover a private copy** and verify the original device lock or recovery passphrase. A new pairing code alone cannot unlock it.

Both actions keep your saved work and differences for review. They remove the phone’s credential and saved addresses, stop pending uploads and clear Undo. Revoke any remaining old registration from another paired device. Check the private plan, [export a backup](#backups) and [review an import](#bring-a-private-plan-into-a-shared-plan) when ready to reconnect.

**Unpair this phone** revokes the registration and **removes the local plan**, including unsynced changes and any original copy saved during import. Check the counts first. Use **Sync first** or export a backup before proceeding. If the server cannot confirm revocation, **Forget locally** removes the phone copy. Revoke the old registration from another paired device. **Delete local copy** permanently discards a locked copy.

## Share to Planner

In another app, share a web link or selected text and pick **Planner**. A private or previously downloaded plan is enough. Review **Add shared task**, choose a list, then tap **Add**. Cancel leaves your lists unchanged. **Undo** reverses the addition.

- Planner uses the supplied title, first useful line or website name. It puts the first HTTP or HTTPS link in **URL** and any extra text in **Notes**. You can edit the draft. Planner never fetches the page to prepare it.
- **List** defaults to Inbox, or the first list in your list order if Inbox was renamed or removed. The draft starts outside the current view with no date, star or tags. Use **More options** for tags, dates and reminders.
- If you already saved the link, the draft lists those tasks. See [Share a link you already saved](#share-a-link-you-already-saved).
- If another dialog is open, finish or cancel it to see the next draft. Until you tap **Add**, drafts and queued shares live in memory and can be lost when Android restarts the screen or closes the app.
- Share one plain-text selection or link at a time, up to 131,072 UTF-16 code units including the title. Planner can hold up to eight waiting shares. Photos and file attachments are unsupported.

### Share a link you already saved

Planner checks the shared link against every task on the phone, including completed tasks and tasks outside the current view. This works offline. If a task has the same link, choose what to do.

| Choice | Result |
| --- | --- |
| **Open** | Closes the draft and opens the saved task. A completed task has **Reopen task**. |
| **Add note** | Shows the shared text for you to edit, then adds it below the task’s current notes. Everything else stays the same, and a completed task stays completed. |
| **Add separate task** | Saves the draft as a new task with the same link. |

- Open tasks come first. If more than three match, tap **Show N more**, where N is the number left.
- The whole address must match, including anything after `?` or `#`. Capital letters in the site name make no difference. Planner never opens the page or combines tasks for you.
- **Back** in **Add note** returns to the draft and keeps your text under **Unfinished note**. Add it to any of the saved tasks, or tap **Use in new task**. Planner asks before you leave it behind. **Undo** removes a note you just added.
- The draft closes after **Add note**. If you changed anything else in it, such as adding checklist steps, it stays open so you can add it or cancel.
- If Planner cannot confirm that a note was saved, the text stays locked. Tap **Try again** or **Retry**. The note is never added twice.
- If the notes also changed on another device before the phone syncs, Planner keeps both. If the task was deleted or given another link there, the note waits in **Sync details** for you to decide.

## Back and notifications

To make several choices in the sidebar, turn on **Settings → This device → Keep sidebar open after selections**. Tap outside the sidebar or tap **×** to close it.

**Back** closes the current dialog or menu first and asks before discarding edits. While you’re selecting tasks, Back then ends the selection. From Lists, Day or Calendar, Back opens the sidebar. Press Back again to leave Planner. The sidebar closes first so your work is visible when you return. A pinned sidebar stays open on wide screens. From **This phone**, Back returns to Planner.

Use the bottom tabs to switch screens. Each tab remembers its place. The selected list and any saved view or custom filter apply across all three tabs. When updating from a version with separate list selections, choose a list again if you want to narrow the agenda. Tap **×** beside either filter to clear it while keeping the other.

### What gets scheduled

The phone calculates the next 30 days of alerts from its complete local plan. A future appointment can enter that window even during a long offline period. Planner recalculates after edits, sync, clock and time zone changes, app updates and reboot after unlock. With background reminders enabled, it also requests local maintenance every 12 hours. Check **Reminders scheduled through** in **This phone**.

- **Allow notifications** in Planner pauses or resumes delivery for the plan. Paired devices learn of the change when they sync. A disconnected phone may still alert for work that moved or was cancelled elsewhere.
- **This phone → Background reminders** controls this phone's alarms while Planner is closed. Turning it off keeps in-app reminders while Planner is open. **Background sync** is independent.
- A visible Planner screen shows alerts in the app. In the background, Android posts notifications when permitted. Tap one to open its task or appointment. Check **Android notification settings** and, on Android 12 or later, **Alarms and reminders permission** for precise timing.
- Planner arms the earliest pending time. The sync interval does not set alarm precision. Android can delay or suppress alerts under battery restrictions, after a force-stop or without exact alarm access. Relaunch after a force-stop. Planner delivers alerts up to 30 minutes late and skips older ones to avoid replaying a backlog.

### Act on a notification

A background notification has up to three buttons. They work offline and use the same rules as the editor.

| Alert | Buttons |
| --- | --- |
| Work session | **Finish session**, **Snooze 10 min**, **More…** |
| Day list entry or current deadline | **Complete**, **Snooze 10 min**, **More…** |
| Appointment | **Snooze 10 min**, **When it starts** if that is still ahead and silent, **More…** |

**Finish session** ends the occurrence that rang and leaves the task open. For a repeating Day entry, **Complete** checks just the date that rang. The next date stays open. For other reminders **Complete** completes the task or advances a repeating deadline to its next date. A one-time Day list alert leaves out **Complete** while an older repeating deadline would keep that day open. Use **More…** to see which date you are completing. To reverse either one, open Planner and tap **Undo**. A locked phone asks you to unlock it before it finishes or completes work. If you cancel, nothing changes and the notification stays. **Snooze 10 min** works without unlocking.

**More…** opens a small panel over the app you are using. Choose another [snooze time](time.md#snoozing), finish or complete the work, or dismiss the reminder. **Pick a date and time…** and **Reschedule…** open Planner for that alert. On deadline alerts, look for **Plan time for this…**. The times in an open panel stay current. A snooze never moves the session or its deadline.

- Swiping a notification away clears it from this phone only. **Dismiss reminder** also removes it from your other devices after a sync.
- A notification updates in place when you edit its title or time. **When it starts** goes away once the start passes. The notification disappears when the alert is handled, moved or paused, including on another device after this phone syncs.
- If you snooze offline and the phone wakes late, the alert still rings within the usual 30 minutes, even if a sync ran first. Dismissing the alert or snoozing it to a later time on another device takes its place. If another device snoozed it to an earlier time, this phone still rings once at the last time you chose here.
- Dismissing a snooze on this phone before syncing cancels it, even offline. If the snooze is already under review, resolve the difference in **Sync details** first, then dismiss the reminder.
- If you tap a button just as the alert changes, Planner saves nothing and says that the reminder changed.
- If Planner locks the phone’s copy or you replace its plan, Planner removes the notifications. Their buttons can no longer change anything.
- Alerts delivered before the first complete download only open Planner.

## Build and verify

Use Android SDK 36, NDK 29.0.14206865, JDK 21, the [repository Rust toolchain](../rust-toolchain.toml), [Node version](../.node-version) and npm. The minimum supported Android API is 29. Install the Android command-line tools and set `ANDROID_HOME`. From the repository root, install the matching NDK and Rust targets.

```sh
sdkmanager 'platforms;android-36' 'ndk;29.0.14206865'
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

Gradle builds the bundled web assets from the locked web dependencies and calls [scripts/build-offline](../scripts/build-offline) for the phone libraries and host JVM tests. The helper supports Linux and macOS. Cargo, npm and Gradle dependencies must already be cached for an offline build.

Run [the release suite](../README.md#verify-changes) with `scripts/verify --release`. To run just the Android build and tests against a freshly built service, use these commands.

```sh
scripts/build --release
cd android
./gradlew -PplannerBinary=../target/release/planner \
  :app:testDebugUnitTest :app:lintDebug :app:assembleDebug \
  :app:assembleRelease :app:assembleDebugAndroidTest
```

The debug APK is `android/app/build/outputs/apk/debug/app-debug.apk`. The release APK is unsigned. Keep signing keys outside the repository. Omit `-PplannerBinary=...` to skip live service tests. Those tests use a disposable server and SQLite database for pairing, offline edits, lost replies, conflict resolution, import and reminders.

Builds compile the instrumentation suite separately from running it. Use an unpaired debug installation on a disposable emulator for the device tests. Start with a new emulator that has no screen lock. One test sets the PIN `1111`, locks the screen, unlocks it and removes the PIN. It runs only with `plannerDisposableEmulator` set to `true` and is reported as skipped otherwise. It stops without changing anything on a physical phone or an emulator that already has a lock.

```sh
cd android
ANDROID_SERIAL=emulator-5554 ./gradlew :app:connectedDebugAndroidTest \
  -Pandroid.testInstrumentationRunnerArguments.plannerDisposableEmulator=true
```

To run the same tests from APKs that are already built, install both and start the runner directly.

```sh
adb -s emulator-5554 install -r app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5554 install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s emulator-5554 shell am instrument -w -e plannerDisposableEmulator true \
  dev.planner.app.debug.test/androidx.test.runner.AndroidJUnitRunner
```

If a run is interrupted while the PIN is set, discard that emulator.

On a physical test phone, also check an update over 0.2.6 with unsent edits, airplane-mode cold launch, local editing after a restart, share and Back, alarms across reboot, notification buttons from the lock screen, denied permissions, switching between the LAN and Tailscale with Tailscale on and off, changes on two devices and recovery after revocation.
