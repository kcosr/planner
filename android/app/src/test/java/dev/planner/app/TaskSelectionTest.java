package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.*;

public final class TaskSelectionTest {
    private static final String A = "58e5f873-043a-4e88-b679-6e3c75ec130d";
    private static final String B = "142411e0-c16c-4280-b63a-9965ad65d88f";
    private static final String SOURCE = "e13fe66d-9e40-47b3-b5d2-c63f3ac5233a";
    private static final String REQUEST = "b66b0bbf-35e4-46c2-9335-811d3daa58de";
    private final List<TaskSelection.Report> sent = new ArrayList<>();
    private boolean active, failed;
    private final TaskSelection page = new TaskSelection((enabled, problem) -> {
        active = enabled;
        failed = problem;
    });

    private static JSONObject clean() throws JSONException {
        return new JSONObject().put("after", 3).put("generation", 8).put("pending", 0).put("blocked", 0)
                .put("in_flight", false).put("awaiting_pull", false).put("conflicts", new JSONArray());
    }

    private static JSONObject mirror(String... ids) throws JSONException {
        return new JSONObject().put("tasks", new JSONArray(List.of(ids))).put("generation", 8);
    }

    private static TaskSelection.Rows rows(String... ids) throws JSONException {
        return TaskSelection.Rows.parse(mirror(ids));
    }

    @Test public void onlyAnEnabledReadOrDeparturePublishesTheCurrentRows() throws Exception {
        page.mirror(rows(A));
        page.read(REQUEST);
        page.leave(8);
        assertTrue(sent.isEmpty());
        page.connect(SOURCE, sent::add);
        assertTrue(active);
        page.mirror(rows(A));
        page.mirror(rows(A, B));
        page.mirror(rows());
        page.leave(8);
        assertTrue(sent.isEmpty());

        page.connect(SOURCE, sent::add);
        page.mirror(TaskSelection.Rows.parse(mirror(B, A).put("day", "2027-04-30").put("hidden_count", 1)));
        assertTrue(sent.isEmpty());
        page.read(REQUEST);
        var first = sent.get(0).body(clean());
        assertEquals("reply", first.getString("action"));
        assertEquals(REQUEST, first.getString("request_id"));
        assertEquals(SOURCE, first.getString("source"));
        assertEquals(1, first.getLong("sequence"));
        assertEquals("2027-04-30", first.getString("day"));
        assertEquals(1, first.getLong("hidden_count"));
        assertEquals(new JSONArray(List.of(B, A)).toString(), first.getJSONArray("tasks").toString());
        assertEquals(3, first.getLong("after"));
        assertFalse(first.getBoolean("pending"));
        assertFalse(first.has("generation"));

        page.mirror(rows(A));
        page.leave(8);
        page.leave(8);
        page.read(REQUEST);
        assertEquals(2, sent.size());
        var last = sent.get(1).body(clean());
        assertEquals("leave", last.getString("action"));
        assertEquals(2, last.getLong("sequence"));
        assertFalse(last.has("request_id"));
        assertFalse(last.has("day"));
        assertEquals(new JSONArray(List.of(A)).toString(), last.getJSONArray("tasks").toString());
    }

    @Test public void firstProbeWaitsForTheEnabledPageEvenWhenRowsAreUnchangedOrEmpty() throws Exception {
        // The owner selected A before the agent received its grant.
        page.mirror(rows(A));
        page.connect(SOURCE, sent::add);
        page.read(REQUEST);
        assertTrue(sent.isEmpty());
        page.mirror(rows(A));
        assertEquals(List.of(A), sent.get(0).rows().tasks());
        assertEquals(REQUEST, sent.get(0).request());

        // The same generation can have a different selection after suspension.
        page.returning();
        page.connect(REQUEST, sent::add);
        page.read(SOURCE);
        assertEquals(1, sent.size());
        page.mirror(rows());
        assertTrue(sent.get(1).rows().tasks().isEmpty());
        page.connect(SOURCE, sent::add);
        page.read(REQUEST);
        page.mirror(rows());
        assertEquals(3, sent.size());
        assertTrue(sent.get(2).rows().tasks().isEmpty());
    }

    @Test public void retiredRequestsAndOldRowsNeverCrossSources() throws Exception {
        page.connect(SOURCE, sent::add);
        page.mirror(rows(A));
        page.leave(8);
        page.connect(REQUEST, sent::add);
        page.read(SOURCE);
        page.leave(8);
        assertEquals(1, sent.size());
        page.connect(SOURCE, sent::add);
        page.read(REQUEST);
        page.disconnect();
        page.connect(REQUEST, sent::add);
        page.mirror(rows(B));
        assertEquals(1, sent.size());
        page.read(SOURCE);
        assertEquals(List.of(B), sent.get(1).rows().tasks());
    }

    @Test public void lastTapCanCorrectAnInFlightDepartureButALaterPullCannot() throws Exception {
        page.connect(SOURCE, sent::add);
        page.mirror(rows(A));
        page.leave(8);
        page.mirror(rows(B));
        page.mirror(rows(B));
        assertEquals(2, sent.size());
        var original = sent.get(0);
        var corrected = sent.get(1);
        assertFalse(page.current(original));
        assertTrue(page.current(corrected));
        assertEquals(List.of(B), corrected.rows().tasks());
        assertTrue(corrected.sequence() > original.sequence());
        page.completed(original, false);
        assertFalse(failed);

        page.mirror(TaskSelection.Rows.parse(mirror().put("generation", 9)));
        assertEquals(2, sent.size());
        page.mirror(TaskSelection.Rows.parse(mirror().put("generation", 0)));
        assertEquals(3, sent.size());
        assertTrue(sent.get(2).rows().tasks().isEmpty());
        assertTrue(page.current(sent.get(2)));
        page.completed(sent.get(2), false);
        assertTrue(failed);
    }

    @Test public void clearingOutranksAnUnacknowledgedReplyAndReplacementRetiresItsSource() throws Exception {
        page.connect(SOURCE, sent::add);
        page.mirror(rows(A));
        page.read(REQUEST);
        page.mirror(rows());
        page.leave(8);
        assertEquals(2, sent.size());
        assertTrue(sent.get(1).rows().tasks().isEmpty());
        page.returning();
        assertFalse(failed);
        assertFalse(page.current(sent.get(1)));
        page.disconnect();
        assertFalse(failed);
        page.connect(REQUEST, sent::add);
        assertFalse(failed);
        page.mirror(rows(B));
        page.disable();
        assertFalse(active);
        page.read(REQUEST);
        page.leave(8);
        assertEquals(2, sent.size());
        page.connect(REQUEST, sent::add);
        page.read(REQUEST);
        assertEquals(2, sent.size());
        page.mirror(rows());
        assertTrue(sent.get(2).rows().tasks().isEmpty());
    }

    @Test public void rapidReturnWithdrawsAndCanLeaveChangedOrClearedRowsBeforeReconnect() throws Exception {
        page.connect(SOURCE, sent::add);
        page.mirror(rows(A));
        page.leave(8);
        page.returning();
        assertEquals(2, sent.size());
        assertFalse(page.current(sent.get(0)));
        var withdrawal = sent.get(1).body(clean());
        assertEquals("return", withdrawal.getString("action"));
        assertEquals(0, withdrawal.getJSONArray("tasks").length());
        assertFalse(withdrawal.has("request_id"));
        page.read(REQUEST);
        page.mirror(rows(B));
        assertFalse(failed);
        assertEquals(2, sent.size());
        page.leave(8);
        assertEquals(List.of(B), sent.get(2).rows().tasks());
        page.completed(sent.get(1), false);
        assertFalse(failed);

        page.returning();
        page.completed(sent.get(3), true);
        page.mirror(rows());
        assertFalse(failed);
        page.leave(8);
        assertEquals(5, sent.size());
        assertEquals("leave", sent.get(4).body(clean()).getString("action"));
        assertTrue(sent.get(4).rows().tasks().isEmpty());
        for (int i = 0; i < sent.size(); i++) {
            assertEquals(SOURCE, sent.get(i).source());
            assertEquals(i + 1, sent.get(i).sequence());
        }
    }

    @Test public void returnBeforeReconnectDoesNotReuseStaleRowsButAcceptsALateTap() throws Exception {
        page.connect(SOURCE, sent::add);
        page.mirror(rows(A));
        page.leave(8);
        page.returning();
        page.leave(8);
        assertEquals(2, sent.size());
        page.mirror(rows(B));
        assertEquals(List.of(B), sent.get(2).rows().tasks());
        page.returning();
        page.connect(REQUEST, sent::add);
        assertFalse(page.current(sent.get(3)));
        page.read(SOURCE);
        assertEquals(4, sent.size());
        page.mirror(rows());
        assertEquals(REQUEST, sent.get(4).source());
        assertTrue(sent.get(4).rows().tasks().isEmpty());
    }

    @Test public void changingRoutesRetiresThePublisherWithoutAWayToSendOnTheOldConnection() throws Exception {
        page.connect(SOURCE, sent::add);
        page.mirror(rows(A));
        page.leave(8);
        page.returning();
        page.retire();
        assertFalse(page.current(sent.get(1)));
        page.mirror(rows(B));
        assertFalse(failed);
        page.leave(8);
        assertEquals(2, sent.size());
        page.disconnect();
        assertTrue(failed);
    }

    @Test public void failedWithdrawalWarnsAndReconnectRestoresSharing() throws Exception {
        page.connect(SOURCE, sent::add);
        page.mirror(rows(A));
        page.leave(8);
        page.returning();
        page.mirror(rows());
        assertFalse(failed);
        page.completed(sent.get(1), false);
        assertTrue(failed);
        page.connect(REQUEST, sent::add);
        assertFalse(failed);
        page.leave(8);
        assertEquals(2, sent.size());
    }

    @Test public void onlyACleanMatchingPhoneGenerationSuppliesAServerCursor() throws Exception {
        page.connect(SOURCE, sent::add);
        page.mirror(rows(A));
        page.leave(8);
        for (var state : new JSONObject[] { null, clean().put("after", 0), clean().put("generation", 11),
                clean().put("pending", 1), clean().put("blocked", 1), clean().put("in_flight", true),
                clean().put("awaiting_pull", true), clean().put("conflicts", new JSONArray().put(new JSONObject())) }) {
            var result = sent.get(0).body(state);
            assertTrue(result.getBoolean("pending"));
            assertFalse(result.has("after"));
        }
    }

    @Test public void thePageCannotSupplyARequestOrCursor() throws Exception {
        for (var body : List.of(mirror(A).put("source", SOURCE), mirror(A).put("request_id", REQUEST),
                mirror(A).put("after", 17), mirror(A).put("pending", false), mirror(A).put("hidden_count", -1),
                mirror("https://example.com"), mirror(A).put("generation", "3"), mirror(A).put("day", "today"))) {
            assertThrows(JSONException.class, () -> TaskSelection.Rows.parse(body));
        }
    }
}
