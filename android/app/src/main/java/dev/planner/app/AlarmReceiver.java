package dev.planner.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class AlarmReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        Context app = context.getApplicationContext();
        if (Device.current(app) == null) return;
        if (intent.getAction() != null) {
            // Reboot, clock change, exact-alarm access or application update.
            RefreshJob.schedule(app);
            RefreshJob.soon(app);
        }
        var pending = goAsync();
        Reminders.recheck(app, pending::finish);
    }
}
