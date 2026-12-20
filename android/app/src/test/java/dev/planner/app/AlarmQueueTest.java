package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.List;

import static org.junit.Assert.*;

public final class AlarmQueueTest {
    private static JSONObject alert(String id, long at) throws JSONException {
        return new JSONObject().put("id", id).put("revision", 1).put("at", at).put("title", "Launch brief")
                .put("body", "Starting now").put("item_id", "cafebabe-0000-4000-8000-012345678901");
    }

    private static AlarmQueue schedule(boolean enabled, JSONObject... alerts) throws JSONException {
        var json = new JSONObject().put("enabled", enabled).put("through", 1000)
                .put("alarms", new JSONArray(alerts));
        return AlarmQueue.read(json.toString(), 1);
    }

    @Test public void simultaneousOccurrencesTriggerExactlyOnceAndRestoreAfterReboot() throws Exception {
        var snapshot = schedule(true, alert("due", 310), alert("early", 150), alert("start", 200),
                alert("start", 200), alert("meeting", 200));
        var queue = AlarmQueue.EMPTY.replace(snapshot, 10).next();
        assertEquals(150, queue.nextTime());
        var first = queue.advance(155);
        assertEquals("early", first.due().get(0).id());
        var updated = first.next().replace(snapshot, 160);
        assertTrue(updated.due().isEmpty());
        var restored = AlarmQueue.read(updated.next().encode(), updated.next().refreshed());
        assertEquals(updated.next(), restored);
        assertEquals(200, restored.nextTime());
        var atStart = restored.advance(200);
        assertEquals(List.of("start", "meeting"), atStart.due().stream().map(AlarmQueue.Alert::id).toList());
        assertTrue(atStart.next().advance(200).due().isEmpty());
        assertEquals(310, atStart.next().nextTime());
        assertEquals(0, atStart.next().advance(310).next().nextTime());
    }

    @Test public void aMovedSessionReplacesOnlyThatTrigger() throws Exception {
        var before = schedule(true, alert("start", 300), alert("due", 500), alert("cancelled", 450));
        var after = schedule(true, alert("start", 350), alert("due", 500));
        var change = before.replace(after, 200);
        assertTrue(change.next().advance(300).due().isEmpty());
        assertEquals(350, change.next().nextTime());
        var fired = change.next().advance(360);
        assertEquals(1, fired.due().size());
        assertEquals("start", fired.due().get(0).id());
        assertEquals(500, fired.next().nextTime());
        assertEquals(0, fired.next().replace(schedule(true), 370).next().nextTime());
    }

    @Test public void pauseSurvivesRebootAndResumeSkipsPastTriggers() throws Exception {
        var enabled = schedule(true, alert("early", 150), alert("start", 200));
        var paused = enabled.replace(schedule(false, alert("early", 150), alert("start", 200)), 145);
        assertTrue(paused.due().isEmpty());
        assertEquals(0, paused.next().nextTime());
        var restored = AlarmQueue.read(paused.next().encode(), 1);
        assertTrue(restored.advance(160).due().isEmpty());
        var resumed = restored.replace(enabled, 180);
        assertTrue(resumed.due().isEmpty());
        assertEquals(200, resumed.next().nextTime());
        assertEquals(1, resumed.next().advance(201).due().size());
    }

    @Test public void refreshDuringDelayedBroadcastPreservesPendingAlarmUnlessMovedOrMuted() throws Exception {
        var queue = schedule(true, alert("start", 10));
        assertEquals(1, queue.replace(schedule(true), 11).due().size());
        assertTrue(queue.replace(schedule(true, alert("start", 100)), 11).due().isEmpty());
        assertTrue(queue.replace(schedule(false), 11).due().isEmpty());
        var next = queue.replace(schedule(true), 11).next();
        assertTrue(next.advance(12).due().isEmpty());
    }

    @Test public void revisedAlertAtFiringTimeKeepsItsIdentityAndLatestDescription() throws Exception {
        var queue = schedule(true, alert("start", 10));
        var snapshot = schedule(true, alert("start", 10).put("revision", 2).put("title", "Updated"));
        var change = queue.replace(snapshot, 11);
        assertEquals(List.of("Updated"), change.due().stream().map(AlarmQueue.Alert::title).toList());
        assertEquals(2, change.due().get(0).revision());
        assertTrue(change.next().replace(snapshot, 11).due().isEmpty());
    }

    @Test public void wakeAndRefreshConsumeStaleNotificationsWithoutBurstingOrRearmingThem() throws Exception {
        long now = 3L * 86400000;
        long boundary = now - 30 * 60000;
        var json = new JSONObject().put("through", now + 10000).put("enabled", true)
                .put("alarms", new JSONArray().put(alert("stale", 1)).put(alert("late", boundary - 1))
                        .put(alert("meeting", boundary)).put(alert("due", now)).put(alert("next", now + 1000)));
        var queue = AlarmQueue.read(json.toString(), 1);
        var incoming = new JSONObject().put("through", now + 10000).put("enabled", true)
                .put("alarms", new JSONArray().put(alert("next", now + 1000)));
        for (var change : List.of(queue.advance(now), queue.replace(AlarmQueue.read(incoming.toString(), now), now))) {
            assertEquals(List.of("meeting", "due"), change.due().stream().map(AlarmQueue.Alert::id).toList());
            assertEquals(now + 1000, change.next().nextTime());
            assertTrue(change.next().advance(now).due().isEmpty());
        }
        var old = schedule(true, alert("old", 100));
        var stale = old.advance(now);
        assertTrue(stale.due().isEmpty());
        assertNotSame(old, stale.next());
        assertEquals(0, stale.next().nextTime());
        assertSame(stale.next(), stale.next().advance(now).next());
    }

    @Test public void badSnapshotsCannotPartiallyInstall() throws Exception {
        assertThrows(JSONException.class, () -> AlarmQueue.read("{\"alarms\":[]}", 1));
        assertThrows(JSONException.class, () -> schedule(true, alert("one", 20), new JSONObject()));
        assertThrows(JSONException.class, () -> schedule(true, alert("one", 20), alert("one", 30)));
        assertThrows(JSONException.class, () -> schedule(true, alert("late", 2000)));
        assertThrows(JSONException.class, () -> schedule(true, alert("one", 20).put("at", "20")));
        assertThrows(JSONException.class, () -> schedule(true, alert("bad", 50).put("body", JSONObject.NULL)));
    }
}
