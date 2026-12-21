package dev.planner.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class AlarmReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        Context app = context.getApplicationContext();
        if (intent.getAction() != null) {
            // Boot after unlock, package replacement, clock, zone or exact alarm access.
            // Synchronization is independent of this phone's reminder switch.
            RefreshJob.schedule(app);
            RefreshJob.soon(app);
        }
        var pending = goAsync();
        Reminders.recheck(app, () -> {
            if (pending != null) pending.finish();
        });
    }
}
