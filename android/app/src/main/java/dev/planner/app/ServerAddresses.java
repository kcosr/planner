package dev.planner.app;

import android.content.Context;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.URI;
import java.util.regex.Pattern;

/** Approved destinations for one registration. Device.origin remains the enrollment binding. */
record ServerAddresses(URI local, URI tailscale, String selected) {
    // 100.64.0.0/10 is a label suggestion only. Never resolve a host or infer a network.
    private static final Pattern SHARED_IPV4 = Pattern.compile(
            "100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])(\\.[0-9]{1,3}){2}");

    ServerAddresses {
        if (local != null) local = PlannerApi.origin(local.toString());
        if (tailscale != null) tailscale = PlannerApi.origin(tailscale.toString());
        if (local != null && local.equals(tailscale)) throw new IllegalArgumentException("Duplicate address");
        if (!("local".equals(selected) && local != null || "tailscale".equals(selected) && tailscale != null)) {
            throw new IllegalArgumentException("Select a saved address");
        }
    }

    URI active() { return selected.equals("local") ? local : tailscale; }
    URI other() { return selected.equals("local") ? tailscale : local; }
    String otherName() { return selected.equals("local") ? "tailscale" : "local"; }
    boolean both() { return other() != null; }

    ServerAddresses select(String name) {
        return new ServerAddresses(local, tailscale, name);
    }

    ServerAddresses edit(String name, URI address) {
        return switch (name) {
            case "local" -> new ServerAddresses(address, tailscale, selected);
            case "tailscale" -> new ServerAddresses(local, address, selected);
            default -> throw new IllegalArgumentException("Unknown address");
        };
    }

    static ServerAddresses single(URI origin, String name) {
        return "local".equals(name) ? new ServerAddresses(origin, null, name)
                : new ServerAddresses(null, origin, name);
    }

    static ServerAddresses restore(URI enrollment, String saved) {
        if (saved == null) {
            boolean tailscale = SHARED_IPV4.matcher(enrollment.getHost()).matches();
            return single(enrollment, tailscale ? "tailscale" : "local");
        }
        try {
            var data = new JSONObject(saved);
            return new ServerAddresses(data.has("local") ? URI.create(data.getString("local")) : null,
                    data.has("tailscale") ? URI.create(data.getString("tailscale")) : null,
                    data.getString("selected"));
        } catch (JSONException | IllegalArgumentException corrupt) {
            // Never reconnect to an enrollment URL that the owner might have removed.
            throw new IllegalStateException("Cannot read server addresses", corrupt);
        }
    }

    String encode() {
        try {
            return new JSONObject().put("local", local == null ? null : local.toString())
                    .put("tailscale", tailscale == null ? null : tailscale.toString())
                    .put("selected", selected).toString();
        } catch (JSONException impossible) { throw new AssertionError(impossible); }
    }

    static ServerAddresses load(Context app, Device device) {
        synchronized (Device.class) {
            return restore(device.origin(), Device.storage(app).getString("addresses:" + device.id(), null));
        }
    }

    void save(Context app, Device device) throws IOException {
        synchronized (Device.class) {
            if (!device.equals(Device.current(app))) throw new IllegalStateException();
            var prefs = Device.storage(app);
            String key = "addresses:" + device.id();
            String previous = prefs.getString(key, null);
            if (!prefs.edit().putString(key, encode()).commit()) {
                // A failed commit has already changed the process's in-memory preferences.
                prefs.edit().putString(key, previous).apply();
                throw new IOException("Server addresses could not be saved");
            }
        }
    }
}
