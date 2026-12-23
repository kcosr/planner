package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.*;

public class MainActivityTest {
    @Test public void ownerVerificationOnlyAppliesToTheReviewedPairing() throws Exception {
        var request = new MainActivity.RecoveryRequest("one", "paired");
        var status = new JSONObject().put("planKey", "one").put("mode", "paired");
        // While the replica is still loading the activity cannot review a submission.
        assertFalse(request.matches(status));
        status.put("pending", 3).put("blocked", 1).put("conflicts", new JSONArray());
        assertFalse(request.matches(status));
        assertTrue(request.matches(status.put("in_flight", false)));
        assertTrue(request.matches(status.put("in_flight", true)));
        assertFalse(request.matches(status.put("planKey", "two")));
        assertFalse(request.matches(status.put("planKey", "one").put("mode", "locked")));
        assertFalse(request.matches(status.put("mode", "local")));
        assertFalse(new MainActivity.RecoveryRequest("one", "local").matches(status));
    }

    @Test public void lockedRecoveryWorksWithoutQueueDetailsAndCannotReleaseAnotherPlan() throws Exception {
        var request = new MainActivity.RecoveryRequest("locked-key", "locked");
        var status = new JSONObject().put("planKey", "locked-key").put("mode", "locked");
        assertTrue(request.matches(status));
        assertFalse(request.matches(status.put("mode", "paired")));
        assertFalse(request.matches(status.put("mode", "locked").put("planKey", "other")));
        status.remove("planKey");
        assertFalse(new MainActivity.RecoveryRequest("", "locked").matches(status));
    }
}
