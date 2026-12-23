package dev.planner.app;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONException;
import org.json.JSONObject;

import java.time.ZoneId;
import java.util.Locale;
import java.util.UUID;

/**
 * Every choice for one notification, over whatever the owner was doing. It
 * reads the working plan when it opens, after an edit and every minute, so it
 * never offers a time that has passed or acts on work that changed.
 */
public final class AlertActivity extends Activity {
    private static final String PLAN = "plan", ALERT = "alert";
    private final Runnable listener = this::load;
    // Relative times change with the clock on the wall.
    private final BroadcastReceiver clock = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { load(); }
    };
    private String plan;
    private JSONObject alert;
    private UUID item;
    private LinearLayout choices;
    private String displayed;
    private boolean saving, visible;
    private int loading, placed;

    static Intent intent(Context context, String plan, String tag, AlarmQueue.Alert alert, long now) throws JSONException {
        return new Intent(context, AlertActivity.class)
                .setData(Uri.fromParts("planner", tag, "choices:" + alert.face(now)))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(PLAN, plan).putExtra(ALERT, alert.brief().toString());
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_alert);
        choices = findViewById(R.id.alert_choices);
        read(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        read(intent);
    }

    private void read(Intent intent) {
        clear();
        try {
            plan = intent.getStringExtra(PLAN);
            alert = new JSONObject(intent.getStringExtra(ALERT));
            item = UUID.fromString(alert.getString("item_id"));
            if (plan == null || plan.isEmpty()) throw new JSONException("Missing plan");
        } catch (JSONException | RuntimeException malformed) {
            finishAndRemoveTask();
            return;
        }
        saving = false;
        choices.setAlpha(1);
    }

    private void clear() {
        ++loading;
        displayed = null;
        ((TextView) findViewById(R.id.alert_title)).setText(null);
        ((TextView) findViewById(R.id.alert_body)).setText(null);
        choices.removeAllViews();
        note(null);
    }

    // An intent and an outstanding lookup can both outlive their plan.
    private boolean current() {
        if (isFinishing() || isDestroyed() || !visible) return false;
        var status = Phone.status(getApplicationContext());
        if (Phone.readable(status.optString("mode")) && plan.equals(status.optString("planKey"))) return true;
        clear();
        finishAndRemoveTask();
        return false;
    }

    private void heading(JSONObject alarm) throws JSONException {
        ((TextView) findViewById(R.id.alert_title)).setText(alarm.getString("title"));
        ((TextView) findViewById(R.id.alert_body)).setText(alarm.getString("body"));
    }

    @Override protected void onStart() {
        super.onStart();
        visible = true;
        Phone.addListener(listener);
    }

    @Override protected void onStop() {
        visible = false;
        Phone.removeListener(listener);
        clear();
        super.onStop();
    }

    @Override protected void onResume() {
        super.onResume();
        var ticks = new IntentFilter(Intent.ACTION_TIME_TICK);
        ticks.addAction(Intent.ACTION_TIME_CHANGED);
        ticks.addAction(Intent.ACTION_TIMEZONE_CHANGED);
        registerReceiver(clock, ticks);
        load();
    }

    @Override protected void onPause() {
        unregisterReceiver(clock);
        super.onPause();
    }

    private void load() {
        if (!current() || saving) return;
        int request = ++loading;
        JSONObject shown;
        try {
            shown = new JSONObject().put("id", alert.getString("id")).put("at", alert.getLong("at"));
        } catch (JSONException impossible) { throw new AssertionError(impossible); }
        Phone.alert(getApplicationContext(), plan, "alert", shown, (details, error) -> {
            if (request != loading || !current() || saving) return;
            if (error == null) try {
                // Sync signals are frequent. Keep focus and scroll while nothing changed.
                String key = AlertText.displayKey(details, ZoneId.systemDefault().getId(),
                        android.text.format.DateFormat.is24HourFormat(this), Locale.getDefault(Locale.Category.FORMAT));
                if (key.equals(displayed)) return;
                show(details);
                displayed = key;
                return;
            } catch (JSONException unexpected) {
                error = getString(R.string.format_error);
            }
            displayed = null;
            placed = 0;
            try { heading(alert); }
            catch (JSONException malformed) { finishAndRemoveTask(); return; }
            note(error);
            row(R.string.alert_open, null, null, this::open);
            trim();
            Reminders.recheck(getApplicationContext(), () -> {});
        });
    }

    private void show(JSONObject details) throws JSONException {
        var text = AlertText.of(this);
        var alarm = details.getJSONObject("alarm");
        var shown = AlertAction.shown(alert.getString("id"), alert.getLong("at"), details.getJSONObject("basis"));
        String today = details.getString("today"), zone = details.getString("zone");
        boolean event = details.getBoolean("event");
        String due = details.isNull("due") ? null : text.day(details.getString("due"));
        placed = 0;
        heading(alarm);
        note(zone.equals(ZoneId.systemDefault().getId()) ? null : getString(R.string.alert_zone, zone));

        section(R.string.alert_snooze_heading);
        var times = details.getJSONArray("snooze");
        for (int i = 0; i < times.length(); i++) {
            var time = times.getJSONObject(i);
            row(label(time.getString("choice")), null, text.when(time.getString("local"), today), () -> {
                var request = AlertAction.request(shown, "snooze");
                // Count minutes from the tap, not from when this opened.
                if (time.isNull("minutes")) request.put("until", time.getLong("at"));
                else request.put("minutes", time.getInt("minutes"));
                save(request);
            });
        }
        row(R.string.alert_pick, null, null, () -> browse(AlertLink.SNOOZE));

        section(event ? R.string.alert_event : R.string.alert_work);
        if (details.getBoolean("finish")) {
            int hint = details.getBoolean("repeat") ? R.string.alert_finish_one : R.string.alert_finish_hint;
            row(R.string.alert_finish, getString(hint), null, () -> save(AlertAction.request(shown, "finish")));
        }
        if (details.getJSONObject("basis").getBoolean("routine")) {
            row(R.string.alert_complete_day, getString(R.string.alert_finish_one), null,
                    () -> save(AlertAction.request(shown, "complete")));
        } else if (!event) {
            String hint = null;
            if (!details.isNull("next_due")) {
                hint = getString(R.string.alert_complete_next, due, text.day(details.getString("next_due")));
            } else if (details.getBoolean("others")) hint = getString(R.string.alert_complete_hint);
            row(R.string.alert_complete_task, hint, null, () -> save(AlertAction.request(shown, "complete")));
        }
        row(alarm.getString("kind").equals("due") ? R.string.alert_plan : R.string.alert_reschedule,
                due == null ? null : getString(R.string.alert_deadline, due), null, () -> browse(AlertLink.RESCHEDULE));
        row(R.string.alert_open, null, null, this::open);
        row(R.string.alert_dismiss, getString(R.string.alert_dismiss_hint), null,
                () -> save(AlertAction.request(shown, "dismiss")));
        trim();
    }

    private static int label(String choice) throws JSONException {
        return switch (choice) {
            case "10m" -> R.string.alert_10m;
            case "30m" -> R.string.alert_30m;
            case "1h" -> R.string.alert_1h;
            case "at_start" -> R.string.alert_start;
            case "later_today" -> R.string.alert_later;
            case "tomorrow" -> R.string.alert_morning;
            default -> throw new JSONException("Unknown snooze choice");
        };
    }

    /** Keep the row for a choice that is still offered. Focus then survives an update. */
    private View place(int layout, int label) {
        for (int i = placed; i < choices.getChildCount(); i++) {
            if (!Integer.valueOf(label).equals(choices.getChildAt(i).getTag())) continue;
            choices.removeViews(placed, i - placed);
            return choices.getChildAt(placed++);
        }
        var view = getLayoutInflater().inflate(layout, choices, false);
        view.setTag(label);
        choices.addView(view, placed++);
        return view;
    }

    private void trim() {
        choices.removeViews(placed, choices.getChildCount() - placed);
    }

    private void section(int heading) {
        ((TextView) place(R.layout.alert_section, heading)).setText(heading);
    }

    private interface Choice { void pick() throws JSONException; }

    private void row(int label, String hint, String time, Choice choice) {
        View row = place(R.layout.alert_choice, label);
        ((TextView) row.findViewById(R.id.choice_label)).setText(label);
        text(row.findViewById(R.id.choice_hint), hint);
        text(row.findViewById(R.id.choice_time), time);
        row.setOnClickListener(view -> {
            if (!current() || saving) return;
            try {
                choice.pick();
            } catch (JSONException impossible) { throw new AssertionError(impossible); }
        });
    }

    private static void text(TextView view, String value) {
        view.setVisibility(value == null ? View.GONE : View.VISIBLE);
        view.setText(value);
    }

    private void note(String value) {
        text(findViewById(R.id.alert_note), value);
    }

    // The save completes even if the owner leaves this screen first.
    private void save(JSONObject request) {
        saving = true;
        choices.setAlpha(0.5f);
        var opened = alert;
        AlertAction.save(getApplicationContext(), plan, request, saved -> {
            if (isFinishing() || isDestroyed() || opened != alert) return;
            saving = false;
            choices.setAlpha(1);
            if (saved) finishAndRemoveTask();
            else load();
        });
    }

    private void open() {
        // Like a tap on the notification itself.
        try {
            Reminders.withdraw(getApplicationContext(), plan,
                    new AlarmQueue.Key(alert.getString("id"), alert.getLong("at")));
        } catch (JSONException impossible) { throw new AssertionError(impossible); }
        startActivity(AlertLink.item(item).intent(this).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        finishAndRemoveTask();
    }

    // Keep the notification until the owner has chosen a time there.
    private void browse(String view) throws JSONException {
        startActivity(new AlertLink(item, alert.getString("id"), alert.getLong("at"), view).intent(this)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        finishAndRemoveTask();
    }
}
