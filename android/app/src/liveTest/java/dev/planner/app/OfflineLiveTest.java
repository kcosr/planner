package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.junit.Assert.*;

/** Real host JNI transitions and Android transport against disposable server SQLite. */
public final class OfflineLiveTest {
    @Rule public TemporaryFolder folder = new TemporaryFolder();
    private Process server;
    private URI origin;
    private Phone phone;

    @Before public void startServer() throws Exception {
        var builder = new ProcessBuilder(System.getProperty("planner.binary"), "--database",
                folder.getRoot().toPath().resolve("live.sqlite").toString(),
                "serve", "--listen", "127.0.0.1:0", "--zone", "UTC");
        builder.environment().remove("PLANNER_ORIGIN");
        builder.redirectError(ProcessBuilder.Redirect.INHERIT);
        server = builder.start();
        try (var output = new BufferedReader(new InputStreamReader(server.getInputStream(), StandardCharsets.UTF_8))) {
            String code = output.readLine().split(" ")[2];
            origin = PlannerApi.origin(output.readLine().split(" ")[2]);
            phone = new Phone(PlannerApi.pair(origin, "Phone", code));
        }
    }

    @After public void stopServer() throws Exception {
        if (server == null) return;
        server.destroy();
        if (!server.waitFor(5, TimeUnit.SECONDS)) server.destroyForcibly();
    }

    private Phone pairTablet() throws Exception {
        String code = PlannerApi.admin(origin, phone.identity, "/api/codes", new JSONObject()).getString("code");
        var tablet = new Phone(PlannerApi.pair(origin, "Tablet", code));
        tablet.pull();
        return tablet;
    }

    private static JSONObject only(JSONObject parent, String key) throws Exception {
        JSONArray rows = parent.getJSONArray(key);
        assertEquals(key, 1, rows.length());
        return rows.getJSONObject(0);
    }

    private final class Phone implements SyncSession.Writer {
        final PlannerApi.Identity identity;
        byte[] state;
        JSONObject status;

        Phone(PlannerApi.Identity identity) { this.identity = identity; }

        @Override public JSONObject status() { return status; }

        @Override public Object apply(String operation, JSONObject arg) throws Exception {
            var transition = Engine.apply(state, operation, arg);
            if (transition.state() != null) {
                state = transition.state();
                status = transition.status();
            }
            return transition.result();
        }

        JSONObject snapshot() throws Exception { return (JSONObject) apply("snapshot", new JSONObject()); }
        JSONObject item() throws Exception { return only(snapshot(), "items"); }
        JSONObject alarm() throws Exception { return only((JSONObject) apply("alarms", new JSONObject()), "alarms"); }

        void edit(String action, JSONObject body) throws Exception {
            apply("edit", new JSONObject().put("operation_id", UUID.randomUUID().toString())
                    .put("action", action).put("body", body));
        }

        void command(String name, JSONObject args) throws Exception {
            var step = new JSONObject().put("name", name).put("arguments", args);
            var batch = new JSONObject().put("steps", new JSONArray().put(step));
            // Batch guards refer to items. A view checks its own revision in update_view.
            if (name.equals("update_task")) {
                var guard = new JSONObject().put("id", args.getString("id"))
                        .put("revision", args.getLong("expected_revision"));
                batch.put("guard", new JSONArray().put(guard));
            }
            edit("batch", batch);
        }

        void create() throws Exception {
            var slot = new JSONObject().put("id", UUID.randomUUID().toString())
                    .put("day", LocalDate.now(ZoneOffset.UTC).plusDays(2).toString())
                    .put("start", "09:30").put("minutes", 45);
            command("create_task", new JSONObject().put("id", UUID.randomUUID().toString())
                    .put("list_id", only(snapshot(), "lists").getString("id"))
                    .put("title", "Review 📋").put("notes", "Original").put("session", slot));
        }

        void update(String field, String value) throws Exception {
            var row = item();
            command("update_task", new JSONObject().put("id", row.getString("id"))
                    .put("expected_revision", row.getLong("revision")).put(field, value));
        }

        long snooze() throws Exception {
            var reminder = alarm();
            long until = reminder.getLong("at") + 300_000;
            edit("snooze_reminder", new JSONObject().put("id", reminder.getString("id"))
                    .put("expected_revision", reminder.getLong("revision")).put("until", until));
            assertEquals(until, alarm().getLong("at"));
            return until;
        }

        /** Exactly what a notification for this alert would send. */
        JSONObject button(String name) throws Exception {
            var queue = AlarmQueue.read((JSONObject) apply("alarms", new JSONObject()), 0);
            return AlertAction.of(queue.pending().get(0), 0).stream().filter(a -> a.name().equals(name))
                    .findFirst().orElseThrow().request();
        }

        void pull() throws Exception {
            var delta = PlannerApi.pull(origin, identity, status);
            if (status != null) assertEquals(status.getLong("after"), delta.getLong("after"));
            apply("pull", delta);
        }

        String attempt() throws Exception {
            var bytes = apply("attempt", new JSONObject());
            assertTrue(bytes instanceof String);
            return (String) bytes;
        }

        JSONObject send(String bytes, boolean settle) throws Exception {
            String operation = new JSONObject(bytes).getString("operation_id");
            return PlannerApi.send(origin, identity, bytes, operation, settle);
        }

        void receipt(String bytes, String kind, JSONObject value) throws Exception {
            apply("receipt", new JSONObject().put("operation_id", new JSONObject(bytes).getString("operation_id"))
                    .put(kind, value));
        }

        void syncOne() throws Exception {
            String bytes = attempt();
            receipt(bytes, "receipt", send(bytes, false));
            pull();
            assertEquals(0, status.getInt("pending"));
        }
    }

    private static JSONObject call(ProcessBuilder command) throws Exception {
        var child = command.start();
        try {
            assertTrue(child.waitFor(10, TimeUnit.SECONDS));
            assertEquals(0, child.exitValue());
            var output = new String(child.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            return new JSONObject(output);
        } finally {
            child.destroyForcibly();
        }
    }

    @Test(timeout = 60_000) public void nativeDisplayAcknowledgementDoesNotChangeThePlan() throws Exception {
        phone.pull();
        long cursor = phone.status.getLong("after");
        var inbox = only(phone.snapshot(), "lists");
        var agent = PlannerApi.admin(origin, phone.identity, "/api/agents", new JSONObject().put("name", "Guide")
                .put("preset", "custom").put("tools", new JSONArray().put("show_on_device").put("list_lists")));
        var filter = new JSONObject().put("lists", new JSONArray().put(inbox.getString("name")));
        var args = new JSONObject().put("screen", "lists").put("filter", filter).put("focus", true)
                .put("operation_id", UUID.randomUUID().toString());
        var command = new ProcessBuilder(System.getProperty("planner.binary"), "call", "show_on_device", args.toString());
        command.environment().put("PLANNER_URL", origin.toString());
        command.environment().put("PLANNER_TOKEN", agent.getString("token"));
        command.redirectError(ProcessBuilder.Redirect.INHERIT);

        var connected = new CompletableFuture<Long>();
        var worker = Executors.newSingleThreadExecutor();
        try {
            var listener = worker.submit(() -> {
                try (var events = new PlannerApi.Events()) {
                    events.listen(origin, phone.identity, connected::complete, (event, id) -> {
                        if (!event.equals("display")) return;
                        try {
                            var reply = new JSONObject().put("request_id", id).put("action", "open");
                            var target = PlannerApi.display(origin, phone.identity, reply).getJSONObject("target");
                            assertEquals("lists", target.getString("screen"));
                            var resolved = target.getJSONObject("filter");
                            assertEquals(inbox.getString("id"), resolved.getJSONArray("lists").getString(0));
                            assertTrue(target.getBoolean("focus"));
                            assertFalse(resolved.has("focus"));
                            PlannerApi.display(origin, phone.identity, reply.put("action", "opened"));
                            events.close();
                        } catch (Exception e) { throw new AssertionError(e); }
                    });
                }
                return null;
            });
            assertEquals(cursor, connected.get(10, TimeUnit.SECONDS).longValue());
            String status = call(command).getString("status");
            listener.get(10, TimeUnit.SECONDS);
            // A slow acknowledgement can arrive after the CLI has already returned.
            assertEquals("opened", status.equals("sent") ? call(command).getString("status") : status);
            assertEquals(cursor, PlannerApi.pull(origin, phone.identity, phone.status).getLong("seq"));
        } finally {
            worker.shutdownNow();
        }
    }

    @Test(timeout = 60_000) public void nativeSelectionCanAnswerLiveAndLeaveAfterTheStreamCloses() throws Exception {
        phone.pull();
        phone.create();
        phone.syncOne();
        var item = phone.item().getString("id");
        long generation = phone.status.getLong("generation");
        var rows = TaskSelection.Rows.parse(new JSONObject().put("generation", generation)
                .put("tasks", new JSONArray().put(item)));
        var agent = PlannerApi.admin(origin, phone.identity, "/api/agents", new JSONObject().put("name", "Reader")
                .put("preset", "custom").put("tools", new JSONArray().put("get_selection").put("list_tasks")));
        var command = new ProcessBuilder(System.getProperty("planner.binary"), "call", "get_selection");
        command.environment().put("PLANNER_URL", origin.toString());
        command.environment().put("PLANNER_TOKEN", agent.getString("token"));
        command.redirectError(ProcessBuilder.Redirect.INHERIT);

        var ready = new CompletableFuture<Void>();
        var leave = new CompletableFuture<Void>();
        var worker = Executors.newSingleThreadExecutor();
        var page = new TaskSelection((enabled, failed) -> assertFalse(failed));
        try {
            var listener = worker.submit(() -> {
                try (var events = new PlannerApi.Events()) {
                    events.listen(origin, phone.identity, seq -> {}, (event, id) -> {
                        if (event.equals("selection")) {
                            page.connect(id, report -> {
                                try { PlannerApi.selection(origin, phone.identity, report, phone.status); }
                                catch (Exception error) { throw new AssertionError(error); }
                            });
                            page.mirror(rows);
                            ready.complete(null);
                        } else if (event.equals("selection_read")) {
                            page.read(id);
                            leave.orTimeout(10, TimeUnit.SECONDS).join();
                            events.close();
                        }
                    });
                }
                return null;
            });
            ready.get(10, TimeUnit.SECONDS);
            var live = call(command);
            assertEquals("live", live.getString("status"));
            assertEquals(item, only(live, "tasks").getString("task_id"));
            leave.complete(null);
            listener.get(10, TimeUnit.SECONDS);
            page.leave(generation);
            var left = call(command);
            assertEquals("departed", left.getString("status"));
            assertEquals(item, only(left, "tasks").getString("task_id"));
            // Re-enter and clear while the replacement stream is still connecting.
            page.returning();
            assertEquals("unavailable", call(command).getString("status"));
            page.mirror(TaskSelection.Rows.parse(new JSONObject().put("generation", generation)
                    .put("tasks", new JSONArray())));
            page.leave(generation);
            assertEquals("empty", call(command).getString("status"));
            assertEquals(phone.status.getLong("after"), PlannerApi.pull(origin, phone.identity, phone.status).getLong("seq"));
        } finally {
            leave.complete(null);
            worker.shutdownNow();
        }
    }

    @Test(timeout = 60_000) public void offlineEstimateCanBeClearedOnAnotherDevice() throws Exception {
        phone.pull();
        var tablet = pairTablet();
        var id = UUID.randomUUID().toString();
        phone.command("create_task", new JSONObject().put("id", id)
                .put("list_id", only(phone.snapshot(), "lists").getString("id"))
                .put("title", "Review").put("estimate_minutes", 35));
        assertEquals(35, phone.item().getInt("estimate_minutes"));
        phone.syncOne();
        tablet.pull();
        var task = tablet.item();
        assertEquals(35, task.getInt("estimate_minutes"));
        tablet.command("update_task", new JSONObject().put("id", id)
                .put("expected_revision", task.getLong("revision")).put("estimate_minutes", JSONObject.NULL));
        tablet.syncOne();
        phone.pull();
        assertFalse(phone.item().has("estimate_minutes"));
    }

    @Test(timeout = 60_000) public void estimateFilterSyncsAndCanBeReplacedWithBlankOnly() throws Exception {
        phone.pull();
        assertEquals(10, phone.status.getInt("protocol"));
        var tablet = pairTablet();
        var id = UUID.randomUUID().toString();
        phone.command("create_view", new JSONObject().put("id", id).put("name", "Effort")
                .put("all_lists", true).put("min_estimate_minutes", 5).put("max_estimate_minutes", 15));
        phone.syncOne();
        tablet.pull();
        var range = only(tablet.snapshot(), "views");
        assertEquals(5, range.getInt("min_estimate_minutes"));
        assertEquals(15, range.getInt("max_estimate_minutes"));
        tablet.command("update_view", new JSONObject().put("id", id).put("focus_on_open", "off")
                .put("expected_revision", range.getLong("revision")).put("all_lists", true).put("no_estimate", true));
        tablet.syncOne();
        phone.pull();
        var missing = only(phone.snapshot(), "views");
        assertEquals("off", missing.getString("focus_on_open"));
        assertTrue(missing.getBoolean("no_estimate"));
        assertTrue(missing.isNull("min_estimate_minutes"));
        assertTrue(missing.isNull("max_estimate_minutes"));
    }

    @Test(timeout = 60_000) public void sameNamedListAndViewSurviveVersionSkewAndRebase() throws Exception {
        phone.pull();
        var tablet = pairTablet();
        String inbox = only(phone.snapshot(), "lists").getString("id");
        String view = UUID.randomUUID().toString();
        phone.command("create_view", new JSONObject().put("id", view).put("name", "Studio")
                .put("lists", new JSONArray().put(inbox)));
        // Even an unchanged feed must stop a new phone sending edits to an older server.
        var older = PlannerApi.pull(origin, phone.identity, phone.status).put("protocol", 1);
        var failure = assertThrows(Engine.Failure.class, () -> phone.apply("pull", older));
        assertEquals("wrong_format", failure.error.getString("code"));
        assertTrue(failure.getMessage().contains("server"));
        assertEquals(1, phone.status.getInt("pending"));

        String list = UUID.randomUUID().toString();
        tablet.command("create_list", new JSONObject().put("id", list).put("name", "Studio"));
        tablet.syncOne();
        phone.pull();
        phone.syncOne();
        tablet.pull();
        for (var replica : new Phone[]{phone, tablet}) {
            var data = replica.snapshot();
            var filter = only(data, "views");
            assertEquals("Studio", filter.getString("name"));
            assertEquals(view, filter.getString("id"));
            assertEquals(inbox, filter.getJSONArray("lists").getString(0));
            var lists = data.getJSONArray("lists");
            assertEquals(2, lists.length());
            var studio = lists.getJSONObject(lists.getJSONObject(0).getString("id").equals(inbox) ? 1 : 0);
            assertEquals(list, studio.getString("id"));
            assertEquals("Studio", studio.getString("name"));
        }
    }

    @Test(timeout = 60_000) public void anotherVerifiedAddressSettlesAnUploadWithoutDuplicatingIt() throws Exception {
        phone.pull();
        phone.create();
        String bytes = phone.attempt();
        // The service commits this save. The phone loses the reply and changes address.
        var receipt = phone.send(bytes, false);
        assertTrue(phone.status.getBoolean("in_flight"));
        var route = new HttpRoute();
        var other = URI.create("http://second-address.invalid");
        var calls = new java.util.ArrayList<String>();
        try {
            var server = new ServerConnection(other, phone.identity);
            // Both paths terminate on the one disposable service. Keep it bound to loopback.
            assertTrue(route.run(other, url -> {
                assertEquals(other.getHost(), url.getHost());
                calls.add(url.getPath());
                return (java.net.HttpURLConnection) origin.resolve(url.getFile()).toURL().openConnection();
            }, () -> server.verified(phone::status, () -> {
                assertEquals(bytes, phone.attempt());
                return new SyncSession(other, phone.identity, phone).drain();
            })));
        } finally {
            route.retire(Runnable::run);
        }
        assertEquals(java.util.List.of("/api/sync/verify", "/api/sync/push", "/api/sync/pull"), calls);
        assertEquals(0, phone.status.getInt("pending"));
        assertEquals(receipt.getLong("seq"), phone.status.getLong("after"));
        var remote = PlannerApi.pull(origin, phone.identity, null);
        assertEquals(phone.item().getString("id"), only(remote, "items").getString("id"));
    }

    @Test(timeout = 60_000) public void lostReplySurvivesRestartAndSnoozePreservesTabletEdit() throws Exception {
        phone.pull();
        var tablet = pairTablet();
        long cursor = phone.status.getLong("after");
        phone.create();
        String id = phone.item().getString("id");
        assertEquals("Review 📋", phone.alarm().getString("title"));
        assertEquals(0, PlannerApi.pull(origin, tablet.identity, null).getJSONArray("items").length());

        String bytes = phone.attempt();
        var checkpoint = folder.newFile().toPath();
        Files.write(checkpoint, phone.state);
        phone.send(bytes, false); // Committed remotely, but no local receipt before process death.
        tablet.pull();
        long accepted = tablet.status.getLong("after");
        tablet.update("title", "Tablet title");
        tablet.syncOne();

        phone = new Phone(phone.identity);
        phone.state = Files.readAllBytes(checkpoint);
        long until = phone.snooze();
        assertTrue(phone.status.getBoolean("in_flight"));
        assertEquals(bytes, phone.attempt());
        var ack = phone.send(bytes, false);
        assertEquals(accepted, ack.getLong("seq"));
        phone.receipt(bytes, "receipt", ack);
        assertEquals(cursor, phone.status.getLong("after"));
        assertTrue(phone.status.getBoolean("awaiting_pull"));
        phone.pull();
        assertEquals("Tablet title", phone.item().getString("title"));
        assertEquals(until, phone.alarm().getLong("at"));
        phone.syncOne();
        tablet.pull();
        assertEquals(id, tablet.item().getString("id"));
        assertEquals("Tablet title", tablet.alarm().getString("title"));
        assertEquals(until, tablet.alarm().getLong("at"));
        assertEquals(phone.status.getLong("after"), tablet.status.getLong("after"));
    }

    @Test(timeout = 60_000) public void staleArrivalShowsBothNotesAndPublishesTheReviewedMerge() throws Exception {
        phone.pull();
        phone.create();
        phone.syncOne();
        var tablet = pairTablet();
        phone.update("notes", "Phone note");
        String delayed = phone.attempt();
        tablet.update("notes", "Tablet note");
        tablet.syncOne();

        var rejection = assertThrows(PlannerApi.Rejected.class, () -> phone.send(delayed, false));
        assertEquals(409, rejection.status);
        assertEquals("stale_head", rejection.code());
        phone.receipt(delayed, "error", rejection.error);
        phone.pull();
        var conflict = only(phone.status, "conflicts");
        assertEquals("Original", only(conflict.getJSONObject("original"), "items").getString("notes"));
        assertEquals("Phone note", only(conflict.getJSONObject("phone"), "items").getString("notes"));
        assertEquals("Tablet note", only(conflict.getJSONObject("server"), "items").getString("notes"));
        assertEquals(JSONObject.NULL, phone.apply("attempt", new JSONObject()));

        String merged = "Tablet note\nPhone note";
        phone.apply("resolve", new JSONObject().put("id", conflict.getString("id"))
                .put("review_seq", conflict.getLong("review_seq")).put("choice", "edit").put("notes", merged));
        phone.syncOne();
        tablet.pull();
        assertEquals(merged, tablet.item().getString("notes"));
        assertEquals(0, phone.status.getJSONArray("conflicts").length());
    }

    @Test(timeout = 60_000) public void addedNoteJoinsTabletEditOnceWithoutReview() throws Exception {
        phone.pull();
        phone.create();
        phone.syncOne();
        var tablet = pairTablet();
        phone.command("append_note", new JSONObject().put("id", phone.item().getString("id"))
                .put("text", "Shared again"));
        assertEquals("Original\n\nShared again", phone.item().getString("notes"));
        String delayed = phone.attempt();
        tablet.update("notes", "Tablet note");
        tablet.update("title", "Tablet title");
        for (int i = 0; i < 2; i++) {
            String bytes = tablet.attempt();
            tablet.receipt(bytes, "receipt", tablet.send(bytes, false));
            tablet.pull();
        }

        var rejection = assertThrows(PlannerApi.Rejected.class, () -> phone.send(delayed, false));
        assertEquals("stale_head", rejection.code());
        phone.receipt(delayed, "error", rejection.error);
        phone.pull();
        assertEquals(0, phone.status.getJSONArray("conflicts").length());
        String bytes = phone.attempt();
        phone.send(bytes, false); // The first reply is lost. Repeating it must not add the text twice.
        phone.receipt(bytes, "receipt", phone.send(bytes, false));
        phone.pull();
        tablet.pull();
        for (var replica : new Phone[]{phone, tablet}) {
            assertEquals("Tablet title", replica.item().getString("title"));
            assertEquals("Tablet note\n\nShared again", replica.item().getString("notes"));
            assertEquals(0, replica.status.getInt("pending"));
        }
    }

    @Test(timeout = 60_000) public void phoneOnlyImportMapsInboxAndPreservesSnoozeAndPrivateControls() throws Exception {
        phone.apply("init", new JSONObject().put("zone", "UTC"));
        phone.create();
        phone.edit("preference", new JSONObject().put("key", "addToTop")
                .put("previous", JSONObject.NULL).put("value", true));
        long until = phone.snooze();
        assertEquals("local", phone.status.getString("mode"));
        var tablet = pairTablet();
        var remote = PlannerApi.pull(origin, phone.identity, null);
        String destination = only(remote, "lists").getString("id");
        var arg = new JSONObject().put("remote", remote);
        var preview = (JSONObject) phone.apply("preview", arg);
        var inbox = only(preview, "collisions");
        assertEquals(destination, inbox.getString("target"));
        assertEquals(0, preview.getInt("untransferred"));
        var choices = new JSONObject().put(inbox.getString("id"), new JSONObject().put("target", destination));
        phone.apply("import", arg.put("stamp", preview.getString("stamp")).put("choices", choices));

        String bytes = phone.attempt();
        assertEquals("import", new JSONObject(bytes).getString("action"));
        assertEquals(0, PlannerApi.pull(origin, tablet.identity, null).getJSONArray("items").length());
        var accepted = phone.send(bytes, false);
        var settled = phone.send(bytes, true);
        assertEquals(accepted.getLong("seq"), settled.getLong("seq"));
        phone.receipt(bytes, "receipt", settled);
        phone.pull();
        tablet.pull();
        assertEquals(0, phone.status.getInt("pending"));
        assertEquals(destination, tablet.item().getString("list"));
        assertEquals(until, tablet.alarm().getLong("at"));
        assertTrue(phone.snapshot().getJSONObject("settings").getBoolean("addToTop"));
        assertFalse(tablet.snapshot().getJSONObject("settings").has("addToTop"));
    }

    @Test(timeout = 60_000) public void notificationActionsSyncOnceAndIgnoreWorkTheTabletMoved() throws Exception {
        phone.pull();
        phone.create();
        phone.syncOne();
        var tablet = pairTablet();
        var snooze = phone.button("snooze");
        var finish = phone.button("finish");
        long before = phone.alarm().getLong("at");
        // This alert is two days ahead. A picked time still has to move it later.
        snooze.remove("minutes");
        snooze.put("until", before + 600_000);
        var saved = (JSONObject) phone.apply("alert_action", snooze);
        assertEquals(saved.toString(), phone.apply("alert_action", snooze).toString());
        assertEquals(1, phone.status.getInt("pending"));
        phone.syncOne();
        tablet.pull();
        assertEquals(before + 600_000, tablet.alarm().getLong("at"));
        assertThrows(Engine.Failure.class, () -> phone.apply("alert_action", finish));

        var current = phone.button("finish");
        var session = only(tablet.item(), "plans");
        var move = new JSONObject().put("id", session.getString("id")).put("day", session.getString("day"))
                .put("expected_revision", session.getLong("revision")).put("start", "13:00");
        tablet.edit("batch", new JSONObject().put("steps", new JSONArray()
                .put(new JSONObject().put("name", "reschedule_session").put("arguments", move))));
        tablet.syncOne();
        phone.pull();
        var stale = assertThrows(Engine.Failure.class, () -> phone.apply("alert_action", current));
        assertEquals("stale_alert", stale.error.getString("code"));
        assertEquals(0, phone.status.getInt("pending"));
        phone.apply("alert_action", phone.button("finish"));
        phone.syncOne();
        tablet.pull();
        assertTrue(only(tablet.item(), "plans").getBoolean("finished"));
        assertFalse(tablet.item().optBoolean("done"));
    }
}
