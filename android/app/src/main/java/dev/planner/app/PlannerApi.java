package dev.planner.app;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.UUID;

/** Native calls always go to the paired origin, without following redirects. */
final class PlannerApi {
    record Identity(String id, String token) {
        @Override public String toString() { return id; }
    }

    static final class Rejected extends IOException {
        final int status;
        Rejected(int status) { super("Planner returned HTTP " + status); this.status = status; }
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
        HttpURLConnection call = (HttpURLConnection) origin.resolve(path).toURL().openConnection();
        try {
            call.setInstanceFollowRedirects(false);
            call.setUseCaches(false);
            call.setReadTimeout(12_000);
            call.setConnectTimeout(8_000);
            call.setRequestProperty("Accept", "application/json");
            if (token != null) call.setRequestProperty("Authorization", "Bearer " + token);
            if (payload != null) {
                call.setRequestMethod("POST");
                call.setRequestProperty("X-Planner", "1");
                call.setRequestProperty("Content-Type", "application/json");
                call.setDoOutput(true);
                byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
                call.setFixedLengthStreamingMode(bytes.length);
                try (var out = call.getOutputStream()) { out.write(bytes); }
            }
            int status = call.getResponseCode();
            if (status < 200 || status >= 300) throw new Rejected(status);
            try (InputStream in = call.getInputStream(); var bytes = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int size;
                while ((size = in.read(buffer)) != -1) bytes.write(buffer, 0, size);
                return new Response(call.getHeaderField("Set-Cookie"), bytes.toString("UTF-8"));
            }
        } finally {
            call.disconnect();
        }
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
}
