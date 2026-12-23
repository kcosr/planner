package dev.planner.app;

import android.content.Context;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.URI;
import java.util.regex.Pattern;

/** Approved destinations for one registration. Device.origin remains the enrollment binding. */
record ServerAddresses(URI local, URI tailscale, String selected) {
    // Only the initial pairing uses this hint. Always respect the owner's saved fields.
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

    ServerAddresses edit(URI home, URI remote) {
        // Validate the whole form together. Keep using the same URL if it
        // moved between fields, otherwise keep the selected field if present.
        String next = home == null ? "tailscale" : remote == null ? "local" : selected;
        var updated = new ServerAddresses(home, remote, next);
        return active().equals(updated.other()) ? updated.select(updated.otherName()) : updated;
    }

    interface Check { long verify(URI candidate) throws Exception; }
    interface Commit { boolean saveIfCurrent(long verifiedThrough) throws Exception; }

    void checkAndSave(ServerAddresses saved, Check check, Commit commit) throws Exception {
        // Sync can advance while checking the second URL. Retry once if it
        // overtook a valid proof. Never commit against an older revision.
        for (int attempt = 0; attempt < 2; attempt++) {
            long through = Long.MAX_VALUE;
            for (URI candidate : new URI[]{local, tailscale}) {
                if (candidate == null || candidate.equals(saved.local) || candidate.equals(saved.tailscale)) continue;
                through = Math.min(through, check.verify(candidate));
            }
            if (commit.saveIfCurrent(through)) return;
        }
        throw new AddressProof.Failure("Planner synced during the address check. Try saving again.");
    }

    static ServerAddresses restore(URI enrollment, String saved) {
        if (saved == null) {
            return SHARED_IPV4.matcher(enrollment.getHost()).matches()
                    ? new ServerAddresses(null, enrollment, "tailscale")
                    : new ServerAddresses(enrollment, null, "local");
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
