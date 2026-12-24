package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

/** One loaded Planner document's selection. State transitions run on the UI thread.
 * Only a server request or leaving the app can publish the local mirror. */
final class TaskSelection {
    record Rows(List<String> tasks, String day, int hidden, long generation) {
        static final Rows EMPTY = new Rows(List.of(), null, 0, -1);

        boolean empty() { return tasks.isEmpty() && hidden == 0; }

        // The page supplies IDs only. A server source, cursor or request ID must never
        // come from the WebView. Validate on the codec worker before changing the mirror.
        static Rows parse(JSONObject body) throws JSONException {
            var tasks = body.getJSONArray("tasks");
            var ids = new ArrayList<String>(tasks.length());
            for (int i = 0; i < tasks.length(); i++) {
                if (!(tasks.get(i) instanceof String id) || !PlannerApi.EVENT_ID.matcher(id).matches()) {
                    throw new JSONException("Invalid selected task");
                }
                ids.add(id);
            }
            String day = body.has("day") ? body.getString("day") : null;
            if (day != null && !day.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) throw new JSONException("Invalid day");
            var generation = body.get("generation");
            var hidden = body.has("hidden_count") ? body.get("hidden_count") : 0;
            if (!(generation instanceof Integer || generation instanceof Long) || body.getLong("generation") < 0
                    || !(hidden instanceof Integer count) || count < 0
                    || body.length() != 2 + (day == null ? 0 : 1) + (body.has("hidden_count") ? 1 : 0)) {
                throw new JSONException("Invalid task selection");
            }
            return new Rows(List.copyOf(ids), day, count, body.getLong("generation"));
        }
    }

    record Report(String source, long sequence, String request, Rows rows) {
        JSONObject body(JSONObject status) throws JSONException {
            // A local generation identifies what the owner saw. Only the server cursor
            // of that same clean replica can be used to check the selected revisions.
            boolean clean = status != null && status.optLong("generation", -1) == rows.generation
                    && status.optLong("after") > 0 && status.optInt("pending", -1) == 0
                    && status.optInt("blocked", -1) == 0 && !status.optBoolean("in_flight", true)
                    && !status.optBoolean("awaiting_pull", true)
                    && status.optJSONArray("conflicts") != null && status.optJSONArray("conflicts").length() == 0;
            return new JSONObject().put("source", source).put("sequence", sequence)
                    .put("action", request == null ? "leave" : "reply").put("request_id", request)
                    .put("tasks", new JSONArray(rows.tasks)).put("day", rows.day).put("hidden_count", rows.hidden)
                    .put("pending", !clean && !rows.tasks.isEmpty()).put("after", clean ? status.getLong("after") : null);
        }
    }

    private final BiConsumer<Boolean, Boolean> status;
    private Rows rows = Rows.EMPTY;
    private String source, deferredRead;
    private boolean fresh;
    private long sequence;
    private Consumer<Report> send;
    private boolean enabled, away, shared, warned;
    private long departureGeneration;
    private volatile Report latest;

    TaskSelection(BiConsumer<Boolean, Boolean> status) { this.status = status; }

    String source() { return source; }

    void connect(String token, Consumer<Report> publish) {
        returning();
        sequence = 0;
        source = token;
        send = publish;
        enabled = true;
        away = shared = warned = false;
        status.accept(true, false);
    }

    void disable() {
        rows = Rows.EMPTY;
        enabled = shared = warned = false;
        returning();
        status.accept(false, false);
    }

    // A fresh screen subscription withdraws any departure on the server.
    // Avoid warning on every resume while the connection is being established.
    void returning() {
        latest = null;
        source = deferredRead = null;
        send = null;
        away = fresh = false;
    }

    void disconnect() {
        returning();
        if (shared || !rows.empty()) warn(true);
    }

    void mirror(Rows next) {
        if (!enabled || fresh && rows.equals(next)) return;
        rows = next;
        fresh = send != null;
        if (!fresh && (shared || !rows.empty())) warn(true);
        if (deferredRead != null) {
            publish(deferredRead);
            deferredRead = null;
        }
        // A last tap may still be crossing the message port when onPause runs.
        // A later sync while away must not silently revise a previous handoff.
        if (away && (rows.generation == departureGeneration || rows.empty() && rows.generation == 0)) publish(null);
    }

    void read(String request) {
        if (away || send == null) return;
        // On grant or resume, selection_read can immediately follow selection.
        // Wait for React to mirror its current rows, even if the selection is empty.
        if (fresh) publish(request);
        else deferredRead = request;
    }

    void leave(long generation) {
        if (away) return;
        away = true;
        deferredRead = null;
        departureGeneration = generation;
        if (fresh) publish(null);
    }

    private void publish(String request) {
        if (send == null || (request == null && rows.empty() && (latest == null || latest.rows.empty()))) return;
        if (request == null && !rows.empty()) shared = true;
        latest = new Report(source, ++sequence, request, rows);
        send.accept(latest);
    }

    boolean current(Report report) { return report == latest; }

    void completed(Report report, boolean success) {
        if (current(report)) warn(!success);
    }

    private void warn(boolean value) {
        if (enabled && warned != value) {
            warned = value;
            status.accept(true, value);
        }
    }
}
