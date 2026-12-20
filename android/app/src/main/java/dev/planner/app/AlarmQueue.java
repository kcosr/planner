package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.UUID;

/** A complete server snapshot minus triggers already consumed by this device. */
record AlarmQueue(boolean enabled, long refreshed, long through, List<Alert> pending) {
    // Allow one background refresh interval for Android to wake a delayed alarm.
    // A reboot after days away must not replay every "starting now" message.
    private static final long LATE_WINDOW_MS = 30 * 60 * 1000L;
    static final AlarmQueue EMPTY = new AlarmQueue(false, 0, 0, Collections.emptyList());
    record Alert(String id, long revision, long at, String title, String body, UUID item) {}
    record Change(AlarmQueue next, List<Alert> due) {}

    private static String string(JSONObject json, String key) throws JSONException {
        if (json.get(key) instanceof String s) return s;
        throw new JSONException("Expected string");
    }

    private static long number(JSONObject json, String key) throws JSONException {
        var field = json.get(key);
        if (field instanceof Long || field instanceof Integer) return json.getLong(key);
        throw new JSONException("Expected integer");
    }

    static AlarmQueue read(String source, long refreshed) throws JSONException {
        var json = new JSONObject(source);
        if (!(json.get("enabled") instanceof Boolean enabled)) throw new JSONException("Missing switch");
        long through = number(json, "through");
        if (through <= 0) throw new JSONException("Missing scheduling horizon");
        var unique = new LinkedHashMap<String, Alert>();
        var schedule = json.getJSONArray("alarms");
        for (int i = 0; i < schedule.length(); i++) {
            var row = schedule.getJSONObject(i);
            String id = string(row, "id");
            long at = number(row, "at");
            UUID item = UUID.fromString(string(row, "item_id"));
            if (id.isEmpty() || at <= 0 || at > through) throw new JSONException("Invalid alarm");
            var alert = new Alert(id, number(row, "revision"), at, string(row, "title"), string(row, "body"), item);
            Alert previous = unique.put(id, alert);
            if (previous != null && !previous.equals(alert)) throw new JSONException("Inconsistent alarm ID");
        }
        var alarms = new ArrayList<>(unique.values());
        alarms.sort(Comparator.comparingLong(Alert::at));
        return new AlarmQueue(enabled, refreshed, through, Collections.unmodifiableList(alarms));
    }

    String encode() throws JSONException {
        var alarms = new JSONArray();
        for (Alert alarm : pending) {
            alarms.put(new JSONObject().put("id", alarm.id()).put("revision", alarm.revision())
                    .put("at", alarm.at()).put("title", alarm.title())
                    .put("body", alarm.body()).put("item_id", alarm.item().toString()));
        }
        return new JSONObject().put("enabled", enabled).put("through", through)
                .put("alarms", alarms).toString();
    }

    Change advance(long now) {
        if (!enabled) return new Change(this, Collections.emptyList());
        int end = 0;
        while (end < pending.size() && pending.get(end).at <= now) end++;
        if (end == 0) return new Change(this, Collections.emptyList());
        var next = new AlarmQueue(true, refreshed, through, pending.subList(end, pending.size()));
        int first = 0;
        while (first < end && pending.get(first).at < now - LATE_WINDOW_MS) first++;
        return new Change(next, pending.subList(first, end));
    }

    // Android can delay a trigger until a refresh has already started. Dispatch a pending
    // trigger once, unless the new schedule moved it or paused all alerts. On resume,
    // only arm future notifications, even if older ones arrived in the new snapshot.
    Change replace(AlarmQueue snapshot, long now) {
        if (!snapshot.enabled) return new Change(snapshot, Collections.emptyList());
        var incoming = snapshot.advance(now);
        var due = new LinkedHashMap<String, Alert>();
        if (enabled) {
            for (Alert previous : advance(now).due) due.put(previous.id, previous);
            for (Alert future : incoming.next.pending) due.remove(future.id);
            // An edit may have changed the title or reminder details right as this fired.
            for (Alert updated : incoming.due) {
                var prior = due.get(updated.id);
                if (prior != null && updated.revision > prior.revision) due.put(updated.id, updated);
            }
        }
        return new Change(incoming.next, new ArrayList<>(due.values()));
    }

    long nextTime() {
        return enabled && !pending.isEmpty() ? pending.get(0).at : 0;
    }
}
