package dev.planner.app;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** The opaque replica is UTF-8. Never reserialize persisted numbers or pending requests in Java. */
final class Engine {
    static {
        System.loadLibrary("planner_offline");
    }

    private static native byte[] run(byte[] request);

    static final class Failure extends IOException {
        final JSONObject error;

        Failure(JSONObject error) {
            super(error.optString("message", "Planner could not complete this change."));
            this.error = error;
        }
    }

    record Transition(byte[] state, JSONObject status, Object result) {
        JSONObject object() {
            return result instanceof JSONObject json ? json : null;
        }
    }

    static Transition apply(byte[] state, String op, JSONObject arg) throws JSONException, IOException {
        // Leave the state last so a large snapshot never needs a Java string or a JSON tree.
        byte[] prefix = ("{\"op\":" + JSONObject.quote(op) + ",\"now\":" + System.currentTimeMillis()
                + ",\"arg\":" + arg + ",\"state\":").getBytes(StandardCharsets.UTF_8);
        if (state == null) state = "null".getBytes(StandardCharsets.US_ASCII);
        byte[] input = Arrays.copyOf(prefix, prefix.length + state.length + 1);
        System.arraycopy(state, 0, input, prefix.length, state.length);
        input[input.length - 1] = '}';
        byte[] response = run(input);
        if (response == null) throw new IOException("No response from the local planner.");
        int split = 0;
        while (split < response.length && response[split] != '\n') split++;
        JSONObject header = new JSONObject(new String(response, 0, split, StandardCharsets.UTF_8));
        if (header.has("error")) throw new Failure(header.getJSONObject("error"));
        boolean dirty = split < response.length;
        return new Transition(dirty ? Arrays.copyOfRange(response, split + 1, response.length) : null,
                dirty ? header.getJSONObject("status") : null, header.opt("result"));
    }
}
