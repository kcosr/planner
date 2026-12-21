package dev.planner.app;

import android.Manifest;
import android.app.Instrumentation;
import android.app.NotificationManager;
import android.app.job.JobScheduler;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.SystemClock;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebView;
import android.widget.CompoundButton;
import android.widget.EditText;
import android.widget.FrameLayout;

import androidx.lifecycle.Lifecycle;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.HashSet;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class PlannerDeviceTest {
    private final Instrumentation runner = InstrumentationRegistry.getInstrumentation();
    private final Context app = runner.getTargetContext();
    private final String registration = UUID.randomUUID().toString();
    private final String item = UUID.randomUUID().toString();
    private MainActivity activity;

    @Before public void setup() {
        assertTrue("Use the debug test application", app.getPackageName().endsWith(".debug"));
        assertNull("Use a disposable emulator with no existing Planner data", Device.current(app));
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
        var device = Device.current(app);
        if (device != null && device.id().equals(registration)) Reminders.clear(app);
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

    @Test public void textSharesWaitForThePairedPageAndArriveOnceInOrder() throws Exception {
        String text = "First line\nhttps://example.test/one?q=1&v=2\n‘quoted’ </script> \\\\ \"";
        try (var server = new TestServer(request -> switch (request.path()) {
            case "/api/session" -> new TestServer.Reply(200,
                    "Set-Cookie: planner_session=linked; Path=/; HttpOnly; SameSite=Strict", "{}");
            case "/api/alarms" -> TestServer.Reply.json(schedule(true, System.currentTimeMillis() + 3_600_000));
            case "/" -> new TestServer.Reply(200, "Content-Type: text/html; charset=utf-8",
                    "<title>Waiting</title><script>window.shares=[];"
                    + "addEventListener('message',e=>{if(e.source!==null)return;"
                    + "shares.push(JSON.parse(e.data));document.title='Share '+shares.length})</script>");
            default -> new TestServer.Reply(404, "Content-Type: text/plain", "");
        })) {
            Device.save(app, server.origin(), new PlannerApi.Identity(registration, "synthetic"));
            activity = (MainActivity) runner.startActivitySync(share(text)
                    .putExtra(Intent.EXTRA_SUBJECT, "First").addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK));
            awaitUi("cold start", () -> web() != null && web().isShown() && "Waiting".equals(web().getTitle()));
            assertEquals("[]", evaluate("shares"));
            evaluate("PlannerAndroid.requestShare()");
            awaitUi("first share", () -> "Share 1".equals(web().getTitle()));
            var received = new JSONArray(evaluate("shares")).getJSONObject(0);
            assertEquals("planner.share", received.getString("type"));
            assertEquals("First", received.getString("subject"));
            assertEquals(text, received.getString("text"));
            assertEquals("\"/\"", evaluate("location.pathname+location.search+location.hash"));
            app.startActivity(share("Second"));
            evaluate("PlannerAndroid.requestShare()");
            awaitUi("second share", () -> "Share 2".equals(web().getTitle()));
            evaluate("PlannerAndroid.requestShare()");
            app.startActivity(share("Third"));
            awaitUi("third share", () -> "Share 3".equals(web().getTitle()));
            var all = new JSONArray(evaluate("shares"));
            assertEquals("Second", all.getJSONObject(1).getString("text"));
            assertEquals("Third", all.getJSONObject(2).getString("text"));
        }
    }

    private String schedule(boolean enabled, long at) {
        return schedule(enabled, at, at);
    }

    private String schedule(boolean enabled, long work, long deadline) {
        return "{\"enabled\":" + enabled + ",\"through\":" + (Math.max(work, deadline) + 60_000) + ",\"alarms\":["
                + alert("work", work) + "," + alert("due", deadline) + "]}";
    }

    private String alert(String id, long at) {
        return "{\"id\":\"" + id + "\",\"revision\":1,\"at\":" + at + ",\"item_id\":\"" + item
                + "\",\"title\":\"Atlas\",\"body\":\"Draft FAQ\"}";
    }

    @Test public void keystoreSessionBackAndRevocation() throws Exception {
        String token = "device_" + UUID.randomUUID();
        var cookie = new AtomicReference<String>();
        var sessionAuth = new AtomicReference<String>();
        var granted = new AtomicBoolean(true);
        var count = new AtomicInteger();
        var form = new AtomicReference<String>();
        try (var server = new TestServer(request -> {
            switch (request.path()) {
                case "/api/pair":
                    form.set(request.body());
                    return TestServer.Reply.json("{\"id\":\"" + registration + "\",\"token\":\"" + token + "\"}");
                case "/api/session":
                    sessionAuth.set(request.headers().get("Authorization"));
                    return new TestServer.Reply(200, "Set-Cookie: planner_session=linked; Path=/; HttpOnly; SameSite=Strict", "{}");
                case "/api/alarms":
                    count.incrementAndGet();
                    if (!granted.get()) return new TestServer.Reply(401, "Content-Type: application/json", "{}");
                    return TestServer.Reply.json(schedule(true, System.currentTimeMillis() + 3_600_000));
                case "/":
                    cookie.set(request.headers().get("Cookie"));
                    return new TestServer.Reply(200, "Content-Type: text/html",
                            "<title>Calendar</title><a href='/android/settings'>Settings</a>"
                            + "<script>window.plannerBack=()=>{document.title='Atlas';return true}</script>");
                default:
                    return new TestServer.Reply(404, "Content-Type: text/plain", "");
            }
        })) {
            launch();
            runner.runOnMainSync(() -> {
                ((EditText) activity.findViewById(R.id.server)).setText(server.origin().toString());
                ((EditText) activity.findViewById(R.id.code)).setText("031415");
                activity.findViewById(R.id.pair).performClick();
            });
            awaitUi("calendar", () -> web() != null && "Calendar".equals(web().getTitle())
                    && activity.findViewById(R.id.panel).getVisibility() == View.GONE);
            assertTrue(form.get().contains("031415"));
            assertEquals("Bearer " + token, sessionAuth.get());
            assertEquals("planner_session=linked", cookie.get());
            assertFalse(Device.storage(app).getAll().toString().contains(token));
            assertEquals(token, Device.current(app).credential(app).token());
            await("local schedule", () -> Device.storage(app).contains("snapshot"));
            back();
            awaitUi("Back restores Atlas", () -> "Atlas".equals(web().getTitle()));
            runner.runOnMainSync(() -> web().evaluateJavascript("document.querySelector('a').click()", null));
            awaitUi("native phone settings", () -> activity.findViewById(R.id.device).isShown());
            runner.runOnMainSync(() -> activity.findViewById(R.id.background).performClick());
            awaitUi("background disabled on this phone", () ->
                    !((CompoundButton) activity.findViewById(R.id.background)).isChecked()
                            && !activity.findViewById(R.id.refresh).isEnabled());
            assertFalse(Reminders.background(app));
            assertFalse(Device.storage(app).contains("snapshot"));
            back();
            awaitUi("Back from phone settings preserves Atlas", () -> web().isShown() && "Atlas".equals(web().getTitle()));
            changeBackCallback("undefined");
            back();
            awaitUi("missing browser callback opens recovery", () -> activity.findViewById(R.id.device).isShown());
            back();
            changeBackCallback("() => false");
            back();
            awaitUi("root hands Back to Android", () -> activity.isFinishing()
                    || !activity.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED));
            assertEquals(registration, Device.current(app).id());
            launch();
            awaitUi("reopen without pairing again", () -> web() != null && web().isShown()
                    && "Calendar".equals(web().getTitle()));
            assertFalse(Reminders.background(app));
            assertFalse(Device.storage(app).contains("snapshot"));
            int previous = count.get();
            granted.set(false);
            runner.runOnMainSync(() -> web().evaluateJavascript("window.PlannerAndroid.refresh()", null));
            awaitUi("unpair after revocation", () -> activity.findViewById(R.id.setup).isShown());
            assertTrue(count.get() > previous);
            assertNull(Device.current(app));
            assertFalse(Device.storage(app).contains("snapshot"));
            awaitUi("linked cookie removal", () -> CookieManager.getInstance()
                    .getCookie(server.origin().toString() + "/") == null);
        }
    }

    @Test public void backgroundSwitchStopsJobsAndIgnoresOldDownloads() throws Exception {
        var jobs = app.getSystemService(JobScheduler.class);
        var device = Device.save(app, PlannerApi.origin("http://127.0.0.1:1"),
                new PlannerApi.Identity(registration, "synthetic"));
        long start = System.currentTimeMillis();
        long generation = Reminders.generation();
        var snapshot = AlarmQueue.read(schedule(true, start + 3_600_000), start);
        assertTrue(Reminders.background(app));
        RefreshJob.schedule(app);
        assertNotNull(jobs.getPendingJob(RefreshJob.PERIODIC));
        Reminders.replace(app, device, generation, snapshot);
        assertTrue(Device.storage(app).contains("snapshot"));
        Reminders.setBackground(app, false);
        assertEquals(device, Device.current(app));
        // Neither an update broadcast nor an outstanding download may restart delivery.
        new AlarmReceiver().onReceive(app, new Intent(Intent.ACTION_MY_PACKAGE_REPLACED));
        RefreshJob.schedule(app);
        RefreshJob.soon(app);
        Reminders.replace(app, device, generation, snapshot);
        assertNull(jobs.getPendingJob(RefreshJob.PERIODIC));
        assertNull(jobs.getPendingJob(RefreshJob.SOON));
        assertFalse(Device.storage(app).contains("snapshot"));
        Reminders.setBackground(app, true);
        assertTrue(Reminders.background(app));
        assertNotNull(jobs.getPendingJob(RefreshJob.PERIODIC));
        Reminders.replace(app, device, generation, snapshot);
        assertFalse(Device.storage(app).contains("snapshot"));
        Reminders.replace(app, device, Reminders.generation(), snapshot);
        assertTrue(Device.storage(app).contains("snapshot"));
    }

    @Test public void localDeliveryWithoutNetworkAndSuppression() throws Exception {
        var device = Device.save(app, PlannerApi.origin("http://127.0.0.1:1"),
                new PlannerApi.Identity(registration, "synthetic"));
        var manager = app.getSystemService(NotificationManager.class);
        assertTrue(Reminders.allowed(app));
        long start = System.currentTimeMillis();
        long fireAt = start + 12_000;
        // Move the work occurrence forward. The deadline keeps its original time.
        var previous = AlarmQueue.read(schedule(true, fireAt - 2_000, fireAt), start);
        Reminders.replace(app, device, Reminders.generation(), previous);
        var enabled = AlarmQueue.read(schedule(true, fireAt), start);
        Reminders.replace(app, device, Reminders.generation(), enabled);
        Reminders.replace(app, device, Reminders.generation(), enabled);
        var revised = AlarmQueue.read(Device.storage(app).getString("snapshot", ""), start);
        assertEquals(2, revised.pending().size());
        assertEquals(fireAt, revised.nextTime());
        // Simulate an early wake/reboot and a late or repeated alarm broadcast without a server.
        Reminders.recheck(app, () -> {});
        SystemClock.sleep(Math.max(0, fireAt + 100 - System.currentTimeMillis()));
        app.sendBroadcast(new Intent(app, AlarmReceiver.class));
        app.sendBroadcast(new Intent(app, AlarmReceiver.class));
        await("session and due notifications", () -> manager.getActiveNotifications().length == 2);
        var tags = new HashSet<String>();
        for (var notification : manager.getActiveNotifications()) tags.add(notification.getTag());
        assertTrue(tags.contains("work"));
        assertTrue(tags.contains("due"));
        assertTrue(AlarmQueue.read(Device.storage(app).getString("snapshot", ""), start).pending().isEmpty());
        Reminders.replace(app, device, Reminders.generation(), AlarmQueue.read(schedule(false, System.currentTimeMillis() + 60_000), start));
        await("pause removes notifications", () -> manager.getActiveNotifications().length == 0);
        assertFalse(Device.storage(app).getBoolean("enabled", true));
        assertEquals(R.string.sync_failed, RefreshJob.refresh(app));
        assertFalse(Device.storage(app).getBoolean("enabled", true));
        Reminders.clear(app);
        Reminders.replace(app, device, Reminders.generation(), enabled);
        assertFalse(Device.storage(app).contains("snapshot"));
    }
}
