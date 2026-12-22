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

    private JSONObject apply(String operation, JSONObject arg) throws Exception {
        var transition = Engine.apply(state, operation, arg);
        if (transition.state() != null) state = transition.state();
        return transition.object();
    }

    @Before public void create() throws Exception {
        apply("init", new JSONObject().put("zone", "UTC"));
        list = apply("snapshot", new JSONObject()).getJSONArray("lists").getJSONObject(0).getString("id");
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

    private static JSONObject slot(LocalDateTime start) throws Exception {
        return new JSONObject().put("day", start.toLocalDate().toString())
                .put("start", start.toLocalTime().toString()).put("minutes", 30);
    }

    private void session(long offset, String repeat) throws Exception {
        command("create_task", new JSONObject().put("id", item).put("list_id", list).put("title", "Practice")
                .put("session", slot(minute(offset)).put("id", plan).putOpt("repeat", repeat)));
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
        assertNotEquals(alert.face(), current.face());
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
        assertEquals(alert.face(), open.valid().get(alert.key()).face());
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
        String face = alert.face();
        var session = item().getJSONArray("plans").getJSONObject(0);
        command("reschedule_session", new JSONObject().put("id", plan).put("day", day.toString())
                .put("start", "11:00").put("expected_revision", session.getLong("revision")));
        var current = queue(System.currentTimeMillis(), alert.key()).valid().get(alert.key());
        assertNotNull(current);
        assertNotEquals(face, current.face());
        stale(button(alert, "finish"));
        apply("alert_action", button(current, "finish"));
        assertTrue(item().getJSONArray("plans").getJSONObject(0).getBoolean("finished"));
    }

    @Test public void aRevisionAloneDoesNotRefreshAndTheQueueKeepsEveryDetail() throws Exception {
        session(30, null);
        var alert = alerts().get(0);
        command("update_task", new JSONObject().put("id", item).put("notes", "Bring sheet music")
                .put("expected_revision", item().getLong("revision")));
        var edited = alerts().get(0);
        assertTrue(edited.revision() > alert.revision());
        assertEquals(alert.face(), edited.face());
        var ledger = AlarmQueue.Ledger.start("plan", queue(System.currentTimeMillis()));
        assertEquals(ledger, AlarmQueue.Ledger.read(ledger.encode()));
        // The page checks these before it shows an alert.
        var row = alert.json();
        assertEquals("session", row.getString("kind"));
        assertEquals(plan, row.getString("plan_id"));
        assertEquals(minute(30).toLocalDate().toString(), row.getString("day"));
    }

    @Test public void aVeryLongTitleStaysOutOfTheIntentsAndIsStillCompared() throws Exception {
        session(30, null);
        var alert = alerts().get(0);
        String title = "x".repeat(199) + "📋".repeat(100_000);
        var parts = new String[]{title, title + "!"};
        var faces = new HashSet<String>();
        for (String name : parts) {
            var huge = new AlarmQueue.Alert(alert.id(), 1, alert.at(), name, alert.body(), alert.item(), alert.work());
            faces.add(huge.face());
            assertTrue(huge.face().length() < 100);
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
