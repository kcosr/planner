package dev.planner.app;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.UUID;

/** A single loaded document owns its incoming chunks and one-use response URLs. */
final class PlannerMessages {
    static final int CHUNK = 32 * 1024;
    private static final int MAX_FRAME = 6 * CHUNK + 1024; // JSON escaping can expand a single code unit sixfold.
    static final long LIFETIME_MS = 60_000;
    private final HashMap<String, Pending> uploads = new HashMap<>();
    private final HashMap<String, Download> downloads = new HashMap<>();
    private record Pending(StringBuilder value, long expires) {}
    private record Download(byte[] bytes, long expires) {}
    record Request(String id, String method, JSONObject body) {}

    // Run on the codec worker. Offsets refer to UTF-16 code units in the original JSON.
    Request receive(String wire, long now) {
        String id = null;
        try {
            if (wire == null || wire.length() > MAX_FRAME) return null;
            JSONObject msg = new JSONObject(wire);
            if (!(msg.get("id") instanceof String value) || !value.matches("[A-Za-z0-9_.-]{1,128}")) return null;
            id = value;
            if (msg.has("chunk")) {
                Pending previous = uploads.remove(id);
                if (!(msg.get("offset") instanceof Integer offset) || !(msg.get("done") instanceof Boolean done)
                        || !(msg.get("chunk") instanceof String chunk) || chunk.isEmpty() || chunk.length() > CHUNK
                        || (previous != null && previous.expires <= now)) throw new JSONException("Invalid chunk");
                StringBuilder combined = previous == null ? new StringBuilder() : previous.value;
                if (combined.length() != offset) throw new JSONException("Out of sequence");
                combined.append(chunk);
                if (!done) {
                    uploads.put(id, new Pending(combined, now + LIFETIME_MS));
                    return null;
                }
                msg = new JSONObject(combined.toString());
                if (!id.equals(msg.get("id"))) throw new JSONException("ID mismatch");
            } else if (uploads.remove(id) != null) throw new JSONException("Duplicate ID");
            if (!(msg.get("method") instanceof String method) || !(msg.get("body") instanceof JSONObject body)) {
                throw new JSONException("Invalid request");
            }
            return new Request(id, method, body);
        } catch (JSONException invalid) {
            if (id == null) return null;
            uploads.remove(id);
            return new Request(id, "", null);
        }
    }

    // Never send a large, unbounded string through the WebView message port. Responses can
    // include long notes or a full initial plan. Keep the bytes only until the first GET.
    String reply(String id, JSONObject response, long now) throws JSONException {
        String json = response.put("id", id).toString();
        if (json.length() <= CHUNK) return json;
        String path = "/read/" + UUID.randomUUID();
        Download content = new Download(json.getBytes(StandardCharsets.UTF_8), now + LIFETIME_MS);
        synchronized (downloads) {
            downloads.put(path, content);
        }
        return new JSONObject().put("id", id).put("stream", path).toString();
    }

    ByteArrayInputStream open(String path, long now) {
        Download file;
        synchronized (downloads) {
            file = downloads.remove(path);
        }
        return file == null || file.expires <= now ? null : new ByteArrayInputStream(file.bytes);
    }

    boolean pending() {
        synchronized (downloads) {
            return !uploads.isEmpty() || !downloads.isEmpty();
        }
    }

    void expire(long now) {
        uploads.values().removeIf(file -> file.expires <= now);
        synchronized (downloads) {
            downloads.values().removeIf(file -> file.expires <= now);
        }
    }
}
