package dev.planner.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

/** Background changes that need owner attention. Never put plan contents on the lock screen. */
final class SyncNotice {
    private static final int ID = 103;
    private static final String CHANNEL = "sync";

    static void clear(Context app) { app.getSystemService(NotificationManager.class).cancel(ID); }

    static void show(Context app, boolean locked) {
        var manager = app.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, app.getString(R.string.sync_channel),
                NotificationManager.IMPORTANCE_DEFAULT));
        var intent = new Intent(app, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        var tap = PendingIntent.getActivity(app, ID, intent, PendingIntent.FLAG_IMMUTABLE);
        var notice = new Notification.Builder(app, CHANNEL)
                .setSmallIcon(R.drawable.ic_reminder).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentTitle(app.getString(R.string.app_name)).setOnlyAlertOnce(true)
                .setContentText(app.getString(locked ? R.string.sync_locked : R.string.sync_review))
                .setAutoCancel(true).setContentIntent(tap).build();
        try { manager.notify(ID, notice); }
        catch (SecurityException denied) { /* The app also displays the warning on open. */ }
    }
}
