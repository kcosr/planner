package dev.planner.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.AtomicFile;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

/** One phone schedule. Phone and delivery callbacks run on main. Only LOCAL touches the ledger. */
final class Reminders {
    private static final String CHANNEL = "reminders";
    private static final String FACE = "planner.face";
    private static final int TIMER = 100, PRECISE = 101, NOTIFICATION = 1;
    private static final long RETRY_MS = 60_000;
    private static final Executor LOCAL = Executors.newSingleThreadExecutor();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final ArrayList<Runnable> waiting = new ArrayList<>();
    private static InApp visible = InApp.HIDDEN;
    private static Runnable timer;
    private static long generation, running;

    private static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("reminders", Context.MODE_PRIVATE);
    }

    static boolean background(Context context) {
        var prefs = settings(context);
        if (!prefs.contains("background")) {
            boolean previous = Device.storage(context).getBoolean("background", true);
            prefs.edit().putBoolean("background", previous).apply();
        }
        return prefs.getBoolean("background", true);
    }

    static long through(Context context) {
        return settings(context).getLong("through", Device.storage(context).getLong("through", 0));
    }

    static boolean enabled(Context context) {
        return settings(context).getBoolean("enabled", Device.storage(context).getBoolean("enabled", true));
    }

    static void setBackground(Context context, boolean enabled) {
        if (background(context) == enabled) return;
        settings(context).edit().putBoolean("background", enabled)
                .putLong("since", System.currentTimeMillis()).apply();
        if (!enabled) {
            cancel(context);
            cancelNotifications(context);
        }
        recheck(context, () -> {});
    }

    static void screen(Context context, boolean showing) {
        if (visible.showing() == showing) return;
        visible = visible.show(showing, System.currentTimeMillis());
        recheck(context, () -> {});
    }

    static void setup(Context context) {
        background(context);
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

    private static void clearLegacy(Context context) {
        Device.storage(context).edit().remove("snapshot").remove("through")
                .remove("refreshed").remove("enabled").apply();
    }

    static void reset(Context context) {
        Context app = context.getApplicationContext();
        if (Looper.myLooper() != Looper.getMainLooper()) {
            MAIN.post(() -> reset(app));
            return;
        }
        generation++;
        running = 0;
        visible = InApp.HIDDEN;
        cancel(app);
        // A plan replacement also retires any notices about the old plan.
        app.getSystemService(NotificationManager.class).cancelAll();
        background(app);
        settings(app).edit().remove("through").remove("enabled").remove("since").apply();
        clearLegacy(app);
        LOCAL.execute(() -> file(app).delete());
        complete();
    }

    private static void cancel(Context app) {
        RefreshJob.maintain(app, false);
        arm(app, 0);
    }

    private static void cancelNotifications(Context app) {
        var manager = app.getSystemService(NotificationManager.class);
        for (var post : manager.getActiveNotifications()) {
            if (CHANNEL.equals(post.getNotification().getChannelId())) manager.cancel(post.getTag(), post.getId());
        }
    }

    static void recheck(Context context, Runnable done) {
        Context app = context.getApplicationContext();
        if (Looper.myLooper() != Looper.getMainLooper()) {
            MAIN.post(() -> recheck(app, done));
            return;
        }
        waiting.add(done);
        generation++;
        if (running == 0) start(app);
    }

    private static void complete() {
        var callbacks = new ArrayList<>(waiting);
        waiting.clear();
        for (var done : callbacks) done.run();
    }

    private static String plan(Context app, String mode) {
        return switch (mode) {
            case "setup" -> "setup:" + Device.storage(app).getString("id", "");
            case "local", "paired", "join" -> Phone.status(app).optString("planKey");
            default -> "";
        };
    }

    private static void start(Context app) {
        String mode = Phone.mode(app);
        String key = plan(app, mode);
        boolean background = background(app);
        boolean setup = mode.equals("setup");
        boolean active = !mode.equals("empty") && !mode.equals("locked")
                && (!setup || Device.storage(app).contains("snapshot"));
        RefreshJob.maintain(app, active && background);
        if (!active || (!background && !visible.showing())) {
            arm(app, 0);
            complete();
            return;
        }
        if (key.isEmpty()) {
            // The local store is still opening on a cold start.
            arm(app, System.currentTimeMillis() + RETRY_MS);
            complete();
            return;
        }
        long now = System.currentTimeMillis();
        if (visible.showing() && now < visible.from()) visible = InApp.HIDDEN.show(true, now);
        long since = background ? Math.min(now, settings(app).getLong("since", 0)) : visible.from();
        var check = new Check(app, generation, mode, key, now, since, visible, notifications(app, key, upgrade(app, mode)));
        running = generation;
        check.read();
    }

    /** A notification of this plan that is still open, and what it shows. */
    private record Post(AlarmQueue.Key key, String face) {}

    private static String upgrade(Context app, String mode) {
        return mode.equals("paired") ? "setup:" + Device.storage(app).getString("id", "") : null;
    }

    private static Map<String, Post> notifications(Context app, String plan, String upgrade) {
        var posts = new HashMap<String, Post>();
        for (var post : app.getSystemService(NotificationManager.class).getActiveNotifications()) {
            if (post.getId() != NOTIFICATION) continue;
            var key = AlarmQueue.Key.read(post.getTag(), plan);
            if (key == null && upgrade != null) key = AlarmQueue.Key.read(post.getTag(), upgrade);
            if (key != null) posts.put(post.getTag(), new Post(key, post.getNotification().extras.getString(FACE)));
        }
        return posts;
    }

    /** Remove one handled alert at once. The next check would also find it. */
    static void withdraw(Context app, String plan, AlarmQueue.Key key) {
        notifications(app, plan, upgrade(app, Phone.mode(app))).forEach((tag, post) -> {
            if (post.key.equals(key)) app.getSystemService(NotificationManager.class).cancel(tag, NOTIFICATION);
        });
    }

    private static AtomicFile file(Context app) {
        return new AtomicFile(new File(app.getNoBackupFilesDir(), "reminder-queue.json"));
    }

    private static void save(Context app, AlarmQueue.Ledger ledger) throws IOException, JSONException {
        byte[] bytes = ledger.encode().getBytes(StandardCharsets.UTF_8);
        var file = file(app);
        var stream = file.startWrite();
        try {
            stream.write(bytes);
            file.finishWrite(stream);
        } catch (IOException error) {
            file.failWrite(stream);
            throw error;
        }
    }

    private record Check(Context app, long ticket, String mode, String key, long started, long since, InApp screen,
                         Map<String, Post> posted) {
        // Never apply an older read after an edit, a visibility change or a plan switch.
        // Several such signals while reading require only one more computation.
        boolean current(long sequence) {
            if (ticket != generation || !mode.equals(Phone.mode(app))) return false;
            if (mode.equals("setup")) return key.equals(plan(app, mode));
            var status = Phone.status(app);
            return key.equals(status.optString("planKey")) && (sequence < 0 || sequence == status.optLong("alarm_seq"));
        }

        void restart() {
            if (running != ticket) return;
            running = 0;
            start(app);
        }

        boolean stale() {
            if (running != ticket) return true;
            if (current(-1)) return false;
            restart();
            return true;
        }

        void finish() {
            if (stale()) return;
            running = 0;
            complete();
        }

        void retry() {
            if (stale()) return;
            arm(app, System.currentTimeMillis() + RETRY_MS);
            finish();
        }

        private AlarmQueue.Ledger load() throws IOException, JSONException {
            var device = Device.storage(app);
            String upgrade = upgrade(app, mode);
            try {
                var previous = AlarmQueue.Ledger.read(new String(file(app).readFully(), StandardCharsets.UTF_8));
                var bound = previous.bind(key, upgrade);
                if (bound.queue() != AlarmQueue.EMPTY) return bound;
            } catch (FileNotFoundException | IllegalArgumentException | JSONException unavailable) {
                // A new plan or a damaged cache can rebuild from the working records.
            }
            String legacy = device.getString("snapshot", null);
            if (legacy != null && (upgrade != null || mode.equals("setup"))) {
                try {
                    return AlarmQueue.Ledger.start(key, AlarmQueue.read(legacy, device.getLong("refreshed", 0)));
                } catch (IllegalArgumentException | JSONException damaged) {
                    if (mode.equals("setup")) throw damaged;
                }
            }
            return AlarmQueue.Ledger.start(key, AlarmQueue.EMPTY);
        }

        /** The ledger names the alerts that still have to ring, so read it before the plan. */
        void read() {
            LOCAL.execute(() -> {
                try {
                    var ledger = load();
                    var open = new ArrayList<AlarmQueue.Key>();
                    for (var post : posted.values()) open.add(post.key);
                    var confirm = ledger.confirm(open, started);
                    MAIN.post(() -> ask(ledger, confirm));
                } catch (IOException | JSONException | IllegalArgumentException unavailable) {
                    MAIN.post(this::retry);
                }
            });
        }

        private void ask(AlarmQueue.Ledger ledger, JSONArray confirm) {
            if (stale()) return;
            // Before the first download there is only the ledger.
            if (mode.equals("setup")) prepare(ledger, null);
            else Phone.alarms(app, key, started - AlarmQueue.LATE_WINDOW_MS, confirm, (result, error) -> {
                if (stale()) return;
                if (error != null || result == null) retry();
                else prepare(ledger, result);
            });
        }

        private void prepare(AlarmQueue.Ledger ledger, JSONObject result) {
            LOCAL.execute(() -> {
                try {
                    var current = result == null ? ledger.queue() : AlarmQueue.read(result, started);
                    long sequence = result == null ? -1 : result.optLong("alarm_seq", -1);
                    if (result != null && current.through() <= started) throw new JSONException("Expired schedule");
                    long now = System.currentTimeMillis();
                    var delivery = ledger.evaluate(current, started, now, since);
                    var open = new HashSet<AlarmQueue.Key>();
                    for (var alert : delivery.change().due()) open.add(alert.key());
                    for (var post : posted.values()) open.add(post.key);
                    long expiry = current.enabled() ? current.expiry(open, now) : 0;
                    var withdrawn = new HashSet<String>();
                    var outdated = new HashMap<String, AlarmQueue.Alert>();
                    if (result != null && current.enabled()) {
                        var valid = current.valid();
                        posted.forEach((tag, post) -> {
                            var alert = valid.get(post.key);
                            if (alert == null || alert.expired(now)) withdrawn.add(tag);
                            else if (!alert.face(now).equals(post.face)) outdated.put(tag, alert);
                        });
                    }
                    // A JS event has no OS notification to reconcile after a crash.
                    // Claim it first. For system delivery persist the unfinished batch.
                    save(app, screen.showing() ? delivery.complete() : delivery.staged());
                    MAIN.post(() -> deliver(delivery, withdrawn, outdated, expiry, sequence));
                } catch (IOException | JSONException | IllegalArgumentException unavailable) {
                    MAIN.post(this::retry);
                }
            });
        }

        void deliver(AlarmQueue.Delivery delivery, Set<String> withdrawn, Map<String, AlarmQueue.Alert> outdated,
                     long expiry, long sequence) {
            var due = delivery.change().due();
            if (running != ticket) return;
            if (!current(sequence)) {
                // The page lost ownership during the disk write. Release its
                // unsent claim before the newer check validates the same keys.
                if (screen.showing() && !due.isEmpty()) persist(delivery.staged(), this::restart);
                else restart();
                return;
            }
            var next = delivery.change().next();
            settings(app).edit().putLong("through", next.through()).putBoolean("enabled", next.enabled())
                    .remove("since").apply();
            if (mode.equals("paired") && Device.storage(app).contains("snapshot")) clearLegacy(app);
            long wake = delivery.wake(mode.equals("setup"), expiry);
            boolean posting = !screen.showing() && !due.isEmpty();
            // Keep a wake within the late window until all OS posts are acknowledged.
            if (posting) {
                long retry = System.currentTimeMillis() + RETRY_MS;
                arm(app, wake == 0 ? retry : Math.min(wake, retry));
            } else arm(app, wake);
            if (!next.enabled()) cancelNotifications(app);
            for (var tag : withdrawn) app.getSystemService(NotificationManager.class).cancel(tag, NOTIFICATION);
            // A session can move under a fixed reminder time. Describe and act on
            // the current one, unless the owner cleared the notification since.
            if (next.enabled() && !outdated.isEmpty()) {
                outdated.keySet().retainAll(notifications(app, key, upgrade(app, mode)).keySet());
                outdated.forEach((tag, alert) -> notifyAlarm(app, key, alert, tag));
            }
            boolean background = background(app);
            String upgrade = upgrade(app, mode);
            for (var alert : due) {
                long now = System.currentTimeMillis();
                if (alert.expired(now) || alert.at() < now - AlarmQueue.LATE_WINDOW_MS
                        || delivery.alreadyPosted(alert, posted.keySet(), upgrade)) continue;
                if (screen.accepts(alert.at(), background)) {
                    try {
                        Phone.fireAlarm(alert.json());
                    } catch (JSONException impossible) { throw new AssertionError(impossible); }
                } else if (background && allowed(app)) {
                    notifyAlarm(app, key, alert, alert.key().tag(key));
                }
            }
            if (posting) {
                persist(delivery.complete(), () -> {
                    if (stale()) return;
                    arm(app, wake);
                    finish();
                });
            } else finish();
        }

        void persist(AlarmQueue.Ledger ledger, Runnable done) {
            LOCAL.execute(() -> {
                try {
                    save(app, ledger);
                    MAIN.post(done);
                } catch (IOException | JSONException unavailable) {
                    MAIN.post(this::retry);
                }
            });
        }
    }

    private static PendingIntent tick(Context context, int code) {
        var intent = new Intent(context, AlarmReceiver.class);
        return PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    // One next time. A foreground callback keeps in-app alerts timely even
    // without exact permission or with all background work disabled.
    private static void arm(Context app, long at) {
        if (timer != null) MAIN.removeCallbacks(timer);
        if (at != 0 && visible.showing()) {
            timer = () -> recheck(app, () -> {});
            MAIN.postDelayed(timer, Math.max(0, at - System.currentTimeMillis()));
        }
        var manager = app.getSystemService(AlarmManager.class);
        var fallback = tick(app, TIMER);
        var exact = tick(app, PRECISE);
        manager.cancel(exact);
        if (at == 0 || !background(app)) {
            manager.cancel(fallback);
            return;
        }
        // Revoking exact access can remove exact alarms and stop this process.
        manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, fallback);
        if (precise(app)) {
            try {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, exact);
            } catch (SecurityException permissionChanged) {
                // The inexact alarm is still armed.
            }
        }
    }

    // Android identifies an intent by its data and keeps the extras of the first
    // one. Every version of a notification therefore has its own intents. One
    // that is still held from an earlier version stays as it was shown.
    private static PendingIntent button(Context context, String plan, String tag, AlertAction action) {
        var data = Uri.fromParts("planner", tag, action.identity());
        if (action.screen(Build.VERSION.SDK_INT)) {
            return PendingIntent.getActivity(context, 0,
                    UnlockActivity.intent(context, plan, action.request()).setData(data), PendingIntent.FLAG_IMMUTABLE);
        }
        var intent = AlertReceiver.intent(context, AlertReceiver.class, plan, action.request()).setData(data)
                .addFlags(Intent.FLAG_RECEIVER_FOREGROUND);
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    private static Notification.Action action(Context context, int label, PendingIntent intent, boolean unlock) {
        var action = new Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_reminder),
                context.getString(label), intent);
        if (Build.VERSION.SDK_INT >= 31) action.setAuthenticationRequired(unlock);
        return action.build();
    }

    private static void notifyAlarm(Context context, String plan, AlarmQueue.Alert alert, String tag) {
        long now = System.currentTimeMillis();
        var manager = context.getSystemService(NotificationManager.class);
        if (alert.expired(now)) {
            manager.cancel(tag, NOTIFICATION);
            return;
        }
        var tap = PendingIntent.getActivity(context, 0, AlertLink.item(alert.item()).intent(context),
                PendingIntent.FLAG_IMMUTABLE);
        var face = new Bundle();
        face.putString(FACE, alert.face(now));
        var notification = new Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_reminder)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentTitle(alert.title()).setContentText(alert.body())
                .setCategory(Notification.CATEGORY_REMINDER).setOnlyAlertOnce(true)
                .setContentIntent(tap).setWhen(alert.at()).setAutoCancel(true).addExtras(face);
        try {
            for (var action : AlertAction.of(alert, now)) {
                notification.addAction(action(context, action.label(), button(context, plan, tag, action),
                        action.unlock()));
            }
            // Before the first complete download there is no local plan to change.
            if (alert.work() != null) {
                // Android can retire the card even if an inexact wake is delayed.
                long end = alert.work().expiresAt();
                if (end > now) notification.setTimeoutAfter(end - now);
                var picker = PendingIntent.getActivity(context, 0,
                        AlertActivity.intent(context, plan, tag, alert, now), PendingIntent.FLAG_IMMUTABLE);
                notification.addAction(action(context, R.string.alert_more, picker, true));
            }
            manager.notify(tag, NOTIFICATION, notification.build());
        } catch (JSONException impossible) {
            throw new AssertionError(impossible);
        } catch (SecurityException permissionChanged) {
            // The owner can still use in-app reminders without notification permission.
        }
    }
}
