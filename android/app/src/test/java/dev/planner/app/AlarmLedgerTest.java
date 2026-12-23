package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;

import static org.junit.Assert.*;

public final class AlarmLedgerTest {
    private static final long DAY = TimeUnit.DAYS.toMillis(1);
    private static final long START = 100 * DAY;
    private static final String ITEM = "cafebabe-0000-4000-8000-012345678901";

    private static JSONObject alert(String id, long at) throws Exception {
        return new JSONObject().put("id", id).put("at", at).put("revision", 1).put("title", "Atlas")
                .put("body", "Due today").put("item_id", ITEM);
    }

    private static AlarmQueue schedule(long now, boolean enabled, JSONObject... alarms) throws Exception {
        return AlarmQueue.read(new JSONObject().put("enabled", enabled).put("through", now + 30 * DAY)
                .put("alarms", new JSONArray(alarms)), now);
    }

    private static AlarmQueue.Ledger initial(JSONObject... alarms) throws Exception {
        return AlarmQueue.Ledger.start("plan", AlarmQueue.EMPTY)
                .evaluate(schedule(START, true, alarms), START, START, 0).complete();
    }

    private static AlarmQueue.Ledger restart(AlarmQueue.Ledger ledger) throws Exception {
        return AlarmQueue.Ledger.read(ledger.encode());
    }

    @Test public void stillValidDelayedTriggersUseFreshContentAndSkipRemovedOrMovedOnes() throws Exception {
        long at = START + 1000;
        var before = initial(alert("moved", at), alert("deleted", at), alert("same", at));
        var current = schedule(at, true, alert("same", at).put("revision", 8).put("title", "New title"),
                alert("moved", at + 5000), alert("new", at));
        var check = restart(before).evaluate(current, at + 10, at + 20, 0);
        assertEquals(1, check.change().due().size());
        var updated = check.change().due().get(0);
        assertEquals("New title", updated.title());
        assertEquals(8, updated.revision());
        assertEquals(ITEM, updated.json().getString("item_id"));
        assertEquals(6, updated.json().length());
        assertEquals(at + 5000, check.wake(false, 0));
        assertTrue(restart(check.complete()).evaluate(current, at + 30, at + 40, 0).change().due().isEmpty());
    }

    @Test public void interruptionBeforeOrDuringAndroidPostingRetriesOnlyMissingNotifications() throws Exception {
        long at = START + 100;
        var first = alert("meeting", at);
        var second = alert("session", at);
        var schedule = schedule(at, true, first, second);
        var post = initial(first, second).evaluate(schedule, at, at, 0);
        var restarted = restart(post.staged()).evaluate(schedule, at + 1, at + 1, 0);
        var due = restarted.change().due();
        assertEquals(2, due.size());
        assertFalse(restarted.alreadyPosted(due.get(0), Set.of(), null));
        var active = Set.of(due.get(0).key().tag("plan"));
        assertTrue(restarted.alreadyPosted(due.get(0), active, null));
        assertFalse(restarted.alreadyPosted(due.get(1), active, null));
        var saved = restart(restarted.complete());
        assertTrue(saved.evaluate(schedule, at + 2, at + 2, 0).change().due().isEmpty());
        assertEquals(2, saved.consumed().size());
    }

    @Test public void snoozeUsesNewInstantAndClockRollbackDoesNotReplayConsumedKeys() throws Exception {
        long at = START + 100;
        var trigger = alert("deadline", at);
        var current = schedule(at, true, trigger);
        var fired = initial(trigger).evaluate(current, at, at, 0).complete();
        var rolledBack = restart(fired).evaluate(current, at - 30, at - 30, 0);
        assertTrue(rolledBack.change().next().pending().isEmpty());
        assertTrue(rolledBack.complete().evaluate(schedule(at, true, trigger.put("revision", 10)),
                at, at, 0).change().due().isEmpty());
        var later = schedule(at + 10, true, alert("deadline", at + 500));
        var postponed = rolledBack.complete().evaluate(later, at + 10, at + 10, 0);
        assertEquals(at + 500, postponed.wake(false, 0));
        var due = restart(postponed.complete()).evaluate(later, at + 500, at + 500, 0);
        assertEquals(1, due.change().due().size());
        assertNotEquals(due.change().due().get(0).key().tag("plan"), new AlarmQueue.Key("deadline", at).tag("plan"));
        assertEquals(2, due.complete().consumed().size());
        long expiry = at + 30 * DAY + 1;
        var retained = due.complete().evaluate(schedule(expiry, true), expiry, expiry, 0).complete();
        assertEquals(Set.of(new AlarmQueue.Key("deadline", at + 500)), retained.consumed());
    }

    @Test public void openNotificationsAreRecognizedByPlanAndExactTime() throws Exception {
        var active = new AlarmQueue.Key("active", START);
        var snoozed = new AlarmQueue.Key("snoozed", START);
        var old = new AlarmQueue.Key("older:than:window", START - DAY);
        for (var key : List.of(active, snoozed, old)) {
            assertEquals(key, AlarmQueue.Key.read(key.tag("plan"), "plan"));
            assertNull(AlarmQueue.Key.read(key.tag("plan"), "another"));
            assertNull(AlarmQueue.Key.read(key.tag("setup:phone"), "setup"));
            assertEquals(key, AlarmQueue.Key.read(key.tag("setup:phone"), "setup:phone"));
        }
        assertNull(AlarmQueue.Key.read(null, "plan"));
        assertNull(AlarmQueue.Key.read("4:plan:soon:active", "plan"));
        var current = schedule(START, true, alert("snoozed", START + 1), alert("active", START).put("revision", 8),
                alert("older:than:window", START - DAY));
        assertEquals(Set.of(active, old, new AlarmQueue.Key("snoozed", START + 1)), current.valid().keySet());
    }

    @Test public void pausedAndBackgroundOffIntervalsNeverCatchUp() throws Exception {
        long at = START + 100;
        var first = alert("lead", at);
        var second = alert("start", at + 1000);
        var before = initial(first, second);
        var pause = before.evaluate(schedule(at, false, first, second), at, at, 0);
        assertEquals(0, pause.wake(false, 0));
        assertTrue(pause.change().due().isEmpty());
        assertTrue(pause.complete().queue().pending().isEmpty());
        var current = schedule(at, true, first, second);
        for (var check : List.of(restart(pause.complete()), before, AlarmQueue.Ledger.start("plan", AlarmQueue.EMPTY))) {
            var resume = check.evaluate(current, at + 10, at + 10, check == before ? at + 10 : 0);
            assertTrue(resume.change().due().isEmpty());
            assertEquals(at + 1000, resume.wake(false, 0));
            var after = restart(resume.complete()).evaluate(current, at + 1001, at + 1001, 0);
            assertEquals(1, after.change().due().size());
            assertEquals("start", after.change().due().get(0).id());
        }
    }

    @Test public void oldRegistrationHandsOffOnlyToItsOwnValidatedPlan() throws Exception {
        long at = START + 100;
        var old = schedule(START, true, alert("due", at), alert("meeting", at + 1000));
        var setup = AlarmQueue.Ledger.start("setup:phone", old);
        var offline = setup.evaluate(old, at + 1, at + 1, 0);
        assertEquals(1, offline.change().due().size());
        assertEquals(at + 1000, offline.wake(true, 0));
        var alert = offline.change().due().get(0);
        var active = Set.of(alert.key().tag("setup:phone"));
        var interrupted = restart(offline.staged()).bind("plan", "setup:phone").evaluate(old, at + 2, at + 2, 0);
        assertTrue(interrupted.alreadyPosted(alert, active, "setup:phone"));
        assertFalse(interrupted.alreadyPosted(alert, active, "setup:other"));
        var cached = restart(offline.complete());
        var paired = cached.bind("plan", "setup:phone");
        assertTrue(paired.evaluate(old, at + 2, at + 2, 0).change().due().isEmpty());
        assertEquals(cached.consumed(), paired.consumed());
        assertEquals(AlarmQueue.EMPTY, cached.bind("another", "setup:other").queue());
        var other = paired.bind("another", null);
        assertTrue(other.consumed().isEmpty());
        assertNotEquals(new AlarmQueue.Key("due", at).tag("another"), new AlarmQueue.Key("due", at).tag("plan"));
    }

    @Test public void graceIsInclusiveAndHorizonAdvancesWithoutNetworkOrInterveningAlerts() throws Exception {
        var empty = initial();
        var next = empty.evaluate(schedule(START, true), START, START, 0);
        assertEquals(START + 29 * DAY, next.wake(false, 0));
        assertEquals(0, next.wake(true, 0));
        long day45 = START + 45 * DAY;
        var earlier = alert("too late", day45 - 1);
        var valid = alert("meeting", day45);
        var window = schedule(next.wake(false, 0), true, earlier, valid);
        var expanded = restart(next.complete()).evaluate(window, next.wake(false, 0), next.wake(false, 0), 0);
        assertEquals(day45 - 1, expanded.wake(false, 0));
        long now = day45 + AlarmQueue.LATE_WINDOW_MS;
        for (var ledger : List.of(empty, restart(expanded.complete()))) {
            var wake = ledger.evaluate(schedule(now, true, earlier, valid), now, now, 0);
            assertEquals(1, wake.change().due().size());
            assertEquals("meeting", wake.change().due().get(0).id());
            assertEquals(now + 29 * DAY, wake.wake(false, 0));
        }
    }

    private static Set<AlarmQueue.Key> confirmed(AlarmQueue.Ledger ledger, long now, AlarmQueue.Key... open)
            throws Exception {
        var rows = ledger.confirm(List.of(open), now);
        var keys = new HashSet<AlarmQueue.Key>();
        for (int i = 0; i < rows.length(); i++) {
            keys.add(new AlarmQueue.Key(rows.getJSONObject(i).getString("id"), rows.getJSONObject(i).getLong("at")));
        }
        assertEquals(rows.length(), keys.size());
        return keys;
    }

    @Test public void undeliveredAlertsAreConfirmedWithThePlanThroughTheLateWindow() throws Exception {
        long at = START + 100, late = AlarmQueue.LATE_WINDOW_MS;
        var due = new AlarmQueue.Key("due", at);
        var posted = new AlarmQueue.Key("posted", at - late);
        var ledger = restart(initial(alert("due", at), alert("tomorrow", at + DAY)));
        assertEquals(Set.of(), confirmed(ledger, START - DAY));
        // One can come due while the plan is being read.
        assertEquals(Set.of(due), confirmed(ledger, at - 1000));
        assertEquals(Set.of(due, posted), confirmed(ledger, at + late, posted));
        assertEquals(Set.of(posted), confirmed(ledger, at + late + 1, posted));
        // A trigger with an older notification rings at its latest time only.
        assertEquals(Set.of(due), confirmed(ledger, at, new AlarmQueue.Key("due", at - 60_000)));

        var schedule = schedule(at, true, alert("due", at));
        var delivered = restart(ledger.evaluate(schedule, at, at, 0).complete());
        assertEquals(Set.of(), confirmed(delivered, at + 1));
        var paused = restart(ledger.evaluate(schedule(at, false, alert("due", at)), at, at, 0).complete());
        assertEquals(Set.of(), confirmed(paused, at + 1));
    }

    @Test public void foregroundIsDecidedAtDeliveryEvenIfAndroidWakesLate() {
        var page = InApp.HIDDEN.show(true, START);
        assertTrue(page.accepts(START - 1, true));
        assertFalse(page.accepts(START - 1, false));
        assertTrue(page.accepts(START, false));
        var suspended = page.show(false, START + 1000);
        assertFalse(suspended.accepts(START, true));
        assertFalse(suspended.accepts(START, false));
        assertFalse(suspended.show(true, START + 2000).accepts(START + 1500, false));
    }
}
