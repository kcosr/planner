package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/** Validated, time-ordered triggers from the working plan or the pre-upgrade queue. */
record AlarmQueue(boolean enabled, long refreshed, long through, List<Alert> pending) {
    static final long LATE_WINDOW_MS = TimeUnit.MINUTES.toMillis(30);
    private static final long CHECK_MS = TimeUnit.MINUTES.toMillis(1);
    private static final long RETENTION_MS = TimeUnit.DAYS.toMillis(30);
    static final AlarmQueue EMPTY = new AlarmQueue(false, 0, 0, Collections.emptyList());
    /**
     * What a notification can offer for this kind of alert. Only the offline
     * engine provides it. A queue saved before that upgrade has none.
     */
    record Work(String kind, String day, UUID plan, String primary, long start, String basis) {
        static Work read(JSONObject row) throws JSONException {
            if (!row.has("basis")) return null;
            return new Work(string(row, "kind"), string(row, "day"),
                    row.isNull("plan_id") ? null : UUID.fromString(string(row, "plan_id")),
                    row.isNull("primary") ? null : string(row, "primary"),
                    row.isNull("at_start") ? 0 : number(row, "at_start"),
                    row.getJSONObject("basis").toString());
        }

        void write(JSONObject row) throws JSONException {
            row.put("kind", kind).put("day", day).put("plan_id", plan == null ? JSONObject.NULL : plan.toString())
                    .put("primary", primary == null ? JSONObject.NULL : primary)
                    .put("at_start", start == 0 ? JSONObject.NULL : start).put("basis", new JSONObject(basis));
        }
    }

    record Alert(String id, long revision, long at, String title, String body, UUID item, Work work) {
        Key key() {
            return new Key(id, at);
        }

        JSONObject json() throws JSONException {
            var row = new JSONObject().put("id", id).put("revision", revision).put("at", at)
                    .put("title", title).put("body", body).put("item_id", item.toString());
            if (work != null) work.write(row);
            return row;
        }

        /** Snoozing until the start is on offer only while that is ahead. */
        boolean ahead(long now) {
            return work != null && work.start > now;
        }

        // An open notification needs an update only when something it shows
        // or acts on changes. A new revision alone is not a reason. A title has
        // no length limit but an Intent or notification does, so keep a digest.
        String face(long now) {
            String shown = title + "\n" + body + "\n" + work + "\n" + ahead(now);
            return UUID.nameUUIDFromBytes(shown.getBytes(StandardCharsets.UTF_8)).toString();
        }

        /** Enough to open the choices. They read the full title from the plan. */
        JSONObject brief() throws JSONException {
            int end = Math.min(title.length(), 200);
            if (end < title.length() && Character.isHighSurrogate(title.charAt(end - 1))) end--;
            return new JSONObject().put("id", id).put("at", at).put("item_id", item.toString())
                    .put("title", title.substring(0, end)).put("body", body);
        }
    }

    // The trigger ID survives a snooze. Its effective time changes. An edit to
    // the title or an unrelated revision must never give it a second delivery.
    record Key(String id, long at) {
        private static String prefix(String plan) {
            return plan.length() + ":" + plan + ":";
        }

        String tag(String plan) {
            return prefix(plan) + at + ":" + id;
        }

        // Identify an open notification after a restart. Null for another plan.
        static Key read(String tag, String plan) {
            if (tag == null || !tag.startsWith(prefix(plan))) return null;
            String key = tag.substring(prefix(plan).length());
            int split = key.indexOf(':');
            try {
                return split < 0 ? null : new Key(key.substring(split + 1), Long.parseLong(key.substring(0, split)));
            } catch (NumberFormatException malformed) {
                return null;
            }
        }
    }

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
        return read(new JSONObject(source), refreshed);
    }

    static AlarmQueue read(JSONObject json, long refreshed) throws JSONException {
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
            var alert = new Alert(id, number(row, "revision"), at, string(row, "title"), string(row, "body"),
                    item, Work.read(row));
            Alert previous = unique.put(id, alert);
            if (previous != null && !previous.equals(alert)) throw new JSONException("Inconsistent alarm ID");
        }
        var alarms = new ArrayList<>(unique.values());
        alarms.sort(Comparator.comparingLong(Alert::at));
        return new AlarmQueue(enabled, refreshed, through, Collections.unmodifiableList(alarms));
    }

    private JSONObject json() throws JSONException {
        var alarms = new JSONArray();
        for (Alert alarm : pending) alarms.put(alarm.json());
        return new JSONObject().put("enabled", enabled).put("through", through).put("alarms", alarms);
    }

    String encode() throws JSONException {
        return json().toString();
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

    // A forward-only /api/alarms response omits delayed triggers. The local
    // scheduler below requests the full late window and can verify each one.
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

    // The engine was asked about every open notification, even one older than
    // the delivery window. A missing alert was moved, handled or deleted.
    Map<Key, Alert> valid() {
        var alerts = new HashMap<Key, Alert>();
        for (Alert alert : pending) alerts.put(alert.key(), alert);
        return alerts;
    }

    /** When one of these open notifications next has to drop a choice, or 0. */
    long expiry(Set<Key> open, long now) {
        return pending.stream().filter(alert -> open.contains(alert.key()) && alert.ahead(now))
                .mapToLong(alert -> alert.work.start).min().orElse(0);
    }

    /** One durable namespace. Due entries stay pending until Android has accepted
     * the post. On a retry the caller also checks the active notification tags. */
    record Ledger(String plan, AlarmQueue queue, long cutoff, Set<Key> consumed) {
        static Ledger start(String plan, AlarmQueue queue) {
            return new Ledger(plan, queue, 0, Collections.emptySet());
        }

        String encode() throws JSONException {
            var keys = new JSONArray();
            for (Key key : consumed) keys.put(new JSONArray().put(key.id).put(key.at));
            return queue.json().put("plan", plan).put("refreshed", queue.refreshed)
                    .put("cutoff", cutoff).put("consumed", keys).toString();
        }

        static Ledger read(String source) throws JSONException {
            var json = new JSONObject(source);
            var queue = AlarmQueue.read(json, number(json, "refreshed"));
            var consumed = new HashSet<Key>();
            var keys = json.getJSONArray("consumed");
            for (int i = 0; i < keys.length(); i++) {
                var key = keys.getJSONArray(i);
                consumed.add(new Key(key.getString(0), key.getLong(1)));
            }
            return new Ledger(string(json, "plan"), queue, number(json, "cutoff"), consumed);
        }

        // Only the first validated download for this very registration may
        // inherit consumption from the old phone queue.
        Ledger bind(String active, String upgrade) {
            if (plan.equals(active)) return this;
            if (plan.equals(upgrade)) return new Ledger(active, queue, cutoff, consumed);
            return start(active, EMPTY);
        }

        /**
         * What to confirm with the plan besides its schedule: each open
         * notification, and each alert that is due but not delivered. A sync
         * that ran first drops a snooze which came due offline, although this
         * phone still has to ring for it. Include any that come due during the
         * check. A trigger has one current time, so the latest one counts.
         */
        JSONArray confirm(Collection<Key> open, long now) throws JSONException {
            var latest = new LinkedHashMap<String, Long>();
            for (Key key : open) latest.merge(key.id, key.at, Math::max);
            if (queue.enabled) for (Alert alert : queue.pending) {
                if (alert.at < now - LATE_WINDOW_MS || alert.at > now + CHECK_MS || consumed.contains(alert.key())) continue;
                latest.merge(alert.id, alert.at, Math::max);
            }
            var active = new JSONArray();
            for (var key : latest.entrySet()) {
                active.put(new JSONObject().put("id", key.getKey()).put("at", key.getValue()));
            }
            return active;
        }

        Delivery evaluate(AlarmQueue current, long started, long now, long since) {
            var retained = new HashSet<Key>();
            for (Key key : consumed) {
                if (key.at >= now - RETENTION_MS) retained.add(key);
            }
            // Don't replay alerts on first activation, after a pause, or after
            // background delivery was disabled. A clock correction can move
            // the start of a new schedule earlier than the old cutoff.
            long floor = queue.enabled ? Math.min(cutoff, started) : started;
            floor = Math.max(floor, since);
            var expected = new HashSet<Key>();
            for (Alert alert : queue.advance(now).due) expected.add(alert.key());

            var pending = new ArrayList<Alert>();
            if (current.enabled) {
                for (Alert alert : current.pending) {
                    if (alert.at < floor || alert.at < now - LATE_WINDOW_MS || retained.contains(alert.key())) continue;
                    // A new edit can introduce past times. Within the prior
                    // horizon only a previously pending trigger can be late.
                    if (alert.at < started && alert.at <= queue.through && !expected.contains(alert.key())) continue;
                    pending.add(alert);
                }
            }
            var validated = new AlarmQueue(current.enabled, now, current.through, pending);
            var staged = new Ledger(plan, validated, floor, retained);
            return new Delivery(staged, validated.advance(now));
        }
    }

    record Delivery(Ledger staged, Change change) {
        Ledger complete() {
            if (change.due.isEmpty()) return staged;
            var consumed = new HashSet<>(staged.consumed);
            for (Alert alert : change.due) consumed.add(alert.key());
            return new Ledger(staged.plan, change.next, staged.cutoff, consumed);
        }

        boolean alreadyPosted(Alert alert, Set<String> active, String upgrade) {
            return active.contains(alert.key().tag(staged.plan))
                    || (upgrade != null && active.contains(alert.key().tag(upgrade)));
        }

        // The same wake advances the horizon even on a phone with no nearby
        // appointments. Leave a day of overlap for delayed Android wakeups.
        // An open notification can need an update before the next alert.
        long wake(boolean setup, long expiry) {
            long next = change.next.nextTime();
            if (expiry != 0 && (next == 0 || expiry < next)) next = expiry;
            if (setup || !change.next.enabled) return next;
            long roll = change.next.through - TimeUnit.DAYS.toMillis(1);
            if (roll <= change.next.refreshed) roll = change.next.through;
            return next == 0 ? roll : Math.min(next, roll);
        }
    }
}
