package dev.planner.app;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;

import static org.junit.Assert.*;

public final class SyncSessionTest {
    private static final PlannerApi.Identity PHONE =
            new PlannerApi.Identity("e13fe66d-9e40-47b3-b5d2-c63f3ac5233a", "test_device");
    private static final String EPOCH = "a9535923-bc9a-43fa-a7ef-e4591d9ec39f";
    private static final int PROTOCOL = 10;
    private static final String PULL = "/api/sync/pull";
    private static final String PUSH = "/api/sync/push";
    private static final String SETTLE = "/api/sync/settle";

    private static String since(long seq, int format) {
        return PULL + "?after=" + seq + "&format=" + format + "&epoch=" + EPOCH;
    }

    private static JSONObject snapshot(Object after, long seq, int format) throws JSONException {
        return new JSONObject().put("device_id", PHONE.id()).put("epoch", EPOCH)
                .put("protocol", PROTOCOL).put("complete", true).put("format", format)
                .put("after", after).put("seq", seq);
    }

    private static TestServer.Reply pull(Object after, long seq, int format) throws JSONException {
        return TestServer.Reply.json(snapshot(after, seq, format).toString());
    }

    private static TestServer.Reply ack(long seq) throws JSONException {
        return TestServer.Reply.json(new JSONObject().put("seq", seq).put("undoable", true).toString());
    }

    private static TestServer.Reply error(int status, String code) throws JSONException {
        var reason = new JSONObject().put("code", code).put("retryable", status >= 500);
        return new TestServer.Reply(status, "Content-Type: application/json",
                new JSONObject().put("error", reason).toString());
    }

    // The durable side of the worker contract with one pending edit. Only
    // receiving a complete pull retires an acknowledged action.
    private static final class Journal implements SyncSession.Writer {
        long cursor = 4;
        int format = 6;
        String attempt;
        Long accepted;
        int pending = 1;
        int pulls;
        volatile boolean online = true;
        @Override public boolean online() { return online; }
        final List<String> errors = new ArrayList<>();

        @Override public JSONObject status() throws JSONException {
            return new JSONObject().put("epoch", EPOCH).put("format", format)
                    .put("protocol", PROTOCOL).put("after", cursor).put("pending", pending)
                    .put("in_flight", attempt != null).put("awaiting_pull", accepted != null);
        }

        @Override public Object apply(String operation, JSONObject arg) throws JSONException {
            switch (operation) {
                case "attempt":
                    assertEquals(1, pending);
                    assertNull(accepted);
                    if (errors.contains("conflict")) return null;
                    if (attempt == null) {
                        attempt = new JSONObject().put("operation_id", UUID.randomUUID().toString())
                                .put("epoch", EPOCH).put("protocol", PROTOCOL).put("format", format)
                                .put("after", cursor).put("action", "batch").put("body", new JSONObject())
                                .toString();
                    }
                    return attempt;
                case "receipt":
                    assertEquals(new JSONObject(attempt).getString("operation_id"), arg.getString("operation_id"));
                    if (arg.has("error")) errors.add(arg.getJSONObject("error").getString("code"));
                    else accepted = arg.getJSONObject("receipt").getLong("seq");
                    attempt = null;
                    break;
                case "pull":
                    assertNull("An outstanding submission must settle first", attempt);
                    if (!arg.isNull("after")) assertEquals(cursor, arg.getLong("after"));
                    cursor = arg.getLong("seq");
                    format = arg.getInt("format");
                    pulls++;
                    if (accepted != null) {
                        assertTrue(cursor >= accepted);
                        pending = 0;
                        accepted = null;
                    }
                    break;
                default: throw new AssertionError(operation);
            }
            return null;
        }
    }

    private final Journal journal = new Journal();
    private final List<TestServer.Request> requests = new CopyOnWriteArrayList<>();

    private TestServer serve(TestServer.Reply... replies) throws IOException {
        return new TestServer(request -> {
            int index = requests.size();
            requests.add(request);
            return index < replies.length ? replies[index] : new TestServer.Reply(500, "", "");
        });
    }

    private SyncSession worker(TestServer server) {
        return new SyncSession(server.origin(), PHONE, journal);
    }

    private void expect(String... paths) throws JSONException {
        assertEquals(List.of(paths), requests.stream().map(TestServer.Request::path).toList());
        for (var req : requests) {
            assertEquals("Bearer " + PHONE.token(), req.headers().get("Authorization"));
            if (req.method().equals("POST")) {
                assertEquals(new JSONObject(req.body()).getString("operation_id"),
                        req.headers().get("X-Planner-Operation"));
            }
        }
    }

    @Test public void settledFormatRejectionBootstrapsAndRebuildsThePendingEdit() throws Exception {
        String original = (String) journal.apply("attempt", new JSONObject());
        var mismatch = error(409, "wrong_format");
        var terminal = new TestServer.Reply(409, "Content-Type: application/json",
                "{\"error\":{\"code\":\"wrong_format\",\"details\":{\"settled\":true}}}");
        try (var server = serve(mismatch, terminal, pull(JSONObject.NULL, 9, 7), ack(10), pull(9, 11, 7))) {
            assertTrue(worker(server).drain());
        }
        expect(PUSH, SETTLE, since(4, 6), PUSH, since(9, 7));
        assertEquals(original, requests.get(0).body());
        assertEquals(original, requests.get(1).body());
        var rebuilt = new JSONObject(requests.get(3).body());
        assertNotEquals(new JSONObject(original).getString("operation_id"), rebuilt.getString("operation_id"));
        assertEquals(7, rebuilt.getInt("format"));
        assertEquals(9, rebuilt.getLong("after"));
        assertEquals(List.of("wrong_format"), journal.errors);
        assertEquals(11, journal.cursor);
        assertEquals(0, journal.pending);
    }

    @Test public void pausingAfterSendRecordsTheReceiptAndDefersTheNextRead() throws Exception {
        journal.apply("attempt", new JSONObject());
        var response = ack(6);
        try (var server = new TestServer(request -> {
            requests.add(request);
            journal.online = false;
            return response;
        })) {
            assertFalse(worker(server).drain());
            assertEquals(Long.valueOf(6), journal.accepted);
            assertEquals(4, journal.cursor);
        }
        journal.online = true;
        try (var server = new TestServer(request -> {
            requests.add(request);
            journal.online = false;
            return TestServer.Reply.json("{\"device_id\":\"" + PHONE.id() + "\",\"after\":4,\"seq\":6,"
                    + "\"format\":6,\"protocol\":" + PROTOCOL + ",\"complete\":true}");
        })) {
            assertTrue(worker(server).drain());
        }
        expect(PUSH, since(4, 6));
        assertEquals(6, journal.cursor);
        assertEquals(0, journal.pending);
    }

    @Test public void evenAnUnchangedPullGoesToTheEngineWhenProtocolsDiffer() throws Exception {
        journal.pending = 0;
        var older = snapshot(4, 4, 6).put("protocol", PROTOCOL - 1);
        try (var server = serve(pull(4, 4, 6), TestServer.Reply.json(older.toString()))) {
            assertTrue(worker(server).drain());
            assertEquals(0, journal.pulls);
            assertTrue(worker(server).drain());
            assertEquals(1, journal.pulls);
        }
        expect(since(4, 6), since(4, 6));
    }

    @Test public void mismatchedDeliveryOrUnavailableSettlementLeavesTheAttemptIntact() throws Exception {
        var mismatch = error(409, "wrong_format");
        String original = (String) journal.apply("attempt", new JSONObject());
        try (var server = serve(error(409, "operation_mismatch"), mismatch, error(404, "not_found"), mismatch, mismatch)) {
            for (int i = 0; i < 3; i++) {
                assertThrows(PlannerApi.Rejected.class, () -> worker(server).drain());
                assertEquals(original, journal.attempt);
                assertEquals(1, journal.pending);
                assertTrue(journal.errors.isEmpty());
            }
        }
        expect(PUSH, PUSH, SETTLE, PUSH, SETTLE);
    }

    @Test public void interruptedSettlementKeepsTheSameAttemptUntilAnOriginalReceiptArrives() throws Exception {
        String original = (String) journal.apply("attempt", new JSONObject());
        var mismatch = error(409, "wrong_format");
        try (var server = serve(mismatch, error(503, "storage_error"), mismatch, ack(5), pull(4, 6, 6))) {
            var failure = assertThrows(PlannerApi.Rejected.class, () -> worker(server).drain());
            assertFalse(SyncSession.needsVerification(failure));
            assertEquals(original, journal.attempt);
            assertTrue(worker(server).drain());
        }
        expect(PUSH, SETTLE, PUSH, SETTLE, since(4, 6));
        for (int i = 0; i < 4; i++) assertEquals(original, requests.get(i).body());
        assertTrue(journal.errors.isEmpty());
        assertEquals(6, journal.cursor);
        assertEquals(0, journal.pending);
    }

    @Test public void lostReplyRetriesBytesAndFailedCatchUpResumesFromThePulledCursor() throws Exception {
        try (var server = serve(pull(4, 4, 6), TestServer.Reply.json("{\"seq\":"),
                ack(7), error(503, "storage_error"), pull(4, 8, 6))) {
            assertThrows(JSONException.class, () -> worker(server).drain());
            assertEquals(requests.get(1).body(), journal.attempt);
            assertThrows(PlannerApi.Rejected.class, () -> worker(server).drain());
            assertEquals(4, journal.cursor);
            assertEquals(1, journal.pending);
            assertEquals(Long.valueOf(7), journal.accepted);
            assertTrue(worker(server).drain());
        }
        expect(since(4, 6), PUSH, PUSH, since(4, 6), since(4, 6));
        assertEquals(requests.get(1).body(), requests.get(2).body());
        assertEquals(1, journal.pulls);
        assertEquals(8, journal.cursor);
        assertEquals(0, journal.pending);
    }

    @Test public void revocationOrRollbackRequiresVerificationAndKeepsTheUncertainAttempt() throws Exception {
        String original = (String) journal.apply("attempt", new JSONObject());
        try (var server = serve(error(401, "unauthorized"), error(409, "wrong_epoch"), error(409, "rollback"))) {
            for (int i = 0; i < 3; i++) {
                var failure = assertThrows(PlannerApi.Rejected.class, () -> worker(server).drain());
                assertTrue(SyncSession.needsVerification(failure));
                assertEquals(original, journal.attempt);
                assertEquals(1, journal.pending);
                assertTrue(journal.errors.isEmpty());
            }
        }
        expect(PUSH, PUSH, PUSH);
    }

    @Test public void conflictWithAnEmptyDeltaForcesOneFullReadAndKeepsTheProposal() throws Exception {
        try (var server = serve(pull(4, 4, 6), error(409, "conflict"), pull(4, 4, 6),
                pull(JSONObject.NULL, 4, 6))) {
            assertTrue(worker(server).drain());
        }
        expect(since(4, 6), PUSH, since(4, 6), PULL);
        assertEquals(List.of("conflict"), journal.errors);
        assertEquals(1, journal.pulls);
        assertEquals(1, journal.pending);
        assertNull(journal.attempt);
    }

    @Test public void staleHeadPullsTheGapBeforeIssuingAFreshAttempt() throws Exception {
        try (var server = serve(pull(4, 4, 6), error(409, "stale_head"),
                pull(4, 7, 6), ack(8), pull(7, 8, 6))) {
            assertTrue(worker(server).drain());
        }
        expect(since(4, 6), PUSH, since(4, 6), PUSH, since(7, 6));
        var first = new JSONObject(requests.get(1).body());
        var retry = new JSONObject(requests.get(3).body());
        assertNotEquals(first.getString("operation_id"), retry.getString("operation_id"));
        assertEquals(7, retry.getLong("after"));
        assertEquals(List.of("stale_head"), journal.errors);
        assertEquals(8, journal.cursor);
        assertEquals(0, journal.pending);
    }

    @Test public void incompleteOrMisboundDownloadCannotAdvanceTheJournal() throws Exception {
        var partial = snapshot(4, 7, 6).put("complete", false);
        var other = snapshot(4, 7, 6).put("device_id", UUID.randomUUID().toString());
        try (var server = serve(TestServer.Reply.json(partial.toString()), TestServer.Reply.json(other.toString()))) {
            for (int i = 0; i < 2; i++) {
                assertThrows(IOException.class, () -> worker(server).drain());
                assertEquals(4, journal.cursor);
                assertEquals(1, journal.pending);
                assertEquals(0, journal.pulls);
            }
        }
        expect(since(4, 6), since(4, 6));
    }

    @Test public void evenAnUnchangedHeadConfirmsANoOpReceipt() throws Exception {
        try (var server = serve(pull(4, 4, 6), ack(4), pull(4, 4, 6))) {
            assertTrue(worker(server).drain());
        }
        expect(since(4, 6), PUSH, since(4, 6));
        assertEquals(1, journal.pulls);
        assertEquals(4, journal.cursor);
        assertEquals(0, journal.pending);
    }
}
