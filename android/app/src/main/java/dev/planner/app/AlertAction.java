package dev.planner.app;

import android.content.Context;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * One button on a reminder notification. The request describes the alert as it
 * was shown. The offline engine compares that with the working plan, so an old
 * button never changes work that moved or was handled elsewhere.
 */
record AlertAction(String name, int label, boolean unlock, JSONObject request) {
    private static final int MINUTES = 10;

    /** At most two. Android shows three buttons and the last one opens every choice. */
    static List<AlertAction> of(AlarmQueue.Alert alert, long now) throws JSONException {
        var buttons = new ArrayList<AlertAction>();
        var work = alert.work();
        if (work == null) return buttons;
        var shown = shown(alert.id(), alert.at(), new JSONObject(work.basis()));
        // Marking work done from a locked phone needs the owner. A snooze does not.
        if (work.primary() != null) switch (work.primary()) {
            case "finish" -> buttons.add(new AlertAction("finish", R.string.alert_finish, true, request(shown, "finish")));
            case "complete" -> buttons.add(new AlertAction("complete", R.string.alert_complete, true,
                    request(shown, "complete")));
            default -> throw new JSONException("Unknown reminder action");
        }
        buttons.add(new AlertAction("snooze", R.string.alert_snooze, false,
                request(shown, "snooze").put("minutes", MINUTES)));
        if (alert.ahead(now) && buttons.size() < 2) {
            buttons.add(new AlertAction("start", R.string.alert_start, false,
                    request(shown, "snooze").put("until", work.start())));
        }
        return buttons;
    }

    /** Each notification version has its own request, so no two share an intent. */
    String identity() {
        return name + ":" + request.optString("operation_id");
    }

    /**
     * Android 12 asks for the unlock before it sends a protected action. Older
     * versions run a broadcast from the lock screen, so use a screen there.
     */
    boolean screen(int sdk) {
        return unlock && sdk < 31;
    }

    static JSONObject shown(String id, long at, JSONObject basis) throws JSONException {
        return new JSONObject().put("id", id).put("at", at).put("basis", basis);
    }

    /** A repeated delivery of one tap keeps this operation ID and saves once. */
    static JSONObject request(JSONObject shown, String action) throws JSONException {
        return new JSONObject(shown.toString()).put("operation_id", UUID.randomUUID().toString()).put("action", action);
    }

    /** Save on the phone first. Sync follows when the plan is paired. Call and complete on main. */
    static void save(Context app, String plan, JSONObject request, Consumer<Boolean> done) {
        Phone.alert(app, plan, "alert_action", request, (result, error) -> {
            if (error == null) {
                Reminders.withdraw(app, plan, new AlarmQueue.Key(request.optString("id"), request.optLong("at")));
            }
            Toast.makeText(app, error == null ? outcome(app, request, result) : error, Toast.LENGTH_LONG).show();
            // This also updates or withdraws a notification that turned out to be old.
            Reminders.recheck(app, () -> done.accept(error == null));
        });
    }

    private static String outcome(Context app, JSONObject request, JSONObject result) {
        var text = AlertText.of(app);
        return switch (request.optString("action")) {
            case "snooze" -> app.getString(R.string.alert_snoozed,
                    text.when(result.optString("until_local"), result.optString("today")));
            case "dismiss" -> app.getString(R.string.alert_dismissed);
            case "finish" -> app.getString(R.string.alert_finished);
            default -> {
                var basis = request.optJSONObject("basis");
                if (basis != null && basis.optBoolean("routine")) yield app.getString(R.string.alert_day_completed);
                yield result.isNull("next_due") ? app.getString(R.string.alert_completed)
                        : app.getString(R.string.alert_advanced, text.day(result.optString("next_due")));
            }
        };
    }
}
