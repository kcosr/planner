package dev.planner.app;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

import static org.junit.Assert.*;

/** Runs the Android HTTP client against a fresh Planner binary with disposable SQLite data. */
public final class PlannerLiveTest {
    @Rule public TemporaryFolder folder = new TemporaryFolder();

    private static JSONObject web(URI origin, String cookie, String path, JSONObject body, int expected)
            throws Exception {
        var call = (HttpURLConnection) origin.resolve(path).toURL().openConnection();
        try {
            call.setRequestProperty("Cookie", cookie);
            call.setRequestProperty("X-Planner", "1");
            call.setReadTimeout(10_000);
            if (body != null) {
                call.setRequestMethod("POST");
                call.setRequestProperty("Content-Type", "application/json");
                call.setDoOutput(true);
                try (var out = call.getOutputStream()) {
                    out.write(body.put("operation_id", UUID.randomUUID().toString())
                            .toString().getBytes(StandardCharsets.UTF_8));
                }
            }
            assertEquals(path, expected, call.getResponseCode());
            if (expected != 200) return null;
            try (var input = new BufferedReader(new InputStreamReader(call.getInputStream(), StandardCharsets.UTF_8))) {
                return new JSONObject(input.readLine());
            }
        } finally {
            call.disconnect();
        }
    }

    @Test(timeout = 60_000) public void nativePairLinkedSessionSnapshotMuteAndRevoke() throws Exception {
        var builder = new ProcessBuilder(System.getProperty("planner.binary"), "--database",
                folder.getRoot().toPath().resolve("test.sqlite").toString(), "serve", "--listen", "127.0.0.1:0");
        builder.environment().remove("PLANNER_ORIGIN");
        builder.redirectError(ProcessBuilder.Redirect.INHERIT);
        var process = builder.start();
        try (var reader = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8))) {
            String code = reader.readLine().split(" ")[2];
            URI origin = PlannerApi.origin(reader.readLine().split(" ")[2]);
            var paired = PlannerApi.pair(origin, "Disposable Android", code);
            assertThrows(PlannerApi.Rejected.class, () -> PlannerApi.pair(origin, "Duplicate", code));
            String header = PlannerApi.session(origin, paired.token());
            assertTrue(header.contains("HttpOnly"));
            String cookie = header.split(";")[0];
            var state = web(origin, cookie, "/api/sync/pull", null, 200);
            String list = state.getJSONArray("lists").getJSONObject(0).getString("id");
            var id = UUID.randomUUID();
            LocalDate date = LocalDate.now(ZoneOffset.UTC).plusDays(1);
            var session = new JSONObject().put("day", date.toString()).put("start", "10:00").put("minutes", 60);
            var item = new JSONObject().put("id", id.toString()).put("list_id", list).put("title", "Design notes")
                    .put("due", date.plusDays(1).toString()).put("session", session);
            var task = web(origin, cookie, "/api/ops/create_task", item, 200);
            var due = new JSONObject().put("source", "deadline").put("id", id.toString())
                    .put("expected_revision", task.getLong("revision")).put("when_due", "on_date");
            var revised = web(origin, cookie, "/api/ops/set_reminder", due, 200);
            var work = new JSONObject().put("source", "item").put("id", id.toString())
                    .put("expected_revision", revised.getLong("revision"))
                    .put("minutes_before", new JSONArray().put(5).put(0));
            web(origin, cookie, "/api/ops/set_reminder", work, 200);
            var snapshot = AlarmQueue.read(PlannerApi.alarms(origin, paired.token()), System.currentTimeMillis());
            assertTrue(snapshot.enabled());
            assertEquals(3, snapshot.pending().size());
            assertEquals(id, snapshot.pending().get(0).item());
            assertEquals("Design notes", snapshot.pending().get(0).title());
            assertEquals(300_000, snapshot.pending().get(1).at() - snapshot.pending().get(0).at());
            var wake = snapshot.pending().get(0);
            var deadline = snapshot.pending().get(2);
            var postponed = new JSONObject().put("id", wake.id()).put("expected_revision", wake.revision())
                    .put("until", wake.at() + 120_000);
            web(origin, cookie, "/api/ops/snooze_reminder", postponed, 200);
            var snoozed = AlarmQueue.read(PlannerApi.alarms(origin, paired.token()), System.currentTimeMillis());
            assertEquals(wake.id(), snoozed.pending().get(0).id());
            assertTrue(snoozed.pending().get(0).revision() > wake.revision());
            assertEquals(wake.at() + 120_000, snoozed.nextTime());
            assertEquals(deadline, snoozed.pending().get(2));
            var cancel = new JSONObject().put("id", wake.id())
                    .put("expected_revision", snoozed.pending().get(0).revision());
            web(origin, cookie, "/api/ops/dismiss_reminder", cancel, 200);
            var dismissed = AlarmQueue.read(PlannerApi.alarms(origin, paired.token()), System.currentTimeMillis());
            assertEquals(2, dismissed.pending().size());
            var ledger = AlarmQueue.Ledger.start("plan", snoozed);
            var refresh = ledger.evaluate(dismissed, dismissed.refreshed(), dismissed.refreshed(), 0);
            assertTrue(refresh.change().due().isEmpty());
            var replaced = refresh.complete().queue();
            assertEquals(dismissed.pending(), replaced.pending());
            assertTrue(replaced.advance(snoozed.nextTime()).due().isEmpty());
            assertEquals(deadline, replaced.pending().get(1));
            var settings = state.getJSONObject("settings");
            var pause = new JSONObject().put("key", "enabled").put("value", false)
                    .put("previous", settings.has("enabled") ? settings.get("enabled") : JSONObject.NULL);
            web(origin, cookie, "/api/preference", pause, 200);
            var muted = AlarmQueue.read(PlannerApi.alarms(origin, paired.token()), System.currentTimeMillis());
            assertFalse(muted.enabled());
            assertEquals(0, muted.nextTime());
            assertEquals(dismissed.pending(), muted.pending());
            String rotated = PlannerApi.session(origin, paired.token()).split(";")[0];
            web(origin, cookie, "/api/sync/pull", null, 401);
            web(origin, rotated, "/api/sync/pull", null, 200);
            PlannerApi.revoke(origin, paired);
            web(origin, rotated, "/api/sync/pull", null, 401);
            assertEquals(401, assertThrows(PlannerApi.Rejected.class,
                    () -> PlannerApi.alarms(origin, paired.token())).status);
        } finally {
            process.destroy();
            if (!process.waitFor(5, TimeUnit.SECONDS)) process.destroyForcibly();
        }
    }
}
