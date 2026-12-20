package dev.planner.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;

import org.json.JSONException;

import java.io.IOException;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

/** Synchronize only local disk and Android alarms. A slow network cannot stall delivery. */
final class Reminders {
    private static final String CHANNEL = "reminders";
    private static final int TIMER = 100, PRECISE = 101;
    private static final Executor LOCAL = Executors.newSingleThreadExecutor();

    private static volatile InApp visible = InApp.HIDDEN;
    private static long generation;

    static boolean background(Context context) {
        var settings = Device.storage(context);
        return settings.contains("id") && settings.getBoolean("background", true);
    }

    // A response started before an off/on cycle must not restore the old queue.
    static synchronized long generation() {
        return generation;
    }

    static synchronized void setBackground(Context context, boolean enabled) {
        if (Device.current(context) == null || background(context) == enabled) return;
        generation++;
        var change = Device.storage(context).edit().putBoolean("background", enabled);
        if (enabled) {
            change.apply();
            RefreshJob.schedule(context);
            RefreshJob.soon(context);
        } else {
            change.remove("snapshot").remove("through").remove("refreshed").remove("enabled").apply();
            cancel(context);
        }
    }

    static void screen(Context context, boolean showing) {
        var active = visible;
        var changed = active.show(showing, System.currentTimeMillis());
        if (changed == active) return;
        visible = changed;
        // Consume any in-app alerts before the OS delivers a deferred alarm.
        if (!showing) recheck(context, () -> {});
    }

    static void setup(Context context) {
        context.getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(CHANNEL, context.getString(R.string.reminder_channel),
                        NotificationManager.IMPORTANCE_HIGH));
    }

    static boolean allowed(Context context) {
        var manager = context.getSystemService(NotificationManager.class);
        var channel = manager.getNotificationChannel(CHANNEL);
        return manager.areNotificationsEnabled() && channel != null
                && channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    static boolean precise(Context context) {
        return Build.VERSION.SDK_INT < 31 || context.getSystemService(AlarmManager.class).canScheduleExactAlarms();
    }

    private static AlarmQueue current(Context context) throws JSONException {
        var settings = Device.storage(context);
        String saved = settings.getString("snapshot", null);
        return saved == null ? AlarmQueue.EMPTY : AlarmQueue.read(saved, settings.getLong("refreshed", 0));
    }

    static synchronized void replace(Context context, Device device, long started, AlarmQueue snapshot)
            throws JSONException, IOException {
        if (started != generation || !background(context) || !device.equals(Device.current(context))) return;
        AlarmQueue old;
        try {
            old = current(context);
        } catch (IllegalArgumentException | JSONException damaged) {
            old = AlarmQueue.EMPTY;
        }
        install(context, old.replace(snapshot, System.currentTimeMillis()));
    }

    static synchronized void clear(Context context) {
        generation++;
        visible = InApp.HIDDEN;
        Device.forget(context);
        cancel(context);
    }

    private static void cancel(Context context) {
        RefreshJob.cancel(context);
        arm(context, 0);
        context.getSystemService(NotificationManager.class).cancelAll();
    }

    static void recheck(Context context, Runnable done) {
        LOCAL.execute(() -> {
            try {
                synchronized (Reminders.class) {
                    if (!background(context)) return;
                    var state = current(context);
                    var change = state.advance(System.currentTimeMillis());
                    // A wakeup may have consumed only stale entries. Save their removal
                    // before arming the next one, even when no notification is due.
                    if (change.next() != state) install(context, change);
                    else arm(context, state.nextTime());
                }
            } catch (IllegalArgumentException | IOException | JSONException unavailable) {
                // A complete download can repair a broken local schedule.
                RefreshJob.soon(context);
            } finally {
                done.run();
            }
        });
    }

    private static void install(Context context, AlarmQueue.Change change) throws JSONException, IOException {
        var next = change.next();
        // Consume all due occurrences as a single update before notifying. Duplicate alarm
        // broadcasts and later downloads of the same snapshot see only the remaining queue.
        boolean saved = Device.storage(context).edit()
                .putString("snapshot", next.encode())
                .putBoolean("enabled", next.enabled())
                .putLong("through", next.through())
                .putLong("refreshed", next.refreshed())
                .commit();
        if (!saved) throw new IOException("Could not save reminders");
        arm(context, next.nextTime());
        if (!next.enabled()) context.getSystemService(NotificationManager.class).cancelAll();
        else if (allowed(context)) {
            for (var alert : change.due()) {
                if (!visible.covered(alert.at())) notify(context, alert);
            }
        }
    }

    private static PendingIntent tick(Context context, int code) {
        var intent = new Intent(context, AlarmReceiver.class);
        return PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    // One trigger for the earliest time avoids Android's per-app alarm count limit.
    // Keep an inexact fallback even when precise timing is enabled, as revoking
    // special access removes all exact alarms and can stop the process.
    private static void arm(Context context, long at) {
        var manager = context.getSystemService(AlarmManager.class);
        var fallback = tick(context, TIMER);
        var exact = tick(context, PRECISE);
        manager.cancel(exact);
        if (at == 0) {
            manager.cancel(fallback);
            return;
        }
        manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, fallback);
        if (precise(context)) {
            try {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, exact);
            } catch (SecurityException permissionChanged) {
                // The inexact alarm is still armed.
            }
        }
    }

    private static void notify(Context context, AlarmQueue.Alert alert) {
        var intent = new Intent(context, MainActivity.class)
                .setData(Uri.parse("planner://alert/" + alert.item()))
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        var tap = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
        var notification = new Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_reminder)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentTitle(alert.title()).setContentText(alert.body())
                .setCategory(Notification.CATEGORY_REMINDER)
                .setContentIntent(tap).setWhen(alert.at()).setAutoCancel(true).build();
        try {
            context.getSystemService(NotificationManager.class).notify(alert.id(), 1, notification);
        } catch (SecurityException permissionChanged) {
            // The owner can still use in-app reminders without notification permission.
        }
    }
}
