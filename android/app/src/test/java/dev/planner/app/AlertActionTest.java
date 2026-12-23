package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

import static org.junit.Assert.*;

/** The buttons' own requests against the real offline engine. */
public final class AlertActionTest {
    private static final long MINUTE = TimeUnit.MINUTES.toMillis(1);
    private final String item = UUID.randomUUID().toString();
    private final String plan = UUID.randomUUID().toString();
    private byte[] state;
    private String list;
    private int protocol;

    private JSONObject apply(String operation, JSONObject arg) throws Exception {
        var transition = Engine.apply(state, operation, arg);
        if (transition.state() != null) state = transition.state();
        return transition.object();
    }

    @Before public void create() throws Exception {
        apply("init", new JSONObject().put("zone", "UTC"));
        list = apply("snapshot", new JSONObject()).getJSONArray("lists").getJSONObject(0).getString("id");
        protocol = apply("status", new JSONObject()).getInt("protocol");
    }

    private void command(String name, JSONObject args) throws Exception {
        var step = new JSONObject().put("name", name).put("arguments", args);
        apply("edit", new JSONObject().put("operation_id", UUID.randomUUID().toString()).put("action", "batch")
                .put("body", new JSONObject().put("steps", new JSONArray().put(step))));
    }

    private JSONObject item() throws Exception {
        return apply("snapshot", new JSONObject()).getJSONArray("items").getJSONObject(0);
    }

    private static LocalDateTime minute(long offset) {
        return LocalDateTime.ofInstant(Instant.now(), ZoneOffset.UTC).truncatedTo(ChronoUnit.MINUTES)
                .plusMinutes(offset);
    }

    /** A block has to end by midnight. One minute fits after any start. */
    private static JSONObject slot(LocalDateTime start) throws Exception {
        return new JSONObject().put("day", start.toLocalDate().toString())
                .put("start", start.toLocalTime().toString()).put("minutes", 1);
    }

    private LocalDateTime session(long offset, String repeat) throws Exception {
        var start = minute(offset);
        command("create_task", new JSONObject().put("id", item).put("list_id", list).put("title", "Practice")
                .put("session", slot(start).put("id", plan).putOpt("repeat", repeat)));
        return start;
    }

    private void remind(String source, Object value, String key) throws Exception {
        boolean deadline = source.equals("deadline");
        var row = deadline ? item() : item().getJSONArray("plans").getJSONObject(0);
        command("set_reminder", new JSONObject().put("id", row.getString("id")).put("source", source)
                .put("expected_revision", row.getLong("revision")).put(key, value));
    }

    private AlarmQueue queue(long from, AlarmQueue.Key... open) throws Exception {
        var active = new JSONArray();
        for (var key : open) active.put(new JSONObject().put("id", key.id()).put("at", key.at()));
        long now = System.currentTimeMillis();
        return AlarmQueue.read(apply("alarms", new JSONObject().put("from", from).put("active", active)), now);
    }

    private List<AlarmQueue.Alert> alerts() throws Exception {
        return queue(System.currentTimeMillis()).pending();
    }

    private static List<String> names(AlarmQueue.Alert alert, long now) throws Exception {
        return AlertAction.of(alert, now).stream().map(AlertAction::name).toList();
    }

    private static JSONObject button(AlarmQueue.Alert alert, String name) throws Exception {
        return AlertAction.of(alert, System.currentTimeMillis()).stream().filter(a -> a.name().equals(name))
                .findFirst().orElseThrow().request();
    }

    private void stale(JSONObject request) {
        var failure = assertThrows(Engine.Failure.class, () -> apply("alert_action", request));
        assertEquals("stale_alert", failure.error.optString("code"));
        assertTrue(failure.getMessage().contains("changed"));
    }

    @Test public void finishEndsOneOccurrenceAndARepeatedTapSavesOnce() throws Exception {
        session(30, "daily");
        var before = alerts();
        var alert = before.get(0);
        assertEquals(List.of("finish", "snooze"), names(alert, System.currentTimeMillis()));
        assertTrue(AlertAction.of(alert, 0).get(0).unlock());
        assertFalse(AlertAction.of(alert, 0).get(1).unlock());
        // The intent carries text. A second broadcast has the same operation ID.
        String tap = button(alert, "finish").toString();
        var first = apply("alert_action", new JSONObject(tap));
        var again = apply("alert_action", new JSONObject(tap));
        assertEquals(first.toString(), again.toString());
        var after = alerts();
        assertFalse(after.stream().anyMatch(a -> a.key().equals(alert.key())));
        assertEquals(before.get(1).key(), after.get(0).key());
        assertFalse(item().optBoolean("done"));
        for (var name : List.of("finish", "snooze")) stale(button(alert, name));
    }

    private LocalDateTime routine() throws Exception {
        var when = minute(30);
        String day = when.toLocalDate().toString();
        command("create_task", new JSONObject().put("id", item).put("list_id", list).put("title", "Replace cat water"));
        command("add_to_day_list", new JSONObject().put("id", plan).put("task_id", item)
                .put("day", day).put("repeat", "daily"));
        var root = item().getJSONArray("plans").getJSONObject(0);
        command("set_reminder", new JSONObject().put("source", "plan").put("id", plan)
                .put("expected_revision", root.getLong("revision")).put("clock", when.toLocalTime().toString())
                .put("occurrence", day).put("scope", "all"));
        return when;
    }

    @Test public void completeOnARepeatingDayReminderChecksJustTheDateShown() throws Exception {
        String day = routine().toLocalDate().toString();
        var before = alerts();
        var alert = before.get(0);
        assertEquals(day, alert.work().day());
        assertEquals(List.of("complete", "snooze"), names(alert, System.currentTimeMillis()));
        var request = button(alert, "complete");
        assertTrue(request.getJSONObject("basis").getBoolean("routine"));
        assertTrue(AlertAction.of(alert, 0).get(0).unlock());
        var first = apply("alert_action", request);
        assertEquals(first.toString(), apply("alert_action", request).toString());
        assertFalse(item().getBoolean("done"));
        assertEquals(2, item().getJSONArray("plans").length());
        assertEquals(before.get(1).key(), alerts().get(0).key());
        stale(button(alert, "complete"));
    }

    @Test public void openDayReminderWakesAtMidnightAfterItsEffectiveDate() throws Exception {
        long end = routine().toLocalDate().plusDays(1).atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli();
        var schedule = queue(System.currentTimeMillis());
        var ledger = AlarmQueue.Ledger.read(AlarmQueue.Ledger.start("plan", schedule).encode());
        var alert = ledger.queue().pending().get(0);
        var open = Set.of(alert.key());
        assertEquals(end, ledger.queue().expiry(open, alert.at()));
        assertEquals(0, schedule.expiry(Set.of(), alert.at()));
        assertFalse(alert.expired(end - 1));
        assertTrue(alert.expired(end));
        assertEquals(0, schedule.expiry(open, end));
        var shown = ledger.evaluate(schedule, alert.at(), alert.at(), 0);
        assertEquals(end, shown.wake(false, schedule.expiry(open, alert.at())));
        // A response arriving just after midnight must not post yesterday's reminder.
        var late = AlarmQueue.read(new JSONObject().put("enabled", true).put("through", schedule.through())
                .put("alarms", new JSONArray().put(alert.json().put("at", end - MINUTE))), end - MINUTE);
        assertTrue(AlarmQueue.Ledger.start("plan", late).evaluate(late, end - MINUTE, end, 0).change().due().isEmpty());
        var snooze = button(alert, "snooze");
        snooze.remove("minutes");
        apply("alert_action", snooze.put("until", end + 5 * MINUTE));
        var moved = queue(System.currentTimeMillis());
        var key = new AlarmQueue.Key(alert.id(), end + 5 * MINUTE);
        assertEquals(end + TimeUnit.DAYS.toMillis(1), moved.expiry(Set.of(key), key.at()));
    }

    @Test public void snoozeCountsFromTheTapAndChangesNothingElse() throws Exception {
        session(30, null);
        var alert = alerts().get(0);
        String work = item().toString();
        var request = AlertAction.request(AlertAction.shown(alert.id(), alert.at(),
                new JSONObject(alert.work().basis())), "snooze").put("minutes", 60);
        long tapped = System.currentTimeMillis();
        var saved = apply("alert_action", request);
        long until = saved.getLong("until");
        assertTrue(until >= tapped + 60 * MINUTE && until <= System.currentTimeMillis() + 60 * MINUTE);
        assertEquals(LocalDateTime.ofInstant(Instant.ofEpochMilli(until), ZoneOffset.UTC)
                .truncatedTo(ChronoUnit.MINUTES), LocalDateTime.parse(saved.getString("until_local")));
        var moved = alerts().get(0);
        assertEquals(new AlarmQueue.Key(alert.id(), until), moved.key());
        // The old notification is no longer valid. The later one can be used.
        assertFalse(queue(System.currentTimeMillis(), alert.key()).valid().containsKey(alert.key()));
        stale(button(alert, "snooze"));
        assertEquals(work, item().toString());
    }

    @Test public void anAppointmentOffersItsStartWhileThatIsAhead() throws Exception {
        command("create_event", slot(minute(60)).put("id", item).put("list_id", list).put("title", "Review"));
        remind("plan", new JSONArray().put(15), "minutes_before");
        var alert = alerts().get(0);
        long start = alert.at() + 15 * MINUTE;
        assertEquals("event", alert.work().kind());
        assertEquals(List.of("snooze", "start"), names(alert, start - 1));
        assertEquals(List.of("snooze"), names(alert, start));
        assertEquals(start, apply("alert_action", button(alert, "start")).getLong("until"));
        assertEquals(start, alerts().get(0).at());
        assertEquals(List.of("snooze"), names(alerts().get(0), 0));
    }

    @Test public void completeAdvancesTheRepeatingDeadlineThatWasShown() throws Exception {
        for (var rule : List.of("daily", "weekly", "monthly", "yearly", "after_completion")) {
            state = null;
            create();
            var today = LocalDate.now(ZoneOffset.UTC);
            String due = today.plusDays(2).toString();
            var repeat = new JSONObject().put("every", rule);
            if (rule.equals("after_completion")) repeat.put("days", 90);
            command("create_task", new JSONObject().put("id", item).put("list_id", list).put("title", "Rent"));
            command("set_due_date", new JSONObject().put("id", item).put("due", due).put("due_repeat", repeat)
                    .put("expected_revision", item().getLong("revision")));
            remind("deadline", "on_date", "when_due");
            var alert = alerts().get(0);
            assertEquals(rule, List.of("complete", "snooze"), names(alert, System.currentTimeMillis()));
            var details = apply("alert", new JSONObject().put("id", alert.id()).put("at", alert.at()));
            var saved = apply("alert_action", button(alert, "complete"));
            String next = saved.getString("next_due");
            assertEquals(rule, details.getString("next_due"), next);
            assertEquals(rule, next, item().getString("due"));
            assertFalse(rule, item().optBoolean("done"));
            var history = item().getJSONArray("completions");
            assertEquals(rule, 1, history.length());
            assertEquals(rule, due, history.getJSONObject(0).getString("due"));
            stale(button(alert, "complete"));
            // One tap must not complete a later occurrence before the current deadline.
            for (var later : alerts()) {
                boolean current = later.work().day().equals(next);
                assertEquals(rule, current, names(later, 0).contains("complete"));
            }
        }
    }

    @Test public void aCompletionHeldDuringUnlockCannotCompleteRenamedWork() throws Exception {
        String due = LocalDate.now(ZoneOffset.UTC).plusDays(1).toString();
        command("create_task", new JSONObject().put("id", item).put("list_id", list).put("title", "Review memo")
                .put("due", due));
        remind("deadline", "on_date", "when_due");
        var held = button(alerts().get(0), "complete");
        command("update_task", new JSONObject().put("id", item).put("title", "Send tax return")
                .put("expected_revision", item().getLong("revision")));
        stale(held);
        assertFalse(item().optBoolean("done"));
        apply("alert_action", button(alerts().get(0), "complete"));
        assertTrue(item().getBoolean("done"));
    }

    @Test public void anOlderCompletionOntoTheSameDateIsNotRepeated() throws Exception {
        String due = LocalDate.now(ZoneOffset.UTC).plusDays(1).toString();
        command("create_task", new JSONObject().put("id", item).put("list_id", list).put("title", "Water plants"));
        command("set_due_date", new JSONObject().put("id", item).put("due", due)
                .put("due_repeat", new JSONObject().put("every", "after_completion").put("days", 1))
                .put("expected_revision", item().getLong("revision")));
        remind("deadline", "on_date", "when_due");
        var alert = alerts().get(0);
        apply("alert_action", button(alert, "complete"));
        // The date, rule and alert are unchanged. Only the history tells them apart.
        var current = alerts().get(0);
        assertEquals(alert.key(), current.key());
        assertNotEquals(alert.face(0), current.face(0));
        stale(button(alert, "complete"));
        assertEquals(1, item().getJSONArray("completions").length());
    }

    @Test public void aNotificationOlderThanTheDeliveryWindowStaysUntilItIsHandled() throws Exception {
        session(-120, null);
        long now = System.currentTimeMillis();
        long from = now - AlarmQueue.LATE_WINDOW_MS;
        var alert = queue(now - 180 * MINUTE).pending().get(0);
        assertTrue(queue(from).valid().isEmpty());
        var open = queue(from, alert.key());
        assertEquals(alert.face(now), open.valid().get(alert.key()).face(now));
        // Still valid, but never delivered a second time.
        var check = AlarmQueue.Ledger.start("plan", AlarmQueue.EMPTY).evaluate(open, now, now, 0);
        assertTrue(check.change().due().isEmpty());
        assertTrue(check.staged().queue().pending().isEmpty());
        apply("alert_action", AlertAction.request(AlertAction.shown(alert.id(), alert.at(),
                new JSONObject(alert.work().basis())), "dismiss"));
        assertTrue(queue(from, alert.key()).valid().isEmpty());
        assertFalse(item().getJSONArray("plans").getJSONObject(0).optBoolean("finished"));
    }

    @Test public void aMovedSessionRefreshesTheNotificationForItsFixedReminder() throws Exception {
        var day = LocalDate.now(ZoneOffset.UTC).plusDays(1);
        command("create_task", new JSONObject().put("id", item).put("list_id", list).put("title", "Draft"));
        command("add_to_day_list", new JSONObject().put("id", plan).put("task_id", item).put("day", day.toString()));
        remind("plan", "09:00", "clock");
        var entry = item().getJSONArray("plans").getJSONObject(0);
        var move = new JSONObject().put("start", "10:00").put("minutes", 30);
        command("schedule_day_entry", move.put("id", plan).put("expected_revision", entry.getLong("revision")));
        var alert = alerts().get(0);
        assertEquals("session", alert.work().kind());
        long now = System.currentTimeMillis();
        String face = alert.face(now);
        var session = item().getJSONArray("plans").getJSONObject(0);
        command("reschedule_session", new JSONObject().put("id", plan).put("day", day.toString())
                .put("start", "11:00").put("expected_revision", session.getLong("revision")));
        var current = queue(System.currentTimeMillis(), alert.key()).valid().get(alert.key());
        assertNotNull(current);
        assertNotEquals(face, current.face(now));
        stale(button(alert, "finish"));
        apply("alert_action", button(current, "finish"));
        assertTrue(item().getJSONArray("plans").getJSONObject(0).getBoolean("finished"));
    }

    @Test public void eachNotificationVersionHasItsOwnIntents() throws Exception {
        session(30, null);
        var alert = alerts().get(0);
        var identities = new HashSet<String>();
        // Even the same content can follow an Undo of its earlier request.
        for (int i = 0; i < 2; i++) for (var action : AlertAction.of(alert, 0)) identities.add(action.identity());
        assertEquals(4, identities.size());
    }

    @Test public void onlyCompletionNeedsAScreenBeforeAndroid12() throws Exception {
        session(30, null);
        for (var action : AlertAction.of(alerts().get(0), 0)) {
            boolean completes = action.name().equals("finish");
            assertEquals(completes, action.unlock());
            for (int sdk : new int[]{29, 30}) assertEquals(completes, action.screen(sdk));
            for (int sdk : new int[]{31, 36}) assertFalse(action.screen(sdk));
        }
    }

    @Test public void theStartChoiceLeavesAnOpenNotificationWhenItPasses() throws Exception {
        command("create_event", slot(minute(60)).put("id", item).put("list_id", list).put("title", "Review"));
        remind("plan", new JSONArray().put(15), "minutes_before");
        var schedule = queue(System.currentTimeMillis());
        var alert = schedule.pending().get(0);
        long start = alert.at() + 15 * MINUTE;
        assertEquals(alert.face(alert.at()), alert.face(start - 1));
        assertNotEquals(alert.face(start - 1), alert.face(start));
        assertEquals(List.of("snooze"), names(alert, start));
        // Wake for that even if nothing else rings, but only for an open one.
        assertEquals(start, schedule.expiry(Set.of(alert.key()), alert.at()));
        assertEquals(0, schedule.expiry(Set.of(alert.key()), start));
        assertEquals(0, schedule.expiry(Set.of(), alert.at()));
        var shown = AlarmQueue.Ledger.start("plan", schedule).evaluate(schedule, alert.at(), alert.at(), 0);
        assertEquals(List.of(alert), shown.change().due());
        assertEquals(start, shown.wake(false, start));
        assertTrue(shown.wake(false, 0) > start);
    }

    private static final String DEVICE = UUID.randomUUID().toString(), EPOCH = UUID.randomUUID().toString();

    /** A sync from the desktop, starting with one session. */
    private void pull(Long after, long seq, JSONArray items, JSONObject settings) throws Exception {
        var empty = new JSONArray();
        var lists = new JSONArray();
        if (after == null) lists.put(new JSONObject().put("id", EPOCH).put("name", "Inbox").put("revision", 1)
                .put("order", 0));
        apply("pull", new JSONObject().put("device_id", DEVICE).put("epoch", EPOCH).put("seq", seq)
                .put("alarm_seq", seq).put("format", 9).put("protocol", protocol).put("complete", true)
                .put("after", after == null ? JSONObject.NULL : after).put("items", items).put("lists", lists)
                .put("views", empty).put("tags", empty).put("settings", settings)
                .put("removed", new JSONObject().put("items", empty).put("lists", empty).put("views", empty)
                        .put("tags", empty).put("settings", empty)));
    }

    private AlarmQueue.Delivery check(AlarmQueue.Ledger ledger, AlarmQueue.Key... open) throws Exception {
        long now = System.currentTimeMillis();
        var arg = new JSONObject().put("from", now - AlarmQueue.LATE_WINDOW_MS).put("active",
                ledger.confirm(List.of(open), now));
        var current = AlarmQueue.read(apply("alarms", arg), now);
        for (var key : open) assertTrue(current.valid().containsKey(key));
        return ledger.evaluate(current, now, System.currentTimeMillis(), 0);
    }

    @Test public void aSnoozeThatCameDueOfflineRingsOnceBeforeOrAfterASync() throws Exception {
        var start = minute(-60);
        state = null;
        var row = new JSONObject().put("id", plan).put("revision", 1).put("day", start.toLocalDate().toString())
                .put("start", start.getHour() * 60 + start.getMinute()).put("minutes", 1).put("alert", "0");
        pull(null, 40, new JSONArray().put(new JSONObject().put("id", item).put("revision", 1).put("title", "Practice")
                .put("list", EPOCH).put("plans", new JSONArray().put(row))), new JSONObject().put("zone", "UTC"));
        long at = start.toInstant(ZoneOffset.UTC).toEpochMilli();
        var rang = queue(at).pending().get(0);
        long until = System.currentTimeMillis() + 1_500;
        apply("alert_action", AlertAction.request(AlertAction.shown(rang.id(), at,
                new JSONObject(rang.work().basis())), "snooze").put("until", until));
        var saved = check(AlarmQueue.Ledger.start("plan", AlarmQueue.EMPTY)).complete();
        var waiting = AlarmQueue.Ledger.read(saved.encode());
        var snoozed = new AlarmQueue.Key(rang.id(), until);
        assertEquals(snoozed, waiting.queue().pending().get(0).key());
        Thread.sleep(Math.max(0, until + 50 - System.currentTimeMillis()));
        byte[] unsynced = state;

        // Android wakes this app only after the sync dropped the unsent snooze.
        pull(40L, 41, new JSONArray(), new JSONObject());
        assertTrue(queue(System.currentTimeMillis() - AlarmQueue.LATE_WINDOW_MS).pending().isEmpty());
        var late = check(waiting);
        assertEquals(List.of(snoozed), late.change().due().stream().map(AlarmQueue.Alert::key).toList());
        assertEquals("finish", late.change().due().get(0).work().primary());
        assertTrue(check(late.complete(), snoozed).change().due().isEmpty());

        // Delivery first. The sync then neither repeats nor withdraws it.
        state = unsynced;
        var first = check(waiting);
        assertEquals(List.of(snoozed), first.change().due().stream().map(AlarmQueue.Alert::key).toList());
        pull(40L, 41, new JSONArray(), new JSONObject());
        assertTrue(check(first.complete(), snoozed).change().due().isEmpty());

        // The desktop dismissed it, or moved it later. That replaces a snooze
        // it never received.
        for (Object theirs : List.of(JSONObject.NULL, until + TimeUnit.DAYS.toMillis(1))) {
            state = unsynced;
            pull(40L, 41, new JSONArray(), override(rang.id(), theirs));
            assertTrue(check(waiting).change().due().isEmpty());
        }
        // An earlier desktop snooze does not silence the later time chosen here.
        // It rings once, also after the owner swipes it away.
        state = unsynced;
        pull(40L, 41, new JSONArray(), override(rang.id(), until - 10 * MINUTE));
        var kept = check(waiting);
        assertEquals(List.of(snoozed), kept.change().due().stream().map(AlarmQueue.Alert::key).toList());
        assertTrue(check(kept.complete(), snoozed).change().due().isEmpty());
        assertTrue(check(kept.complete()).change().due().isEmpty());
    }

    private static JSONObject override(String id, Object at) throws Exception {
        return new JSONObject().put("reminder_overrides", new JSONObject()
                .put(id, new JSONObject().put("at", at).put("revision", 41)));
    }

    @Test public void aRevisionAloneDoesNotRefreshAndTheQueueKeepsEveryDetail() throws Exception {
        var start = session(30, null);
        var alert = alerts().get(0);
        command("update_task", new JSONObject().put("id", item).put("notes", "Bring sheet music")
                .put("expected_revision", item().getLong("revision")));
        var edited = alerts().get(0);
        assertTrue(edited.revision() > alert.revision());
        assertEquals(alert.face(0), edited.face(0));
        var ledger = AlarmQueue.Ledger.start("plan", queue(System.currentTimeMillis()));
        assertEquals(ledger, AlarmQueue.Ledger.read(ledger.encode()));
        // The page checks these before it shows an alert.
        var row = alert.json();
        assertEquals("session", row.getString("kind"));
        assertEquals(plan, row.getString("plan_id"));
        assertEquals(start.toLocalDate().toString(), row.getString("day"));
    }

    @Test public void aVeryLongTitleStaysOutOfTheIntentsAndIsStillCompared() throws Exception {
        session(30, null);
        var alert = alerts().get(0);
        String title = "x".repeat(199) + "📋".repeat(100_000);
        var parts = new String[]{title, title + "!"};
        var faces = new HashSet<String>();
        for (String name : parts) {
            var huge = new AlarmQueue.Alert(alert.id(), 1, alert.at(), name, alert.body(), alert.item(), alert.work());
            faces.add(huge.face(0));
            assertTrue(huge.face(0).length() < 100);
            assertEquals("x".repeat(199), huge.brief().getString("title"));
            for (var action : AlertAction.of(huge, 0)) assertTrue(action.request().toString().length() < 1_000);
        }
        assertEquals(2, faces.size());
    }

    @Test public void aQueueFromBeforeTheOfflineUpgradeHasNoButtons() throws Exception {
        session(30, null);
        // The online-only app stored the server's rows, which name a kind.
        var row = alerts().get(0).json();
        row.remove("basis");
        var old = AlarmQueue.read(new JSONObject().put("enabled", true).put("through", row.getLong("at"))
                .put("alarms", new JSONArray().put(row)), 0).pending().get(0);
        assertNull(old.work());
        assertTrue(AlertAction.of(old, 0).isEmpty());
    }
}
