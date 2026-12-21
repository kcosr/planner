# Planner for Android

Planner uses a small native Android app to display the same interface as the browser. The planning database lives on the server. Opening or editing the plan requires connectivity. The phone can still deliver previously downloaded reminders when Planner is closed or the server is unreachable.

## Pair your phone

1. Run Planner on a machine the phone can reach. For example, if its LAN address is `192.168.1.25`, use `planner serve --listen 192.168.1.25:4180`. Use the server's actual address. On a phone, `localhost` points to the phone itself. For a DNS name or TLS reverse proxy, configure the server's `--origin` to match the address you enter.
2. Get a new pairing code with `planner pair` using the same `--database` path as the server. The first start of a new server also prints one. Codes are single use and expire after five minutes.
3. Open the Android app, enter the server address such as `http://192.168.1.25:4180`, give the phone a recognizable name and enter the code. Tap **Pair and open Planner**. Use just the origin, without an extra path.
4. Allow Android notifications if you want reminders while the app is closed. In Planner, open the bell and choose **Android notifications and device settings**. **This phone** shows the current origin, last successful download, scheduling horizon, Planner’s notification switch, Android permission and precise timing availability. Use **Refresh reminders** to check the server now.

The setup follows the Dispatch Android wrapper’s connection form, inset handling, WebView and Back callback. The user selects the LAN address at runtime. This requires the Android network configuration to allow cleartext traffic, which Android lint flags. Use HTTP only on a trusted network. An observer could read plan contents or copy credentials. Someone able to modify traffic could change the app or requests. HTTPS is optional. Use a certificate trusted by the phone when choosing HTTPS.

## Share to Planner

Install the updated Android app and run the matching Planner server. Pair the phone first. In another app, share a web link or selected text and pick **Planner**. Review **Add shared task**, choose a list, then tap **Add**. Cancel leaves your lists unchanged. The usual **Undo** reverses the entire addition.

- Planner uses the supplied title, the first useful line or the website name. It fills **URL** with the first HTTP or HTTPS link and keeps extra text in **Notes**. You can edit these before saving. Planner never fetches the page to make the draft.
- **List** defaults to Inbox, or the first list in your list order if Inbox was renamed or removed. You can choose any list. Sharing starts outside your current view, so it doesn't apply the last screen's date, star or tags. Use **More options** for tags, dates or reminders. Your view and filters stay in place when you finish.
- A share waits if another dialog is open. Finish or cancel that dialog to see the next draft. If the server is unreachable when opening Planner, use **Retry connection**. Saving requires a connection.
- Until you tap **Add**, drafts and waiting shares live only in memory. They can be lost if you close Planner completely, unpair, or Android restarts the screen after a system change such as switching dark mode, language or font size. If that happens, share the text again.
- This handles a single plain-text share, including links, up to 131,072 UTF-16 code units including the title. Photos, attachments and files are outside this flow.

## Back and notifications

- **Reopening Planner** restores this phone’s last tab, active saved view, dates and Calendar range. A new pairing starts fresh. In Day, use the round **+** to create a task or appointment for the selected date, or choose **Existing task** to add one from a list.
- **Back** closes the current sheet or dialog first. Planner keeps three distinct destinations on Android, including the current one. Different tabs and individual lists count separately. Changing the saved view adds no Back step. Back keeps that view active and skips excluded lists. Revisiting one brings it to the front. After **Inbox → Day → Inbox → Calendar**, Back returns to Inbox, then Day. Changing dates, Calendar range or task filters updates the current visit. Each return restores the date, filters and scroll position. At the root, Back opens the sidebar. Press Back once more to leave Planner. Back from **This phone** returns to the same open Planner page.
- **Allow notifications** pauses or resumes delivery across Planner without changing reminder rules. A disconnected phone follows the last setting it received. It may show alerts that have since moved or been cancelled on the server. Reconnect and refresh to update the schedule. Resuming skips trigger times that passed during the pause. Background refresh stays available so each phone can learn of a change made elsewhere.
- **This phone → Background reminders** is on by default. Turn it off to cancel this phone’s periodic refresh, scheduled alarms and existing notifications, even while offline. You keep in-app reminders while Planner is open and your other devices keep their own settings. Turning it back on requests a fresh schedule. Connect to the server before relying on alarms again.
- A visible Planner screen handles in-app alerts. In the background the native client uses [Android alarms](https://developer.android.com/develop/background-work/services/alarms) and [notification permission](https://developer.android.com/develop/ui/views/notifications/notification-permission). Tap an alert to open its task or appointment. The native notification permission and precise alarm access are independent of Planner’s switch.
- If you need precise timing, use **Alarms and reminders permission** on Android 12 or later. Without it the app schedules approximate alarms. Doze, force-stop, battery policies and notification settings can delay or suppress alerts. Relaunch after force-stop. If Android wakes up late, Planner delivers alerts up to 30 minutes late. Older triggers are consumed quietly so a restart after a long break does not replay days of notifications. The schedule itself stays intact. A scheduled refresh is opportunistic, so check **Scheduled through** before leaving the LAN.

## Pairing and reminder lifecycle

One server device registration covers the native app and its WebView. The app wraps its long-lived credential using an Android Keystore key. On connection, it receives a linked HttpOnly cookie for the WebView. The native token stays out of JavaScript. The embedded browser stays on the paired origin. A tapped external web link can open in the system browser.

The two native JavaScript methods take no arguments. `PlannerAndroid.refresh()` requests a fresh schedule. `PlannerAndroid.requestShare()` signals that the paired page is ready for one text share. Android sends it to that origin's main frame as a message, keeping the text out of navigation URLs and browsing history. Unpairing clears waiting shares.

The device remains paired until revoked. **Unpair this phone** requests revocation and removes the local credential, browser data and alarms. If Planner cannot confirm revocation, the app offers **Forget locally**. Then revoke the old phone from another paired client. When a remote revocation reaches the phone, it clears pending notifications and returns to pairing. To use a different server, unpair first.

### What gets scheduled

The server keeps your complete plan. Each phone downloads the **next 30 days of reminder times**. A meeting a year away stays on the server. For a 9 AM meeting with a five-minute warning, the 8:55 AM alert enters the window first. Each alert reaches the phone on the next successful download after it enters the window. The phone must reach the server during that window before the alert is due.

Planner refreshes after connecting, edits, resume and network recovery in the foreground. With background reminders enabled, it also requests a [JobScheduler](https://developer.android.com/reference/android/app/job/JobScheduler) check every 30 minutes, subject to network availability and Android’s battery policies. A hidden Android web screen closes its live connection and stops polling. No continuously running service or push account is required.

The app replaces local alerts only after a complete download. It stores the trigger ID, revision, time, title, notification text and linked item ID in private device storage. It arms the earliest pending time with an inexact alarm plus an exact alarm when permitted. Both target the same time. A wakeup consumes the due entries, posts one notification for each and arms the next time. Duplicate wakeups do not repeat an alert. Restarting the phone restores the schedule after unlock.

The 30-minute refresh interval does not set alarm precision. An 8:55 AM alert can fire at 8:55 AM with the server offline. [Android’s Doze rules](https://developer.android.com/training/monitoring-device-state/doze-standby) can delay a second alert five minutes later. Without exact access, [Android 12 and later](https://developer.android.com/develop/background-work/services/alarms) can delay an alarm by up to an hour or longer under battery restrictions. If a delay exceeds Planner’s 30-minute grace period, the notification is skipped.

**Changing phones.** Pair the replacement with the same server and allow notifications on it. Check **Scheduled through**. The new phone rebuilds its own queue, including reminders set before you paired it. Both phones can alert while paired. Unpair the old phone locally if possible. Remote revocation stops its next download, but an offline phone can still deliver its cached reminders until it reconnects.

## Build and verify

Use Android SDK 36, a JDK compatible with Gradle 8.14.3 (tested with JDK 21) and an up-to-date Android System WebView. The minimum supported Android API is 29. Run the following from the repository root after building the Planner service.

```sh
cd android
./gradlew -PplannerBinary=../target/release/planner \
  :app:testDebugUnitTest :app:lintDebug :app:assembleDebug \
  :app:assembleRelease :app:assembleDebugAndroidTest
```

The wrapper pins Gradle and its checksum. The debug APK is `android/app/build/outputs/apk/debug/app-debug.apk`. The release build is unsigned. Supply your own signing key outside this repository for distribution. Omit `-PplannerBinary=...` for the standalone JVM tests. Providing the binary also runs a test against a disposable server and SQLite database covering one-time pairing, linked session renewal, real task and deadline alerts, snooze, dismissal, pause and revocation.

Use a disposable emulator for the Android instrumentation suite. It needs an unpaired debug application and can grant notification permission to the test application.

```sh
cd android
ANDROID_SERIAL=emulator-5554 ./gradlew :app:connectedDebugAndroidTest
```

Replace the serial with your test emulator. The suite uses its own loopback server, a synthetic device, simulated duplicate and delayed alarm broadcasts, Android Keystore, NotificationManager and a real WebView.

On a physical test phone also check your actual LAN address, keyboard insets, Back to a filtered list, receiving a reminder in the background away from the LAN, pause and resume across reboot, denied permission, timing with battery saving and revocation after reconnect.
