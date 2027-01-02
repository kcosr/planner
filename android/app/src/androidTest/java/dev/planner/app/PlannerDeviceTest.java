package dev.planner.app;

import android.Manifest;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobScheduler;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.os.PowerManager;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebView;
import android.widget.CompoundButton;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.lifecycle.Lifecycle;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.ByteArrayOutputStream;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

@RunWith(AndroidJUnit4.class)
public class PlannerDeviceTest {
    private final Instrumentation runner = InstrumentationRegistry.getInstrumentation();
    private final Context app = runner.getTargetContext();
    private final String registration = UUID.randomUUID().toString();
    private final String item = UUID.randomUUID().toString();
    private MainActivity activity;
    private boolean disposable;

    @Before public void setup() {
        assertTrue("Use the debug test application", app.getPackageName().endsWith(".debug"));
        assertNull("Use a disposable emulator with no existing Planner data", Device.current(app));
        assertEquals("Use an empty debug installation", "empty", Phone.mode(app));
        disposable = true;
        Reminders.setup(app);
        if (Build.VERSION.SDK_INT >= 33
                && app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            // A fresh installation starts with notifications denied. Planner's own
            // reminder switch is independent of that system permission.
            assertFalse(Reminders.allowed(app));
            runner.getUiAutomation().grantRuntimePermission(app.getPackageName(), Manifest.permission.POST_NOTIFICATIONS);
        }
        assertTrue(Reminders.allowed(app));
    }

    @After public void done() {
        if (activity != null) runner.runOnMainSync(activity::finish);
        if (!disposable) return;
        runner.runOnMainSync(() -> {
            Reminders.setBackground(app, true);
            Phone.setBackground(app, true);
        });
        if (!Phone.mode(app).equals("empty")) complete(done -> Phone.unpair(app, true, done));
        runner.runOnMainSync(() -> {
            Reminders.reset(app);
            PlannerBrowser.clearStorage(app);
        });
        Recovery.clear(app);
    }

    private void complete(Consumer<Phone.Done> start) {
        assertNull(phoneError(start));
    }

    private String phoneError(Consumer<Phone.Done> start) {
        var finished = new AtomicBoolean();
        var problem = new AtomicReference<String>();
        runner.runOnMainSync(() -> start.accept((result, error) -> {
            problem.set(error);
            finished.set(true);
        }));
        await("phone operation", finished::get);
        return problem.get();
    }

    private void await(String what, BooleanSupplier test) {
        long limit = SystemClock.elapsedRealtime() + TimeUnit.MINUTES.toMillis(3);
        while (!test.getAsBoolean()) {
            if (SystemClock.elapsedRealtime() > limit) fail("Timed out waiting for " + what);
            SystemClock.sleep(250);
        }
    }

    private void awaitUi(String what, BooleanSupplier test) {
        await(what, () -> {
            AtomicBoolean matches = new AtomicBoolean();
            runner.runOnMainSync(() -> matches.set(test.getAsBoolean()));
            return matches.get();
        });
    }

    private void launch() {
        activity = (MainActivity) runner.startActivitySync(new Intent(app, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK));
    }

    private void back() {
        runner.runOnMainSync(() -> activity.getOnBackPressedDispatcher().onBackPressed());
    }

    private void changeBackCallback(String expression) {
        AtomicBoolean ready = new AtomicBoolean();
        runner.runOnMainSync(() -> web().evaluateJavascript("window.plannerBack = " + expression,
                result -> ready.set(true)));
        await("page Back callback", ready::get);
    }

    private WebView web() {
        FrameLayout holder = activity.findViewById(R.id.browser);
        return (WebView) holder.getChildAt(0);
    }

    private Intent share(String text) {
        return new Intent(Intent.ACTION_SEND).setType("text/plain").setPackage(app.getPackageName())
                .putExtra(Intent.EXTRA_TEXT, text).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    private String evaluate(String expression) {
        var result = new AtomicReference<String>();
        runner.runOnMainSync(() -> web().evaluateJavascript(expression, result::set));
        await("WebView evaluation", () -> result.get() != null);
        return result.get();
    }

    @Test public void shareRequiresPlainTextAndBoundsPendingData() throws Exception {
        var queue = new SharedText();
        assertNotNull(share("hello").resolveActivity(app.getPackageManager()));
        assertNull(share("hello").setType("image/png").resolveActivity(app.getPackageManager()));
        assertEquals(R.string.share_empty, queue.accept(share(" ").putExtra(Intent.EXTRA_TITLE, "File")));
        assertEquals(R.string.share_empty, queue.accept(share("\u00a0\u2009\ufeff")));
        assertEquals(R.string.share_empty, queue.accept(share("Text").setAction(Intent.ACTION_VIEW)));
        assertEquals(R.string.share_empty, queue.accept(share("file").setType("application/pdf")));
        assertEquals(R.string.share_large, queue.accept(share(new String(new char[131072]) + "x")));
        assertNull(queue.take());
        assertEquals(0, queue.accept(share("https://example.test").putExtra(Intent.EXTRA_TITLE, "Article")));
        assertEquals("Article", new JSONObject(queue.take()).getString("subject"));
        for (int i = 0; i < 8; i++) assertEquals(0, queue.accept(share("Task " + i)));
        assertEquals(R.string.share_full, queue.accept(share("Overflow")));
        queue.clear();
        assertNull(queue.take());
    }

    private void workspace() {
        awaitUi("bundled entry", () -> web() != null && web().isShown());
        awaitJs("offline workspace", "!!document.querySelector('.entryInput input')");
        assertEquals("true", evaluate("location.origin === " + JSONObject.quote(PlannerBrowser.ORIGIN)));
        assertEquals("true", evaluate("typeof PlannerAndroid.postMessage === 'function'"));
        assertEquals("\"\"", evaluate("document.cookie"));
    }

    private void awaitJs(String what, String test) {
        await(what, () -> "true".equals(evaluate("Boolean(" + test + ")")));
    }

    @Test public void largeNoteSurvivesReopenAndInterruptedWriteKeepsLastGeneration() throws Exception {
        complete(done -> Phone.create(app, "UTC", done));
        var empty = new JSONObject();
        // Cross the typical Android CursorWindow boundary with one record.
        String notes = new String(new char[1100000]).replace('\0', 'Ž');
        JSONObject edit = new JSONObject();
        try (var store = new PlanStore(app)) {
            byte[] original = store.read();
            var snapshot = Engine.apply(original, "snapshot", empty).object();
            var args = new JSONObject().put("id", item).put("title", "Long note").put("notes", notes)
                    .put("list_id", snapshot.getJSONArray("lists").getJSONObject(0).getString("id"));
            var step = new JSONObject().put("name", "create_task").put("arguments", args);
            var batch = new JSONObject().put("steps", new JSONArray().put(step));
            edit.put("action", "batch").put("operation_id", UUID.randomUUID().toString()).put("body", batch);
            var next = Engine.apply(original, "edit", edit);
            store.getWritableDatabase().execSQL("CREATE TEMP TRIGGER abort_write BEFORE INSERT ON replica "
                    + "WHEN new.part=2 BEGIN SELECT RAISE(ABORT,'interrupted'); END");
            assertThrows(android.database.sqlite.SQLiteException.class, () -> store.save(store.binding(), next));
            assertArrayEquals(original, store.read());
        }
        try (var reopened = new PlanStore(app)) {
            var snapshot = Engine.apply(reopened.read(), "snapshot", empty).object();
            assertEquals(0, snapshot.getJSONArray("items").length());
        }
        var response = new AtomicReference<JSONObject>();
        Phone.request(app, "edit", edit, response::set);
        await("large edit", () -> response.get() != null);
        assertFalse(response.get().has("error"));
        try (var reopened = new PlanStore(app)) {
            var snapshot = Engine.apply(reopened.read(), "snapshot", empty).object();
            assertEquals(notes, snapshot.getJSONArray("items").getJSONObject(0).getString("notes"));
        }
    }

    @Test public void replacedPlanRejectsEarlierBrowserRequests() throws Exception {
        complete(done -> Phone.create(app, "UTC", done));
        String first = Phone.status(app).getString("planKey");
        complete(done -> Phone.unpair(app, true, done));
        complete(done -> Phone.create(app, "UTC", done));
        assertNotEquals(first, Phone.status(app).getString("planKey"));
        var response = new AtomicReference<JSONObject>();
        runner.runOnMainSync(() -> Phone.request(app, first, "snapshot", new JSONObject(), response::set));
        await("expired browser request", () -> response.get() != null);
        assertTrue(response.get().has("error"));
        assertFalse(response.get().has("result"));
    }

    @Test public void offlineSharesUseTheRealEditorAndSurviveReload() throws Exception {
        complete(done -> Phone.create(app, "UTC", done));
        String text = "https://example.test/open?q=1&v=2\n" + new String(new char[64 * 1024]).replace('\0', 'Ž');
        activity = (MainActivity) runner.startActivitySync(share(text)
                .putExtra(Intent.EXTRA_SUBJECT, "First").addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK));
        workspace();
        String field = "document.querySelector('dialog input.titleField')?.value";
        awaitJs("first shared draft", field + " === 'First'");
        assertEquals("\"/\"", evaluate("location.pathname+location.search+location.hash"));
        assertEquals("true", evaluate("!!document.querySelector('dialog a.itemLink')"));
        app.startActivity(share("Second"));
        assertEquals("\"First\"", evaluate(field));
        evaluate("document.querySelector('dialog button[type=submit]').click()");
        awaitJs("queued share", field + " === 'Second'");
        evaluate("document.querySelector('dialog button[type=submit]').click()");
        awaitJs("two tasks", "!document.querySelector('dialog') && document.body.innerText.includes('Second')");
        evaluate("window.beforeReload=true");
        runner.runOnMainSync(() -> web().reload());
        awaitJs("new document", "!window.beforeReload && document.querySelector('.entryInput input')");
        workspace();
        awaitJs("reloaded list", "document.body.innerText.includes('First') && document.body.innerText.includes('Second')");
        assertEquals("false", evaluate("!!document.querySelector('dialog')"));
        var response = new AtomicReference<JSONObject>();
        runner.runOnMainSync(() -> Phone.request(app, "snapshot", new JSONObject(), response::set));
        await("SQLite snapshot", () -> response.get() != null);
        var items = response.get().getJSONObject("result").getJSONArray("items");
        assertEquals(2, items.length());
        var first = items.getJSONObject(items.getJSONObject(0).getString("title").equals("First") ? 0 : 1);
        assertEquals("First", first.getString("title"));
        assertEquals(text.substring(text.indexOf('\n') + 1), first.getString("notes"));

        // Missing assets and out-of-origin requests are never a remote UI fallback.
        evaluate("fetch('/missing.js').then(r=>window.missing=r.status)");
        awaitJs("local 404", "window.missing === 404");
        assertEquals("true", evaluate("performance.getEntriesByType('resource').every(x=>x.name.startsWith(location.origin+'/'))"));
        evaluate("fetch('https://example.test/').catch(()=>window.foreignBlocked=true)");
        awaitJs("foreign request blocked", "window.foreignBlocked");
    }

    @Test public void quickEntryBackAndPhoneSettingsWorkWithoutPairing() {
        launch();
        awaitUi("first launch", () -> activity.findViewById(R.id.local).isShown());
        runner.runOnMainSync(() -> activity.findViewById(R.id.connect).performClick());
        awaitUi("connection form", () -> activity.findViewById(R.id.pair).isShown());
        back();
        awaitUi("return to setup", () -> activity.findViewById(R.id.local).isShown());
        complete(done -> Phone.create(app, "UTC", done));
        workspace();
        evaluate("(()=>{const e=document.querySelector('.entryInput input');"
                + "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'Local task');"
                + "e.dispatchEvent(new Event('input',{bubbles:true}));e.form.requestSubmit()})()");
        awaitJs("quick entry", "document.body.innerText.includes('Local task')");
        evaluate("PlannerAndroid.postMessage(JSON.stringify({id:'settings',method:'settings',body:{}}))");
        awaitUi("phone settings", () -> activity.findViewById(R.id.device).isShown());
        assertEquals("local", Phone.mode(app));
        assertNull(Device.current(app));
        runner.runOnMainSync(() -> {
            activity.onNewIntent(share("  "));
            assertTrue(activity.findViewById(R.id.device).isShown());
            activity.onNewIntent(share("Already opened").addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY));
            assertTrue(activity.findViewById(R.id.device).isShown());
            activity.findViewById(R.id.background).performClick();
        });
        awaitUi("background disabled", () -> !((CompoundButton) activity.findViewById(R.id.background)).isChecked());
        assertFalse(Reminders.background(app));
        back();
        workspace();
        assertEquals("true", evaluate("document.body.innerText.includes('Local task')"));
        evaluate("document.querySelector('.destinations button:nth-child(2)').click()");
        awaitJs("Day tab", "document.querySelector('.dayLayout')");
        evaluate("document.querySelector('.destinations button').click()");
        awaitJs("Lists tab", "document.querySelector('.entries')");
        // A tablet may start with the sidebar pinned.
        evaluate("if(document.querySelector('#library')) document.querySelector('.brandline button').click()");
        awaitJs("sidebar hidden", "!document.querySelector('#library')");
        back();
        awaitJs("Back opens sidebar on Lists", "document.querySelector('#library.overlay')"
                + " && document.querySelector('.entries')");
        evaluate("document.querySelector('#library.overlay button').click()");
        awaitJs("sidebar dismissed", "!document.querySelector('#library.overlay')");
        changeBackCallback("undefined");
        back();
        awaitUi("missing Back callback offers recovery", () -> activity.findViewById(R.id.device).isShown());
        back();
        changeBackCallback("() => false");
        back();
        awaitUi("root hands Back to Android", () -> activity.isFinishing()
                || !activity.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED));
        launch();
        workspace();
        assertEquals("true", evaluate("document.body.innerText.includes('Local task')"));
        assertFalse(Reminders.background(app));
    }

    private final class PairedPlan {
        final String token = "native_" + UUID.randomUUID();
        final String epoch = UUID.randomUUID().toString();
        final TestServer.Reply pairing = TestServer.Reply.json(
                "{\"id\":\"" + registration + "\",\"token\":\"" + token + "\"}");
        final TestServer.Reply baseline = TestServer.Reply.json(
                "{\"device_id\":\"" + registration + "\",\"epoch\":\"" + epoch
                + "\",\"seq\":1,\"alarm_seq\":1,\"format\":9,\"protocol\":10,\"complete\":true,"
                + "\"after\":null,\"settings\":{\"zone\":\"UTC\"},\"items\":[],\"views\":[],\"tags\":[],"
                + "\"lists\":[{\"id\":\"" + UUID.randomUUID() + "\",\"name\":\"Inbox\",\"revision\":1,\"order\":0}],"
                + "\"removed\":{\"items\":[],\"lists\":[],\"tags\":[],\"views\":[],\"settings\":[]}}");

        TestServer.Reply verify(TestServer.Request request, boolean revoked) {
            return ProofServer.verified(request, new PlannerApi.Identity(registration, token), epoch, 1, revoked);
        }
    }

    @Test public void nativeCredentialNeverEntersWebViewAndRevocationLocksCopy() throws Exception {
        var plan = new PairedPlan();
        var granted = new AtomicBoolean(true);
        var authorization = new AtomicReference<String>();
        var displayAuthorization = new AtomicReference<String>();
        var requestedUI = new AtomicBoolean();
        var form = new AtomicReference<String>();
        try (var server = new TestServer(request -> {
            if (request.path().equals("/api/pair")) {
                form.set(request.body());
                return plan.pairing;
            }
            if (request.path().equals("/api/sync/verify")) return plan.verify(request, !granted.get());
            if (!granted.get()) return new TestServer.Reply(401, "Content-Type: application/json",
                    "{\"error\":{\"code\":\"unauthorized\",\"message\":\"Pair this device\"}}");
            if (request.path().startsWith("/api/sync/pull")) {
                authorization.set(request.headers().get("Authorization"));
                return plan.baseline;
            }
            if (request.path().equals("/api/sync/events") || request.path().equals("/api/sync/events?display=6&selection=1")) {
                if (request.path().endsWith("?display=6&selection=1")) displayAuthorization.set(request.headers().get("Authorization"));
                return new TestServer.Reply(200, "Content-Type: text/event-stream", "data: 1\n\n");
            }
            requestedUI.set(true);
            return new TestServer.Reply(404, "Content-Type: text/plain", "");
        })) {
            Recovery.setPassphrase(app, "disposable recovery test");
            complete(done -> Phone.pair(app, server.origin(), "Test phone", "031415", done));
            launch();
            workspace();
            assertTrue(form.get().contains("031415"));
            assertEquals("Bearer " + plan.token, authorization.get());
            await("visible page subscribed to display requests", () -> displayAuthorization.get() != null);
            assertEquals("Bearer " + plan.token, displayAuthorization.get());
            assertFalse(requestedUI.get());
            assertFalse(Device.storage(app).getAll().toString().contains(plan.token));
            assertEquals(plan.token, Device.current(app).credential(app).token());
            awaitUi("no paired origin cookie", () -> CookieManager.getInstance().getCookie(server.origin() + "/") == null);
            runner.runOnMainSync(() -> Phone.setBackground(app, false));
            assertFalse(Phone.background(app));
            assertTrue(Reminders.background(app));
            var jobs = app.getSystemService(JobScheduler.class);
            await("separate background jobs", () -> jobs.getPendingJob(RefreshJob.PERIODIC) == null
                    && jobs.getPendingJob(RefreshJob.MAINTENANCE) != null);
            granted.set(false);
            runner.runOnMainSync(() -> Phone.sync(app));
            awaitUi("local copy locked", () -> activity.findViewById(R.id.locked).isShown() && web() == null);
            assertNull(Device.current(app));
            assertFalse(Recovery.matches(app, "incorrect phrase"));
            assertTrue(Recovery.matches(app, "disposable recovery test"));
            complete(done -> Phone.recover(app, Phone.status(app).optString("planKey"), done));
            workspace();
            assertEquals("local", Phone.mode(app));
        }
    }

    private void assertPendingOn(Device device, String planKey, String connection, TestServer server) throws Exception {
        var status = request("status", new JSONObject());
        assertTrue(status.getBoolean("twoAddresses"));
        assertEquals(connection, status.getString("connection"));
        assertEquals(server.origin().toString(), status.getString("origin"));
        assertEquals(planKey, status.getString("planKey"));
        assertEquals(1, status.getInt("pending"));
        assertEquals(device, Device.current(app));
        assertEquals(server.origin(), ServerAddresses.load(app, device).active());
    }

    @Test public void switchingAddressesRetriesTheSamePendingSaveAndKeepsOnePairing() throws Exception {
        var plan = new PairedPlan();
        var pairings = new AtomicInteger();
        class Address {
            final AtomicInteger verified = new AtomicInteger();
            volatile boolean refusing, refused, sentBeforeVerification;
            volatile TestServer.Request upload;

            TestServer.Reply reply(TestServer.Request request) {
                if (request.path().equals("/api/pair")) {
                    pairings.incrementAndGet();
                    return plan.pairing;
                }
                if (request.path().equals("/api/sync/verify")) {
                    var proof = plan.verify(request, false);
                    if (refusing) {
                        refused = true;
                        return new TestServer.Reply(401, "Content-Type: application/json", "{}");
                    }
                    verified.incrementAndGet();
                    return proof;
                }
                if (refusing || verified.get() == 0) sentBeforeVerification = true;
                if (request.path().startsWith("/api/sync/pull")) return plan.baseline;
                if (request.path().equals("/api/sync/push")) upload = request;
                // Leave delivery uncertain so the next address has to retry it.
                return new TestServer.Reply(503, "Content-Type: text/plain", "");
            }
        }
        var home = new Address();
        var away = new Address();
        try (var local = new TestServer(home::reply); var tailscale = new TestServer(away::reply)) {
            Recovery.setPassphrase(app, "disposable recovery test");
            complete(done -> Phone.pair(app, local.origin(), "Test phone", "031415", done));
            await("initial download", () -> Phone.status(app).optLong("lastSync") > 0
                    && !Phone.status(app).optBoolean("syncing"));
            var device = Device.current(app);
            var original = ServerAddresses.load(app, device);
            var planKey = Phone.status(app).getString("planKey");
            assertFalse(request("status", new JSONObject()).getBoolean("twoAddresses"));

            home.refusing = true;
            command("create_task", new JSONObject().put("id", item).put("list_id", list()).put("title", "Offline"));
            await("unverified 401", () -> home.refused && !Phone.status(app).optBoolean("syncing"));
            assertEquals("paired", Phone.mode(app));
            assertNull(home.upload);
            assertNotNull("An unverified refusal cannot confirm unpairing",
                    phoneError(done -> Phone.unpair(app, false, done)));
            var both = original.edit(local.origin(), tailscale.origin());
            away.refusing = true;
            assertNotNull(phoneError(done -> Phone.addresses(app, planKey, original, both, done)));
            assertTrue(away.refused);
            assertEquals(device, Device.current(app));
            assertEquals(original, ServerAddresses.load(app, device));
            // A valid new Home URL must not replace the original when the second field fails.
            var replacement = new Address();
            try (var other = new TestServer(replacement::reply)) {
                var changed = original.edit(other.origin(), tailscale.origin());
                var problem = phoneError(done -> Phone.addresses(app, planKey, original, changed, done));
                assertTrue(replacement.verified.get() > 0);
                assertNotNull(problem);
                assertTrue(problem, problem.contains("Tailscale"));
                assertEquals(original, ServerAddresses.load(app, device));
            }
            away.refusing = false;
            complete(done -> Phone.addresses(app, planKey, original, both, done));
            assertPendingOn(device, planKey, "local", local);
            int checks = away.verified.get();
            assertTrue("Verify before saving", checks > 0);
            assertNull(away.upload);

            // Correcting the fields offline keeps the active URL and pending operation.
            away.refusing = true;
            away.refused = false;
            var reversed = both.edit(tailscale.origin(), local.origin());
            complete(done -> Phone.addresses(app, planKey, both, reversed, done));
            assertPendingOn(device, planKey, "tailscale", local);
            complete(done -> Phone.addresses(app, planKey, reversed, both, done));
            assertPendingOn(device, planKey, "local", local);
            assertFalse(away.refused);
            away.refusing = false;

            assertTrue(reply("selectAddress", new JSONObject().put("connection", "tailscale")).getBoolean("result"));
            await("first upload", () -> away.upload != null && !Phone.status(app).optBoolean("syncing"));
            assertTrue("Verify again for sync", away.verified.get() > checks);
            assertEquals("Bearer " + plan.token, away.upload.headers().get("Authorization"));
            assertPendingOn(device, planKey, "tailscale", tailscale);
            try (var reopened = new PlanStore(app)) {
                assertTrue(reopened.binding().matches(device));
                assertEquals(planKey, reopened.binding().key());
                assertEquals(away.upload.body(), Engine.apply(reopened.read(), "attempt", new JSONObject()).result());
            }

            checks = home.verified.get();
            home.refusing = false;
            assertTrue(reply("selectAddress", new JSONObject().put("connection", "local")).getBoolean("result"));
            await("retried upload", () -> home.upload != null && !Phone.status(app).optBoolean("syncing"));
            assertTrue("Verify before retry", home.verified.get() > checks);
            assertEquals(away.upload.body(), home.upload.body());
            assertFalse(home.sentBeforeVerification || away.sentBeforeVerification);
            assertEquals(1, pairings.get());
            assertPendingOn(device, planKey, "local", local);
            var items = request("snapshot", new JSONObject()).getJSONArray("items");
            assertEquals(1, items.length());
            assertEquals(item, items.getJSONObject(0).getString("id"));

            assertTrue(Recovery.matches(app, "disposable recovery test"));
            complete(done -> Phone.disconnect(app, planKey, done));
            assertEquals("local", Phone.mode(app));
            assertNull(Device.current(app));
            assertEquals(original, ServerAddresses.load(app, device));
            var copy = request("snapshot", new JSONObject()).getJSONArray("items");
            assertEquals("Offline", copy.getJSONObject(0).getString("title"));
        }
    }

    @Test public void upgradeRetainsPreviouslyQueuedAlertsUntilFirstDownload() throws Exception {
        try (var server = new TestServer(request -> new TestServer.Reply(503, "Content-Type: text/plain", ""))) {
            Device.save(app, server.origin(), new PlannerApi.Identity(registration, "synthetic"));
            long now = System.currentTimeMillis(), at = now + 2_000;
            String snapshot = "{\"enabled\":true,\"through\":" + (now + 3_600_000) + ",\"alarms\":["
                    + alert("work", at) + "," + alert("due", at) + "]}";
            Device.storage(app).edit().putString("snapshot", snapshot).putLong("refreshed", now).commit();
            assertEquals("setup", Phone.mode(app));
            var manager = app.getSystemService(NotificationManager.class);
            var ready = new AtomicBoolean();
            runner.runOnMainSync(() -> Reminders.recheck(app, () -> ready.set(true)));
            await("upgraded alarm queue", ready::get);
            SystemClock.sleep(Math.max(0, at + 100 - System.currentTimeMillis()));
            app.sendBroadcast(new Intent(app, AlarmReceiver.class));
            app.sendBroadcast(new Intent(app, AlarmReceiver.class));
            String plan = "setup:" + registration;
            var expected = Set.of(new AlarmQueue.Key("work", at).tag(plan), new AlarmQueue.Key("due", at).tag(plan));
            await("one session and one due notification", () -> postedTags(manager).containsAll(expected));
            var posted = postedTags(manager);
            assertEquals(expected, new HashSet<>(posted));
            assertEquals("Each alert is posted once", 2, posted.size());
            runner.runOnMainSync(() -> Reminders.setBackground(app, false));
            await("cancelled notifications", () -> manager.getActiveNotifications().length == 0);
            assertEquals(registration, Device.current(app).id());
        }
    }

    /** The tag of every open notification except the group summary that Android adds by itself. */
    private static List<String> postedTags(NotificationManager manager) {
        // 0x400 is Notification.FLAG_AUTOGROUP_SUMMARY, which the SDK hides. A
        // summary posted by the application lacks it and still counts.
        int automatic = Notification.FLAG_GROUP_SUMMARY | 0x400;
        var tags = new ArrayList<String>();
        for (var post : manager.getActiveNotifications()) {
            if ((post.getNotification().flags & automatic) != automatic) tags.add(post.getTag());
        }
        return tags;
    }

    private String alert(String id, long at) {
        return "{\"id\":\"" + id + "\",\"revision\":1,\"at\":" + at + ",\"item_id\":\"" + item
                + "\",\"title\":\"Atlas\",\"body\":\"Draft FAQ\"}";
    }

    private JSONObject reply(String method, JSONObject body) {
        var response = new AtomicReference<JSONObject>();
        runner.runOnMainSync(() -> Phone.request(app, method, body, response::set));
        await(method, () -> response.get() != null);
        assertFalse(response.get().toString(), response.get().has("error"));
        return response.get();
    }

    private JSONObject request(String method, JSONObject body) throws Exception {
        return reply(method, body).getJSONObject("result");
    }

    private void recheck() {
        var ready = new AtomicBoolean();
        runner.runOnMainSync(() -> Reminders.recheck(app, () -> ready.set(true)));
        await("alarm queue", ready::get);
    }

    /** An empty phone-only plan and the next minute that leaves time to schedule something. */
    private LocalDateTime nextMinute() {
        complete(done -> Phone.create(app, "UTC", done));
        recheck();
        var next = LocalDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.MINUTES).plusMinutes(1);
        return millis(next) < System.currentTimeMillis() + 10_000 ? next.plusMinutes(1) : next;
    }

    private static long millis(LocalDateTime time) {
        return time.toInstant(ZoneOffset.UTC).toEpochMilli();
    }

    private void command(String name, JSONObject args) throws Exception {
        var step = new JSONObject().put("name", name).put("arguments", args);
        request("edit", new JSONObject().put("operation_id", UUID.randomUUID().toString()).put("action", "batch")
                .put("body", new JSONObject().put("steps", new JSONArray().put(step))));
    }

    private String list() throws Exception {
        return request("snapshot", new JSONObject()).getJSONArray("lists").getJSONObject(0).getString("id");
    }

    private JSONObject plan() throws Exception {
        return request("snapshot", new JSONObject()).getJSONArray("items").getJSONObject(0).getJSONArray("plans")
                .getJSONObject(0);
    }

    private StatusBarNotification deliver(LocalDateTime at) {
        SystemClock.sleep(Math.max(0, millis(at) + 100 - System.currentTimeMillis()));
        app.sendBroadcast(new Intent(app, AlarmReceiver.class));
        var manager = app.getSystemService(NotificationManager.class);
        await("notification", () -> manager.getActiveNotifications().length == 1);
        return manager.getActiveNotifications()[0];
    }

    /** A block has to end by midnight. One minute fits after any start. */
    private static JSONObject slot(LocalDateTime start) throws Exception {
        return new JSONObject().put("day", start.toLocalDate().toString())
                .put("start", start.toLocalTime().toString()).put("minutes", 1);
    }

    /** A repeating session that rings at the next minute, and its notification. */
    private StatusBarNotification ring() throws Exception {
        var start = nextMinute();
        command("create_task", new JSONObject().put("id", item).put("list_id", list()).put("title", "Practice")
                .put("session", slot(start).put("repeat", "daily")));
        return deliver(start);
    }

    private JSONArray alarms() throws Exception {
        return alarms(System.currentTimeMillis());
    }

    private JSONArray alarms(long from) throws Exception {
        return request("alarms", new JSONObject().put("from", from)).getJSONArray("alarms");
    }

    @Test public void aNotificationButtonFinishesOneOccurrenceOnce() throws Exception {
        var post = ring();
        var actions = post.getNotification().actions;
        assertEquals(3, actions.length);
        assertEquals(app.getString(R.string.alert_finish), actions[0].title);
        assertEquals(app.getString(R.string.alert_snooze), actions[1].title);
        assertEquals(app.getString(R.string.alert_more), actions[2].title);
        if (Build.VERSION.SDK_INT >= 31) {
            assertTrue(actions[0].isAuthenticationRequired());
            assertFalse(actions[1].isAuthenticationRequired());
        }
        // Another check must neither repeat nor withdraw a valid notification.
        recheck();
        var manager = app.getSystemService(NotificationManager.class);
        assertEquals(post.getPostTime(), manager.getActiveNotifications()[0].getPostTime());

        actions[0].actionIntent.send();
        actions[0].actionIntent.send();
        await("handled notification", () -> manager.getActiveNotifications().length == 0);
        var task = request("snapshot", new JSONObject()).getJSONArray("items").getJSONObject(0);
        assertFalse(task.optBoolean("done"));
        assertEquals(2, task.getJSONArray("plans").length());
        long seq = Phone.status(app).getLong("seq");
        // The other buttons no longer describe a current alert.
        actions[1].actionIntent.send();
        SystemClock.sleep(1_000);
        assertEquals(seq, Phone.status(app).getLong("seq"));
        // Midnight can pass during this test. Compare the occurrence that rang.
        var rang = LocalDateTime.ofEpochSecond(post.getNotification().when / 1000, 0, ZoneOffset.UTC).toLocalDate();
        assertEquals(rang.plusDays(1).toString(), alarms().getJSONObject(0).getString("day"));
    }

    @Test public void morePicksASnoozeOverTheCurrentScreen() throws Exception {
        var post = ring();
        var monitor = runner.addMonitor(AlertActivity.class.getName(), null, false);
        var manager = app.getSystemService(NotificationManager.class);
        AlertActivity picker = null;
        try {
            post.getNotification().actions[2].actionIntent.send();
            picker = (AlertActivity) runner.waitForMonitorWithTimeout(monitor, TimeUnit.MINUTES.toMillis(1));
            assertNotNull("picker", picker);
            var screen = picker;
            awaitUi("snooze choices", () -> choice(screen, R.string.alert_1h) != null);
            runner.runOnMainSync(() -> {
                assertEquals("Practice", ((TextView) screen.findViewById(R.id.alert_title)).getText().toString());
                assertNotNull(choice(screen, R.string.alert_finish));
                assertNotNull(choice(screen, R.string.alert_reschedule));
                assertTrue(choice(screen, R.string.alert_1h).performClick());
            });
            await("handled notification", () -> manager.getActiveNotifications().length == 0);
            awaitUi("picker closes", screen::isFinishing);
            long hour = System.currentTimeMillis() + TimeUnit.HOURS.toMillis(1);
            assertEquals(hour, alarms().getJSONObject(0).getLong("at"), TimeUnit.MINUTES.toMillis(5));
            assertEquals("local", Phone.mode(app));
        } finally {
            runner.removeMonitor(monitor);
            if (picker != null) runner.runOnMainSync(picker::finish);
        }
    }

    private static View choice(Activity screen, int label) {
        ViewGroup rows = screen.findViewById(R.id.alert_choices);
        for (int i = 0; i < rows.getChildCount(); i++) {
            TextView text = rows.getChildAt(i).findViewById(R.id.choice_label);
            if (text != null && screen.getString(label).contentEquals(text.getText())) return rows.getChildAt(i);
        }
        return null;
    }

    @Test public void moreOpensTheFullPickerForThatAlert() throws Exception {
        var post = ring();
        var key = AlarmQueue.Key.read(post.getTag(), Phone.status(app).getString("planKey"));
        var link = new AlertLink(UUID.fromString(item), key.id(), key.at(), AlertLink.SNOOZE);
        activity = (MainActivity) runner.startActivitySync(link.intent(app)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK));
        workspace();
        awaitJs("date field", "document.activeElement?.type === 'date'");
        assertEquals("\"/\"", evaluate("location.pathname+location.search"));
        // Opening the screen changes nothing. The notification stays until a choice.
        assertEquals(1, app.getSystemService(NotificationManager.class).getActiveNotifications().length);
    }

    @Test public void aButtonHeldFromAReplacedNotificationCannotFinishMovedWork() throws Exception {
        // The Day list clock keeps its time when its session moves.
        var clock = nextMinute();
        String day = clock.toLocalDate().toString();
        command("create_task", new JSONObject().put("id", item).put("list_id", list()).put("title", "Draft"));
        command("add_to_day_list", new JSONObject().put("task_id", item).put("day", day));
        command("set_reminder", new JSONObject().put("id", plan().getString("id")).put("source", "plan")
                .put("expected_revision", plan().getLong("revision")).put("clock", clock.toLocalTime().toString()));
        command("schedule_day_entry", new JSONObject().put("id", plan().getString("id"))
                .put("expected_revision", plan().getLong("revision")).put("start", "22:00").put("minutes", 30));
        command("set_reminder", new JSONObject().put("id", plan().getString("id")).put("source", "plan")
                .put("expected_revision", plan().getLong("revision")).put("off", true));
        var before = deliver(clock);
        var manager = app.getSystemService(NotificationManager.class);
        var held = before.getNotification().actions[0].actionIntent;
        assertEquals(app.getString(R.string.alert_finish), before.getNotification().actions[0].title);

        command("reschedule_session", new JSONObject().put("id", plan().getString("id")).put("day", day)
                .put("start", "23:00").put("expected_revision", plan().getLong("revision")));
        await("refreshed notification", () -> manager.getActiveNotifications().length == 1
                && manager.getActiveNotifications()[0].getPostTime() != before.getPostTime());
        var after = manager.getActiveNotifications()[0];
        assertEquals(before.getTag(), after.getTag());
        var current = after.getNotification().actions[0].actionIntent;
        assertNotEquals(held, current);
        assertNotEquals(before.getNotification().actions[2].actionIntent,
                after.getNotification().actions[2].actionIntent);

        long seq = Phone.status(app).getLong("seq");
        held.send();
        SystemClock.sleep(1_000);
        assertEquals(seq, Phone.status(app).getLong("seq"));
        assertFalse(plan().optBoolean("finished"));
        assertEquals(1, manager.getActiveNotifications().length);
        current.send();
        await("handled notification", () -> manager.getActiveNotifications().length == 0);
        assertTrue(plan().getBoolean("finished"));
    }

    @Test public void theStartButtonLeavesAnOpenNotificationOnceItPasses() throws Exception {
        var rings = nextMinute();
        var start = rings.plusMinutes(1);
        command("create_event", slot(start).put("id", item).put("list_id", list()).put("title", "Review"));
        command("set_reminder", new JSONObject().put("id", plan().getString("id")).put("source", "plan")
                .put("expected_revision", plan().getLong("revision")).put("minutes_before", new JSONArray().put(1)));
        var actions = deliver(rings).getNotification().actions;
        assertEquals(3, actions.length);
        assertEquals(app.getString(R.string.alert_start), actions[1].title);
        var manager = app.getSystemService(NotificationManager.class);
        // Its own wake-up updates it. No edit or sync happens here.
        await("start removed", () -> manager.getActiveNotifications()[0].getNotification().actions.length == 2);
        assertTrue(System.currentTimeMillis() >= millis(start));
    }

    @Test public void anOpenPickerFollowsTheClockAndKeepsItsRows() throws Exception {
        var post = ring();
        var monitor = runner.addMonitor(AlertActivity.class.getName(), null, false);
        AlertActivity picker = null;
        try {
            post.getNotification().actions[2].actionIntent.send();
            picker = (AlertActivity) runner.waitForMonitorWithTimeout(monitor, TimeUnit.MINUTES.toMillis(1));
            assertNotNull("picker", picker);
            var screen = picker;
            awaitUi("snooze choices", () -> choice(screen, R.string.alert_10m) != null);
            var row = new AtomicReference<View>();
            var time = new AtomicReference<String>();
            runner.runOnMainSync(() -> {
                row.set(choice(screen, R.string.alert_10m));
                time.set(((TextView) row.get().findViewById(R.id.choice_time)).getText().toString());
            });
            awaitUi("next minute", () -> !((TextView) row.get().findViewById(R.id.choice_time)).getText().toString()
                    .equals(time.get()));
            runner.runOnMainSync(() -> {
                assertSame(row.get(), choice(screen, R.string.alert_10m));
                // Simulate a second tap replacing a picker with a save in flight.
                var choices = screen.findViewById(R.id.alert_choices);
                choices.setAlpha(0.5f);
                screen.onNewIntent(screen.getIntent());
                assertEquals(1f, choices.getAlpha(), 0f);
                Phone.changed();
            });
            awaitUi("reopened choices", () -> choice(screen, R.string.alert_10m) != null);
            complete(done -> Phone.unpair(app, true, done));
            awaitUi("picker closed after plan removal", screen::isFinishing);
            runner.runOnMainSync(() -> {
                assertEquals("", ((TextView) screen.findViewById(R.id.alert_title)).getText().toString());
                assertEquals("", ((TextView) screen.findViewById(R.id.alert_body)).getText().toString());
                assertNull(choice(screen, R.string.alert_10m));
            });
        } finally {
            runner.removeMonitor(monitor);
            if (picker != null) runner.runOnMainSync(picker::finish);
        }
    }

    /** Run one shell command to its end and return what it printed. */
    private String shell(String command) throws Exception {
        try (var output = new ParcelFileDescriptor.AutoCloseInputStream(
                runner.getUiAutomation().executeShellCommand(command))) {
            var bytes = new ByteArrayOutputStream();
            for (int b; (b = output.read()) >= 0; ) bytes.write(b);
            return bytes.toString("UTF-8").trim();
        }
    }

    private static final String PIN = "1111";

    /**
     * This changes the lock screen, so it needs a separate opt-in. Never touch
     * a lock that was already there. See docs/android.md for the argument.
     */
    private void requireUnsecuredEmulator(KeyguardManager keyguard) throws Exception {
        assumeTrue("Pass -e plannerDisposableEmulator true to let this test set a temporary PIN",
                "true".equals(InstrumentationRegistry.getArguments().getString("plannerDisposableEmulator")));
        assertTrue("Set a temporary PIN only on an emulator",
                "1".equals(shell("getprop ro.boot.qemu")) || "1".equals(shell("getprop ro.kernel.qemu")));
        assertFalse("This emulator already has a screen lock. Use a new one.", keyguard.isDeviceSecure());
    }

    /** Open the screen on the locked phone and wait until Android asks for the PIN. */
    private UnlockActivity askForPin(KeyguardManager keyguard, Intent tap, List<UnlockActivity> opened)
            throws Exception {
        // The lock screen turns itself off after a few seconds.
        shell("input keyevent KEYCODE_WAKEUP");
        await("lit screen", app.getSystemService(PowerManager.class)::isInteractive);
        var monitor = runner.addMonitor(UnlockActivity.class.getName(), null, false);
        UnlockActivity screen;
        try {
            app.startActivity(tap);
            screen = (UnlockActivity) runner.waitForMonitorWithTimeout(monitor, TimeUnit.MINUTES.toMillis(1));
        } finally {
            runner.removeMonitor(monitor);
        }
        assertNotNull("unlock screen", screen);
        opened.add(screen);
        // It asks once it has the focus. After that, only the PIN entry takes it.
        awaitUi("PIN entry", () -> screen.isFinishing() || screen.asked && !screen.hasWindowFocus());
        assertFalse("The unlock request ended before anyone answered it", screen.isFinishing());
        assertTrue(keyguard.isDeviceLocked());
        return screen;
    }

    /** The PIN entry can miss keys while it slides in. Three tries stay below Android's limit of five. */
    private void enterPin(KeyguardManager keyguard) throws Exception {
        for (int tries = 0; tries < 3 && keyguard.isDeviceLocked(); tries++) {
            shell("input text " + PIN);
            shell("input keyevent KEYCODE_ENTER");
            long limit = SystemClock.elapsedRealtime() + 4_000;
            while (keyguard.isDeviceLocked() && SystemClock.elapsedRealtime() < limit) SystemClock.sleep(100);
        }
        assertFalse("The PIN did not unlock the phone", keyguard.isDeviceLocked());
    }

    /** The screen that Android 10 and 11 open for Finish and Complete. */
    @Test public void aLockedPhoneSavesNothingUntilItsOwnerUnlocksIt() throws Exception {
        var keyguard = app.getSystemService(KeyguardManager.class);
        requireUnsecuredEmulator(keyguard);
        var power = app.getSystemService(PowerManager.class);
        var opened = new ArrayList<UnlockActivity>();
        var post = ring();
        var manager = app.getSystemService(NotificationManager.class);
        var key = AlarmQueue.Key.read(post.getTag(), Phone.status(app).getString("planKey"));
        var basis = alarms(post.getNotification().when).getJSONObject(0).getJSONObject("basis");
        var finish = AlertAction.request(AlertAction.shown(key.id(), key.at(), basis), "finish");
        var tap = UnlockActivity.intent(app, Phone.status(app).getString("planKey"), finish);
        long seq = Phone.status(app).getLong("seq");
        assertFalse("A screen lock was added during this test", keyguard.isDeviceSecure());
        String set = shell("locksettings set-pin " + PIN);
        // There was no lock before, so a lock now is this test's own.
        assertTrue("Could not set a temporary PIN: " + set, keyguard.isDeviceSecure());
        try {
            shell("input keyevent KEYCODE_SLEEP");
            await("locked phone", () -> !power.isInteractive() && keyguard.isDeviceLocked());
            var cancelled = askForPin(keyguard, tap, opened);
            assertEquals(seq, Phone.status(app).getLong("seq"));
            shell("input keyevent KEYCODE_BACK");
            awaitUi("cancelled request", cancelled::isFinishing);
            SystemClock.sleep(2_000);
            assertTrue(keyguard.isDeviceLocked());
            assertEquals(seq, Phone.status(app).getLong("seq"));
            assertEquals(1, manager.getActiveNotifications().length);

            // A second try with the PIN. The snooze never needed one.
            askForPin(keyguard, tap, opened);
            SystemClock.sleep(1_000);
            assertEquals(seq, Phone.status(app).getLong("seq"));
            assertEquals(1, manager.getActiveNotifications().length);
            enterPin(keyguard);
            await("handled notification", () -> manager.getActiveNotifications().length == 0);
            assertFalse(keyguard.isDeviceLocked());
            assertTrue(Phone.status(app).getLong("seq") > seq);
        } finally {
            shell("locksettings clear --old " + PIN);
            // Leave the screen usable for the next test, also after a failure.
            runner.runOnMainSync(() -> opened.forEach(Activity::finishAndRemoveTask));
            shell("input keyevent KEYCODE_WAKEUP");
            shell("wm dismiss-keyguard");
        }
        assertFalse("The temporary PIN " + PIN + " is still set", keyguard.isDeviceSecure());
    }

    @Test public void aButtonCannotReachAReplacementPlan() throws Exception {
        var action = ring().getNotification().actions[0].actionIntent;
        complete(done -> Phone.unpair(app, true, done));
        var manager = app.getSystemService(NotificationManager.class);
        await("withdrawn notification", () -> manager.getActiveNotifications().length == 0);
        complete(done -> Phone.create(app, "UTC", done));
        long seq = Phone.status(app).getLong("seq");
        try {
            action.send();
        } catch (PendingIntent.CanceledException alsoSafe) {
            // Android may retire the intent with its notification.
        }
        SystemClock.sleep(1_000);
        assertEquals(seq, Phone.status(app).getLong("seq"));
    }
}
