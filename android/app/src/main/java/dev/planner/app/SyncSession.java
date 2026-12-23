package dev.planner.app;

import org.json.JSONObject;

import java.net.URI;
import java.util.Set;

/**
 * One worker drains a device. Each call into the writer is a short transition
 * on the latest generation. Never hold a database transaction over HTTP.
 */
final class SyncSession {
    interface Writer {
        // Gate the next transmission, never the local commit of a received reply.
        default boolean online() { return true; }
        JSONObject status() throws Exception;
        Object apply(String operation, JSONObject arg) throws Exception;
    }

    private final URI origin;
    private final PlannerApi.Identity credentials;
    private final Writer writer;

    SyncSession(URI origin, PlannerApi.Identity credentials, Writer writer) {
        this.origin = origin;
        this.credentials = credentials;
        this.writer = writer;
    }

    // Run in bounded turns to let unpair and interactive management work proceed.
    boolean drain() throws Exception {
        JSONObject cursor = writer.status();
        boolean flight = cursor != null && cursor.optBoolean("in_flight");
        String previous = "";
        for (int count = 0; count < 32; count++) {
            if (!writer.online()) return false;
            if (!flight) {
                JSONObject data = PlannerApi.pull(origin, credentials, cursor);
                boolean unchanged = cursor != null && !cursor.optBoolean("awaiting_pull")
                        && !data.isNull("after") && data.getLong("after") == cursor.getLong("after")
                        && data.getLong("seq") == cursor.getLong("after")
                        && data.getString("epoch").equals(cursor.getString("epoch"))
                        && data.getLong("format") == cursor.getLong("format")
                        && data.getLong("protocol") == cursor.getLong("protocol");
                if (unchanged && previous.equals("conflict")) {
                    if (!writer.online()) return false;
                    data = PlannerApi.pull(origin, credentials, null);
                    unchanged = false;
                }
                if (!unchanged) writer.apply("pull", data);
            }
            flight = false;
            cursor = writer.status();
            if (cursor.getInt("pending") == 0) return true;
            if (!writer.online()) return false;
            Object next = writer.apply("attempt", new JSONObject());
            if (next == null || next == JSONObject.NULL) return true;
            String bytes = (String) next;
            String id = new JSONObject(bytes).getString("operation_id");
            var outcome = new JSONObject().put("operation_id", id);
            previous = "";
            if (!writer.online()) return false;
            boolean settling = false;
            try {
                JSONObject receipt;
                try {
                    receipt = PlannerApi.send(origin, credentials, bytes, id, false);
                } catch (PlannerApi.Rejected problem) {
                    if (!problem.code().equals("wrong_format")) throw problem;
                    // A mismatched server may still have accepted an earlier delivery.
                    if (!writer.online()) return false;
                    settling = true;
                    receipt = PlannerApi.send(origin, credentials, bytes, id, true);
                }
                outcome.put("receipt", receipt);
            } catch (PlannerApi.Rejected problem) {
                JSONObject details = problem.error == null ? null : problem.error.optJSONObject("details");
                boolean settled = settling && details != null && details.optBoolean("settled");
                if (settling && problem.status == 404
                        || problem.code().equals("wrong_format") && !settled
                        || problem.status < 400 || problem.status >= 500 || problem.status == 401
                        || problem.error == null || problem.error.optBoolean("retryable")
                        || Set.of("", "wrong_epoch", "rollback", "unauthorized", "operation_mismatch",
                                "forbidden", "storage_error", "internal").contains(problem.code())) {
                    throw problem;
                }
                previous = problem.code();
                outcome.put("error", problem.error);
            }
            writer.apply("receipt", outcome);
            cursor = writer.status();
        }
        return false;
    }

    static boolean needsVerification(Exception e) {
        if (e instanceof PlannerApi.Rejected rejection && rejection.status == 401) return true;
        String reason = e instanceof PlannerApi.Rejected rejection ? rejection.code()
                : e instanceof Engine.Failure f ? f.error.optString("code") : "";
        return reason.equals("wrong_epoch") || reason.equals("rollback") || reason.equals("unauthorized");
    }
}
