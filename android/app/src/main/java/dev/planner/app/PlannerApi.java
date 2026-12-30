package dev.planner.app;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import java.util.function.LongConsumer;
import java.util.regex.Pattern;

/** Native calls never follow redirects, even during verification. */
final class PlannerApi {
    record Identity(String id, String token) {
        @Override public String toString() { return id; }
    }

    static final class Rejected extends IOException {
        final int status;
        final JSONObject error;
        Rejected(int status, JSONObject error) {
            super("Planner returned HTTP " + status);
            this.status = status;
            this.error = error;
        }
        String code() { return error == null ? "" : error.optString("code"); }
    }

    static URI origin(String value) {
        var uri = URI.create(value.trim());
        if (uri.getRawQuery() != null || uri.getRawFragment() != null
                || !"".equals(uri.getRawPath()) && !"/".equals(uri.getRawPath())) {
            throw new IllegalArgumentException();
        }
        return authority(uri);
    }

    private static URI authority(URI uri) {
        var host = uri.getHost();
        int port = uri.getPort();
        if (host == null || host.contains("%") || uri.getRawUserInfo() != null || uri.getRawAuthority().endsWith(":")
                || port == 0 || port > 65535 || uri.getScheme() == null) {
            throw new IllegalArgumentException();
        }
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) throw new IllegalArgumentException();
        int standard = "http".equals(scheme) ? 80 : 443;
        return URI.create(scheme + "://" + host.toLowerCase(Locale.ROOT)
                + ((port < 0 || port == standard) ? "" : ":" + port));
    }

    static boolean sameOrigin(URI origin, String resource) {
        try {
            return origin.equals(authority(URI.create(resource)));
        } catch (IllegalArgumentException invalid) {
            return false;
        }
    }

    private record Response(String cookie, String body) { }

    private static Response request(URI origin, String path, String token, String payload) throws IOException {
        return request(origin, path, token, payload, null);
    }

    private static Response request(URI origin, String path, String token, String payload, String operation)
            throws IOException {
        boolean probe = path.equals("/api/sync/verify");
        // The native client uses bearer headers only. Never allow an ambient cookie jar
        // to add credentials to a check of a previously unknown address.
        if (probe && (token != null || java.net.CookieHandler.getDefault() != null)) throw new IOException();
        long started = System.nanoTime();
        HttpURLConnection call = HttpRoute.connect(origin, path);
        try {
            call.setInstanceFollowRedirects(false);
            call.setUseCaches(false);
            call.setReadTimeout(probe ? 4_000 : 12_000);
            call.setConnectTimeout(probe ? 4_000 : 8_000);
            call.setRequestProperty("Accept", "application/json");
            if (token != null) call.setRequestProperty("Authorization", "Bearer " + token);
            if (payload != null) {
                call.setRequestMethod("POST");
                call.setRequestProperty("X-Planner", "1");
                call.setRequestProperty("Content-Type", "application/json");
                call.setDoOutput(true);
                byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
                if (operation != null) {
                    call.setRequestProperty("X-Planner-Operation", operation);
                    call.setRequestProperty("X-Planner-SHA256", digest(bytes));
                }
                call.setFixedLengthStreamingMode(bytes.length);
                try (var out = call.getOutputStream()) { out.write(bytes); }
            }
            int status = call.getResponseCode();
            if (probe && status != 200) throw new Rejected(status, null);
            if (status < 200 || status >= 300) throw rejected(call, status);
            try (InputStream in = call.getInputStream(); var bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int size;
                while ((size = in.read(buffer)) != -1) {
                    if (probe && (bytes.size() + size > 4096 || System.nanoTime() - started > 8_000_000_000L)) {
                        throw new AddressProof.Failure("Couldn’t verify this Planner server.");
                    }
                    bytes.write(buffer, 0, size);
                }
                return new Response(call.getHeaderField("Set-Cookie"), bytes.toString("UTF-8"));
            }
        } finally {
            HttpRoute.close(call);
        }
    }

    static JSONObject addressCheck(URI origin, JSONObject proof) throws IOException, JSONException {
        String reply = request(origin, "/api/sync/verify", null, proof.toString()).body.trim();
        // The server returns exactly one flat object containing UUID, hex, integer and boolean.
        // Keep deeply nested responses away from Android's recursive JSON parser.
        if (!reply.matches("\\{[^{}\\[\\]]*\\}")) throw new JSONException("Invalid verification response");
        return new JSONObject(reply);
    }

    static Identity pair(URI origin, String name, String code) throws IOException, JSONException {
        var body = new JSONObject().put("native", true).put("name", name).put("code", code);
        var response = new JSONObject(request(origin, "/api/pair", null, body.toString()).body);
        String id = response.getString("id");
        String token = response.getString("token");
        if (!UUID.fromString(id).toString().equals(id) || !token.matches("[!-~]+")) {
            throw new JSONException("Invalid pairing response");
        }
        return new Identity(id, token);
    }

    static String session(URI origin, String token) throws IOException {
        String cookie = request(origin, "/api/session", token, "{}").cookie;
        if (cookie == null || cookie.isEmpty()) throw new IOException("Missing session cookie");
        return cookie;
    }

    static String alarms(URI origin, String token) throws IOException {
        return request(origin, "/api/alarms", token, null).body;
    }

    static void revoke(URI origin, Identity device) throws IOException, JSONException {
        request(origin, "/api/revoke", device.token, new JSONObject().put("id", device.id).toString());
    }

    private static String digest(byte[] bytes) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(bytes);
            StringBuilder out = new StringBuilder();
            for (byte b : hash) out.append(Character.forDigit((b & 255) >>> 4, 16)).append(Character.forDigit(b & 15, 16));
            return out.toString();
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static Rejected rejected(HttpURLConnection call, int status) {
        JSONObject error = null;
        try (var input = call.getErrorStream()) {
            if (input != null) {
                var out = new ByteArrayOutputStream();
                byte[] buffer = new byte[4096];
                int size;
                while (out.size() < 1024 * 1024 && (size = input.read(buffer)) >= 0) out.write(buffer, 0, size);
                error = new JSONObject(out.toString("UTF-8")).optJSONObject("error");
            }
        } catch (IOException | JSONException ignored) {
            // A proxy or a lost response is never evidence of a definitive rejection.
        }
        return new Rejected(status, error);
    }

    private static final Set<String> OWNER = Set.of("/api/agents", "/api/grants", "/api/codes", "/api/revoke");

    static JSONObject admin(URI origin, Identity owner, String path, JSONObject body) throws IOException, JSONException {
        boolean allowed = body == null
                ? path.equals("/api/access") || path.matches("/api/activity([?]before=[0-9]{1,19})?")
                : OWNER.contains(path);
        if (!allowed) throw new IOException("Unknown owner action");
        return new JSONObject(request(origin, path, owner.token, body == null ? null : body.toString()).body);
    }

    static final Pattern EVENT_ID = Pattern.compile("[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}");
    private static final Set<String> DISPLAY_ACTIONS = Set.of("offer", "open", "opened", "dismiss", "unavailable");

    static JSONObject display(URI origin, Identity device, JSONObject body) throws IOException, JSONException {
        if (body.length() != 2 || !(body.opt("request_id") instanceof String id) || !EVENT_ID.matcher(id).matches()
                || !(body.opt("action") instanceof String action) || !DISPLAY_ACTIONS.contains(action)) {
            throw new JSONException("Invalid display request");
        }
        var result = new JSONObject(request(origin, "/api/display", device.token, body.toString()).body);
        if (result.length() != 0 && (result.length() != 1 || !result.has("target")
                || !result.isNull("target") && result.optJSONObject("target") == null)) {
            throw new JSONException("Invalid display response");
        }
        return result;
    }

    static void selection(URI origin, Identity device, TaskSelection.Report report, JSONObject status)
            throws IOException, JSONException {
        try {
            String result = request(origin, "/api/selection", device.token, report.body(status).toString()).body;
            if (new JSONObject(result).length() != 0) throw new JSONException("Invalid selection response");
        } catch (Rejected rejection) {
            // A replacement stream may have withdrawn the previous departure
            // before the phone receives its new source.
            if (report.action().equals("return") && rejection.status == 409
                    && rejection.code().equals("selection_expired")) return;
            throw rejection;
        }
    }

    static JSONObject pull(URI origin, Identity device, JSONObject cursor) throws IOException, JSONException {
        String path = "/api/sync/pull";
        if (cursor != null && !cursor.isNull("after")) {
            path += "?after=" + cursor.getLong("after") + "&format=" + cursor.getLong("format")
                    + "&epoch=" + UUID.fromString(cursor.getString("epoch"));
        }
        var snapshot = new JSONObject(request(origin, path, device.token, null).body);
        if (!device.id.equals(snapshot.getString("device_id")) || !snapshot.getBoolean("complete")) {
            throw new IOException("Unexpected pull response");
        }
        return snapshot;
    }

    static JSONObject send(URI origin, Identity device, String bytes, String operation, boolean settle)
            throws IOException, JSONException {
        String path = settle ? "/api/sync/settle" : "/api/sync/push";
        return new JSONObject(request(origin, path, device.token, bytes, operation).body);
    }

    // A signal is only a hint. The authenticated pull always checks the durable cursor.
    static final class Events implements AutoCloseable {
        private volatile HttpURLConnection stream;
        private volatile boolean stopped;
        private volatile String latestDisplay;

        boolean currentDisplay(String id) {
            return !stopped && id != null && id.equals(latestDisplay);
        }

        void listen(URI origin, Identity device, LongConsumer signal, BiConsumer<String, String> hints) throws IOException {
            String path = "/api/sync/events" + (hints == null ? "" : "?display=6&selection=1");
            var call = HttpRoute.connect(origin, path);
            stream = call;
            try {
                if (stopped) return;
                call.setConnectTimeout(8000);
                call.setReadTimeout(40000);
                call.setUseCaches(false);
                call.setInstanceFollowRedirects(false);
                call.setRequestProperty("Accept", "text/event-stream");
                call.setRequestProperty("Authorization", "Bearer " + device.token);
                int status = call.getResponseCode();
                if (status != 200) throw rejected(call, status);
                try (var in = new BufferedReader(new InputStreamReader(call.getInputStream(), StandardCharsets.UTF_8))) {
                    read(in, signal, hints);
                }
            } finally {
                latestDisplay = null;
                stream = null;
                HttpRoute.close(call);
            }
        }

        // Dispatch only complete events. A named event cannot signal a sync or revoke the device.
        private void read(BufferedReader in, LongConsumer signal, BiConsumer<String, String> hints) throws IOException {
            String event = "", data = null, line;
            while (!stopped && (line = in.readLine()) != null) {
                if (line.startsWith("event:")) {
                    event = line.substring(line.startsWith("event: ") ? 7 : 6);
                } else if (line.startsWith("data:")) {
                    // Planner's hints are all single-line values. Reject split or duplicate payloads.
                    data = data == null ? line.substring(line.startsWith("data: ") ? 6 : 5) : "";
                } else if (line.isEmpty() && !stopped) {
                    if (!event.isEmpty() && hints != null && data != null) {
                        boolean uuid = EVENT_ID.matcher(data).matches();
                        if (event.equals("display") && uuid) {
                            latestDisplay = data;
                            hints.accept(event, data);
                        } else if (uuid && (event.equals("selection") || event.equals("selection_read"))) {
                            hints.accept(event, data);
                        } else if (event.equals("selection") && (data.equals("off") || data.equals("superseded"))) {
                            hints.accept(event, "off");
                        }
                    } else if (event.isEmpty() && data != null) {
                        if (data.equals("revoked")) {
                            latestDisplay = null;
                            signal.accept(-1);
                            return;
                        }
                        try {
                            signal.accept(Long.parseLong(data));
                        } catch (NumberFormatException badEvent) {
                            throw new IOException("Invalid Planner event");
                        }
                    }
                    event = "";
                    data = null;
                }
            }
        }

        @Override public void close() {
            stopped = true;
            var call = stream;
            if (call != null) call.disconnect();
        }
    }
}
