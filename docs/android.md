# Planner for Android

Planner uses a small native Android app to display the same interface as the browser. The planning database lives on the server. Opening or editing the plan requires connectivity. The phone can still deliver previously downloaded reminders when Planner is closed or the server is unreachable.

## Pair your phone

1. Run Planner on a machine the phone can reach. For example, if its LAN address is `192.168.1.25`, use `planner serve --listen 192.168.1.25:4180`. Use the server's actual address. On a phone, `localhost` points to the phone itself. For a DNS name or TLS reverse proxy, configure the server's `--origin` to match the address you enter.
2. Get a new pairing code with `planner pair` using the same `--database` path as the server. The first start of a new server also prints one. Codes are single use and expire after five minutes.
3. Open the Android app, enter the server address such as `http://192.168.1.25:4180`, give the phone a recognizable name and enter the code. Tap **Pair and open Planner**. Use just the origin, without an extra path.
4. Allow Android notifications if you want reminders while the app is closed. In Planner, open the bell and choose **Android notifications and device settings**. **This phone** shows the current origin, last successful download, scheduling horizon, Planner’s notification switch, Android permission and precise timing availability. Use **Refresh reminders** to check the server now.

The setup follows the Dispatch Android wrapper’s connection form, inset handling, WebView and Back callback. The user selects the LAN address at runtime. This requires the Android network configuration to allow cleartext traffic, which Android lint flags. Use HTTP only on a trusted network. An observer could read plan contents or copy credentials. Someone able to modify traffic could change the app or requests. HTTPS is optional. Use a certificate trusted by the phone when choosing HTTPS.

## Back and notifications

- **Back** closes the current sheet or dialog, then follows the open view’s history. From **Lists → Atlas → Calendar**, go back to Atlas with its filters. At the root, Back opens the sidebar. Press Back once more to leave Planner. Back from **This phone** returns to the same open Planner page.
- **Allow notifications** in Planner pauses or resumes delivery without changing any reminder rules. A disconnected phone follows the last setting it received. It may show alerts that have since moved or been cancelled on the server. Reconnect and refresh to update the schedule. Resuming skips trigger times that passed during the pause.
- A visible Planner screen handles in-app alerts. In the background the native client uses [Android alarms](https://developer.android.com/develop/background-work/services/alarms) and [notification permission](https://developer.android.com/develop/ui/views/notifications/notification-permission). Tap an alert to open its task or appointment. The native notification permission and precise alarm access are independent of Planner’s switch.
- If you need precise timing, use **Alarms and reminders permission** on Android 12 or later. Without it the app schedules approximate alarms. Doze, force-stop, battery policies and notification settings can delay or suppress alerts. Relaunch after force-stop. If Android wakes up late, Planner delivers alerts up to 30 minutes late. Older triggers are consumed quietly so a restart after a long break does not replay days of notifications. The schedule itself stays intact. A scheduled refresh is opportunistic, so check **Scheduled through** before leaving the LAN.

## Pairing and reminder lifecycle

One server device registration covers the native app and its WebView. The app wraps its long-lived credential using an Android Keystore key. On connection, it receives a linked HttpOnly cookie for the WebView. The native token stays out of JavaScript. The embedded browser stays on the paired origin. A tapped external web link can open in the system browser. Its only native JavaScript method, `PlannerAndroid.refresh()`, requests a fresh schedule from the server.

The device remains paired until revoked. **Unpair this phone** requests revocation and removes the local credential, browser data and alarms. If Planner cannot confirm revocation, the app offers **Forget locally**. Then revoke the old phone from another paired client. When a remote revocation reaches the phone, it clears pending notifications and returns to pairing. To use a different server, unpair first.

The server calculates a rolling 30-day schedule. The app refreshes it after connecting and on edits, resume, network recovery in the foreground and a periodic [JobScheduler](https://developer.android.com/reference/android/app/job/JobScheduler) job requested every 30 minutes. The app replaces local alerts only after a complete download. It stores the trigger ID, revision, time, title, notification text and linked item ID in private device storage. It arms the earliest pending time, dispatches simultaneous reminders together and consumes those triggers before rearming. Restarting the phone restores the schedule after unlock. The next successful refresh reconciles changed or removed alarms.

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
