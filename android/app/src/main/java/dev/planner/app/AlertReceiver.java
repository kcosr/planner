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
    static final String PLAN = "plan", REQUEST = "request";
    // Main thread only. The engine also saves a repeated operation just once,
    // even in a new process. This avoids a second message about it.
    private static final Set<String> taken = new HashSet<>();

    @Override public void onReceive(Context context, Intent intent) {
        String plan = intent.getStringExtra(PLAN);
        String source = intent.getStringExtra(REQUEST);
        if (plan == null || source == null) return;
        JSONObject request;
        String operation;
        try {
            request = new JSONObject(source);
            operation = request.getString("operation_id");
        } catch (JSONException malformed) {
            return;
        }
        if (!taken.add(operation)) return;
        var pending = goAsync();
        AlertAction.save(context.getApplicationContext(), plan, request, saved -> {
            // The notification is still there after a failed save. Let it retry.
            if (!saved) taken.remove(operation);
            if (pending != null) pending.finish();
        });
    }
}
