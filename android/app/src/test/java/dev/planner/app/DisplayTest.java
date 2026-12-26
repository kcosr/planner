package dev.planner.app;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import static org.junit.Assert.*;

public final class DisplayTest {
    private static final PlannerApi.Identity PHONE =
            new PlannerApi.Identity("e13fe66d-9e40-47b3-b5d2-c63f3ac5233a", "test_device");
    private static final String FIRST = "b66b0bbf-35e4-46c2-9335-811d3daa58de";
    private static final String SECOND = "f4498472-763f-4a5a-90df-85f2a20755df";
    private final List<TestServer.Request> requests = new CopyOnWriteArrayList<>();

    private TestServer stream(String body) throws IOException {
        return new TestServer(request -> {
            requests.add(request);
            return new TestServer.Reply(200, "Content-Type: text/event-stream", body);
        });
    }

    @Test public void onlyNamedCompleteDisplayEventsCanReplaceTheCurrentRequest() throws Exception {
        String wire = ": heartbeat\n\ndata: 7\n\n"
                + "event: display\ndata: " + FIRST + "\n\n"
                + "event: display\ndata: 8\n\nevent: display\ndata: revoked\n\n"
                + "event: display\ndata: 1-2-3-4-5\n\nevent: display\ndata: https://example.org\n\n"
                + "event: display\ndata: " + SECOND + "\ndata: extra\n\n"
                + "event: other\ndata: 9\n\ndata: 10\n\n"
                + "data:" + SECOND + "\r\nevent:display\r\n\r\n"
                + "data: revoked\n\ndata: 12\n\n";
        var sequences = new ArrayList<Long>();
        var hints = new ArrayList<String>();
        try (var server = stream(wire); var events = new PlannerApi.Events()) {
            events.listen(server.origin(), PHONE, seq -> {
                sequences.add(seq);
                if (seq == 10) assertTrue(events.currentDisplay(FIRST));
                if (seq == -1) assertFalse(events.currentDisplay(SECOND));
            }, (event, id) -> {
                assertEquals("display", event);
                hints.add(id);
                assertTrue(events.currentDisplay(id));
                if (id.equals(SECOND)) assertFalse(events.currentDisplay(FIRST));
            });
            assertFalse(events.currentDisplay(SECOND));
        }
        assertEquals(List.of(7L, 10L, -1L), sequences);
        assertEquals(List.of(FIRST, SECOND), hints);
        assertEquals(1, requests.size());
        var request = requests.get(0);
        assertEquals("/api/sync/events?display=5&selection=1", request.path());
        assertEquals("GET", request.method());
        assertEquals("Bearer " + PHONE.token(), request.headers().get("Authorization"));
        assertEquals("text/event-stream", request.headers().get("Accept"));
    }

    @Test public void setupStreamOptsOutAndReconnectCannotResumeAPartialHint() throws Exception {
        var sequences = new ArrayList<Long>();
        var hints = new ArrayList<String>();
        try (var server = stream("event: display\ndata: " + FIRST + "\n\ndata: 11\n\nevent: display\ndata: " + SECOND + "\n");
             var setup = new PlannerApi.Events(); var visible = new PlannerApi.Events()) {
            setup.listen(server.origin(), PHONE, sequences::add, null);
            assertFalse(setup.currentDisplay(FIRST));
            visible.listen(server.origin(), PHONE, sequences::add, (event, id) -> hints.add(id));
            assertFalse(visible.currentDisplay(FIRST));
            assertFalse(visible.currentDisplay(SECOND));
        }
        assertEquals(List.of(11L, 11L), sequences);
        assertEquals(List.of(FIRST), hints);
        assertEquals("/api/sync/events", requests.get(0).path());
        assertEquals("/api/sync/events?display=5&selection=1", requests.get(1).path());
    }

    @Test public void selectionHintsRequireCompleteFramesAndNeverReplaceDisplayRequests() throws Exception {
        String wire = "event: display\ndata: " + FIRST + "\n\n"
                + "event: selection\ndata: " + SECOND + "\n\n"
                + "event: selection_read\ndata: " + FIRST + "\n\n"
                + "event: selection_read\ndata: off\n\nevent: selection\ndata: revoked\n\n"
                + "event: selection\ndata: " + SECOND + "\ndata: extra\n\n"
                + "event: selection\ndata: superseded\n\nevent: selection\ndata: off\n\n"
                + "event: selection_read\ndata: " + SECOND + "\n";
        var hints = new ArrayList<String>();
        try (var server = stream(wire); var events = new PlannerApi.Events()) {
            events.listen(server.origin(), PHONE, seq -> fail(), (event, id) -> {
                assertTrue(events.currentDisplay(FIRST));
                hints.add(event + "/" + id);
            });
        }
        assertEquals(List.of("display/" + FIRST, "selection/" + SECOND, "selection_read/" + FIRST,
                "selection/off", "selection/off"), hints);
    }

    @Test public void onlyWithdrawingAnExpiredSelectionIsAlreadySuccessful() throws Exception {
        try (var server = new TestServer(request -> {
            requests.add(request);
            return new TestServer.Reply(409, "Content-Type: application/json",
                    requests.size() == 4 ? "{\"error\":{\"code\":\"conflict\"}}"
                            : "{\"error\":{\"code\":\"selection_expired\"}}");
        })) {
            var rows = new TaskSelection.Rows(List.of(SECOND), null, 0, 8);
            var withdrawal = new TaskSelection.Report(FIRST, 1, "return", null, TaskSelection.Rows.EMPTY);
            PlannerApi.selection(server.origin(), PHONE, withdrawal, null);
            for (var report : List.of(new TaskSelection.Report(FIRST, 2, "leave", null, rows),
                    new TaskSelection.Report(FIRST, 3, "reply", SECOND, rows), withdrawal)) {
                var error = assertThrows(PlannerApi.Rejected.class,
                        () -> PlannerApi.selection(server.origin(), PHONE, report, null));
                assertEquals(409, error.status);
            }
        }
    }

    private static JSONObject body(String action) throws JSONException {
        return new JSONObject().put("request_id", FIRST).put("action", action);
    }

    @Test public void displayActionsUseThePairedBearerWithoutSyncOrOwnerAccess() throws Exception {
        try (var server = new TestServer(request -> {
            requests.add(request);
            return TestServer.Reply.json(switch (requests.size()) {
                case 1 -> "{\"target\":null}";
                case 2 -> "{\"target\":{\"screen\":\"lists\"}}";
                default -> "{}";
            });
        })) {
            var actions = List.of("offer", "open", "opened", "dismiss", "unavailable");
            for (String action : actions) {
                var result = PlannerApi.display(server.origin(), PHONE, body(action));
                if (action.equals("offer")) assertEquals(JSONObject.NULL, result.get("target"));
                else if (action.equals("open")) assertEquals("lists", result.getJSONObject("target").getString("screen"));
                else assertEquals(0, result.length());
            }
            assertEquals(actions.size(), requests.size());
            for (int i = 0; i < actions.size(); i++) {
                var request = requests.get(i);
                assertEquals("POST", request.method());
                assertEquals("/api/display", request.path());
                assertEquals("Bearer " + PHONE.token(), request.headers().get("Authorization"));
                assertEquals("1", request.headers().get("X-Planner"));
                assertNull(request.headers().get("X-Planner-Operation"));
                assertNull(request.headers().get("Cookie"));
                var sent = new JSONObject(request.body());
                assertEquals(2, sent.length());
                assertEquals(FIRST, sent.getString("request_id"));
                assertEquals(actions.get(i), sent.getString("action"));
            }
        }
    }

    @Test public void invalidRequestsStayLocalAndRedirectsCannotCarryTheBearer() throws Exception {
        try (var server = new TestServer(request -> {
            requests.add(request);
            return new TestServer.Reply(307, "Location: /redirected", "");
        })) {
            for (var invalid : List.of(new JSONObject(), body("jump"), body("open").put("request_id", 1),
                    body("open").put("request_id", FIRST + " "), body("open").put("action", true),
                    body("open").put("path", "/api/agents"), body("open").put("request_id", "1-2-3-4-5"))) {
                assertThrows(JSONException.class, () -> PlannerApi.display(server.origin(), PHONE, invalid));
            }
            assertThrows(IOException.class, () -> PlannerApi.admin(server.origin(), PHONE, "/api/display", body("open")));
            assertTrue(requests.isEmpty());
            var failure = assertThrows(PlannerApi.Rejected.class,
                    () -> PlannerApi.display(server.origin(), PHONE, body("open")));
            assertEquals(307, failure.status);
            assertEquals(1, requests.size());
        }
    }

    @Test public void invalidDisplayRepliesDoNotReachThePage() throws Exception {
        try (var server = new TestServer(request -> {
            requests.add(request);
            return TestServer.Reply.json(requests.size() == 1
                    ? "{\"target\":\"https://example.org\"}" : "{\"target\":null,\"token\":\"private\"}");
        })) {
            assertThrows(JSONException.class, () -> PlannerApi.display(server.origin(), PHONE, body("open")));
            assertThrows(JSONException.class, () -> PlannerApi.display(server.origin(), PHONE, body("offer")));
        }
    }
}
