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

    private static AlarmQueue.Delivery refresh(AlarmQueue queue, AlarmQueue snapshot, long now) {
        return AlarmQueue.Ledger.start("plan", queue).evaluate(snapshot, now, now, 0);
    }

    @Test public void simultaneousOccurrencesTriggerExactlyOnceAndRestoreAfterReboot() throws Exception {
        var snapshot = schedule(true, alert("due", 310), alert("early", 150), alert("start", 200),
                alert("start", 200), alert("meeting", 200));
        var queue = refresh(AlarmQueue.EMPTY, snapshot, 10).complete();
        assertEquals(150, queue.queue().nextTime());
        var first = queue.evaluate(snapshot, 155, 155, 0);
        assertEquals("early", first.change().due().get(0).id());
        var updated = first.complete().evaluate(snapshot, 160, 160, 0);
        assertTrue(updated.change().due().isEmpty());
        var ledger = AlarmQueue.Ledger.read(updated.complete().encode());
        assertEquals(updated.complete(), ledger);
        var restored = ledger.queue();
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
        var change = refresh(before, after, 200).change();
        assertTrue(change.next().advance(300).due().isEmpty());
        assertEquals(350, change.next().nextTime());
        var fired = change.next().advance(360);
        assertEquals(1, fired.due().size());
        assertEquals("start", fired.due().get(0).id());
        assertEquals(500, fired.next().nextTime());
        assertEquals(0, refresh(fired.next(), schedule(true), 370).change().next().nextTime());
    }

    @Test public void pauseSurvivesRebootAndResumeSkipsPastTriggers() throws Exception {
        var enabled = schedule(true, alert("early", 150), alert("start", 200));
        var paused = refresh(enabled, schedule(false, alert("early", 150), alert("start", 200)), 145);
        assertTrue(paused.change().due().isEmpty());
        assertEquals(0, paused.change().next().nextTime());
        var restored = AlarmQueue.Ledger.read(paused.complete().encode());
        assertTrue(restored.queue().advance(160).due().isEmpty());
        var resumed = restored.evaluate(enabled, 180, 180, 0).change();
        assertTrue(resumed.due().isEmpty());
        assertEquals(200, resumed.next().nextTime());
        assertEquals(1, resumed.next().advance(201).due().size());
    }

    @Test public void refreshDuringDelayedBroadcastPreservesPendingAlarmUnlessMovedOrMuted() throws Exception {
        var queue = schedule(true, alert("start", 10));
        assertEquals(1, refresh(queue, queue, 11).change().due().size());
        assertTrue(refresh(queue, schedule(true), 11).change().due().isEmpty());
        assertTrue(refresh(queue, schedule(true, alert("start", 100)), 11).change().due().isEmpty());
        assertTrue(refresh(queue, schedule(false), 11).change().due().isEmpty());
        var next = refresh(queue, queue, 11).complete().queue();
        assertTrue(next.advance(12).due().isEmpty());
    }

    @Test public void revisedAlertAtFiringTimeKeepsItsIdentityAndLatestDescription() throws Exception {
        var queue = schedule(true, alert("start", 10));
        var snapshot = schedule(true, alert("start", 10).put("revision", 2).put("title", "Updated"));
        var delivery = refresh(queue, snapshot, 11);
        var change = delivery.change();
        assertEquals(List.of("Updated"), change.due().stream().map(AlarmQueue.Alert::title).toList());
        assertEquals(2, change.due().get(0).revision());
        assertTrue(delivery.complete().evaluate(snapshot, 11, 11, 0).change().due().isEmpty());
    }

    @Test public void wakeAndRefreshConsumeStaleNotificationsWithoutBurstingOrRearmingThem() throws Exception {
        long now = 3L * 86400000;
        long boundary = now - 30 * 60000;
        var json = new JSONObject().put("through", now + 10000).put("enabled", true)
                .put("alarms", new JSONArray().put(alert("stale", 1)).put(alert("late", boundary - 1))
                        .put(alert("meeting", boundary)).put(alert("due", now)).put(alert("next", now + 1000)));
        var queue = AlarmQueue.read(json.toString(), 1);
        for (var change : List.of(queue.advance(now), refresh(queue, queue, now).change())) {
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
