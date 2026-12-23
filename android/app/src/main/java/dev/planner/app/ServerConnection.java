package dev.planner.app;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.URI;
import java.util.concurrent.Callable;

/** Only a signed answer about this registration can establish a server-side lock. */
record ServerConnection(URI origin, PlannerApi.Identity identity) {
    static final class RecoveryRequired extends IOException {
        private RecoveryRequired(String reason) { super(reason); }
    }

    static void compare(AddressProof.Result proof, JSONObject cursor) throws RecoveryRequired, JSONException {
        checkHistory(proof, cursor);
        if (proof.revoked()) throw new RecoveryRequired("This phone’s registration was revoked.");
    }

    private static void checkHistory(AddressProof.Result proof, JSONObject cursor) throws RecoveryRequired, JSONException {
        // Initial download and private-plan import have no paired cursor yet.
        if (cursor == null) return;
        if (!cursor.getString("epoch").equals(proof.epoch())) {
            throw new RecoveryRequired("The server has a different plan history.");
        }
        if (proof.seq() < cursor.getLong("confirmed")) {
            throw new RecoveryRequired("The server is behind this phone’s last sync.");
        }
    }

    private boolean revoked(JSONObject cursor) throws IOException, JSONException {
        var proof = AddressProof.check(origin, identity);
        checkHistory(proof, cursor);
        return proof.revoked();
    }

    // Explicit unpair is complete if this same server confirms revocation.
    // A lost reply can be checked without repeating the write.
    void revoke(JSONObject cursor) throws IOException, JSONException {
        if (revoked(cursor)) return;
        try {
            PlannerApi.revoke(origin, identity);
        } catch (IOException failure) {
            if (!revoked(cursor)) throw failure;
        }
    }

    private void verify(JSONObject cursor) throws Exception {
        compare(AddressProof.check(origin, identity), cursor);
    }

    <T> T verified(Callable<JSONObject> cursor, Callable<T> action) throws Exception {
        // Snapshot first. Another worker may advance the cursor during the check.
        verify(cursor.call());
        try {
            return action.call();
        } catch (Exception failure) {
            if (!SyncSession.needsVerification(failure)) throw failure;
            // A plain HTTP rejection (including one from a proxy) is insufficient.
            // Never repeat the request that triggered it, especially a management write.
            verify(cursor.call());
            throw new AddressProof.Failure("The server didn’t accept this phone’s request. Check the server and try again.");
        }
    }
}
