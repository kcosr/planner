package dev.planner.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/** A tap on a notification button. Only this app can send one. */
public final class AlertReceiver extends BroadcastReceiver {
    private static final String PLAN = "plan", REQUEST = "request";
    // Main thread only. The engine also saves a repeated operation just once,
    // even in a new process. This avoids a second message about it.
    private static final Set<String> taken = new HashSet<>();

    static Intent intent(Context context, Class<?> target, String plan, JSONObject request) {
        return new Intent(context, target).putExtra(PLAN, plan).putExtra(REQUEST, request.toString());
    }

    @Override public void onReceive(Context context, Intent intent) {
        var pending = goAsync();
        act(context.getApplicationContext(), intent, () -> {
            if (pending != null) pending.finish();
        });
    }

    /** Save what this button offered, once. Always calls {@code done}. */
    static void act(Context app, Intent intent, Runnable done) {
        String plan = intent.getStringExtra(PLAN);
        JSONObject request;
        String operation;
        try {
            request = new JSONObject(String.valueOf(intent.getStringExtra(REQUEST)));
            operation = request.getString("operation_id");
        } catch (JSONException malformed) {
            done.run();
            return;
        }
        if (plan == null || !taken.add(operation)) {
            done.run();
            return;
        }
        AlertAction.save(app, plan, request, saved -> {
            // The notification is still there after a failed save. Let it retry.
            if (!saved) taken.remove(operation);
            done.run();
        });
    }
}
