package dev.planner.app;

import android.content.Context;
import android.database.sqlite.SQLiteException;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.security.GeneralSecurityException;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/** Single process owner shared by the activity, WebView, jobs and alarm receivers. */
final class Phone {
    interface Done { void complete(JSONObject result, String error); }

    static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Set<Runnable> listeners = new CopyOnWriteArraySet<>();
    private static final Set<Consumer<JSONObject>> alarms = new CopyOnWriteArraySet<>();
    private static Phone instance;
    final Context app;
    final PlanStore db;
    final PhoneSync sync;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private JSONObject preview;
    private volatile String storageProblem = "";

    private Phone(Context context) {
        app = context.getApplicationContext();
        db = new PlanStore(app);
        // If the process died between committing a private copy and forgetting
        // the registration, finish that detach before interpreting local as join.
        var binding = db.binding();
        if (binding != null && binding.mode().equals("local")
                && binding.key().equals(Device.storage(app).getString("detaching", null))) Device.forget(app);
        sync = new PhoneSync(this);
    }

    private static synchronized Phone get(Context context) {
        if (instance == null) instance = new Phone(context);
        return instance;
    }

    static void addListener(Runnable listener) { listeners.add(listener); }
    static void removeListener(Runnable listener) { listeners.remove(listener); }
    static void addAlarmListener(Consumer<JSONObject> listener) { alarms.add(listener); }
    static void removeAlarmListener(Consumer<JSONObject> listener) { alarms.remove(listener); }
    static void fireAlarm(JSONObject alert) { alarms.forEach(listener -> listener.accept(alert)); }
    static void changed() { MAIN.post(() -> listeners.forEach(Runnable::run)); }

    static String mode(Context context) {
        try {
            var b = get(context).db.binding();
            Device device = Device.current(context);
            if (b == null) return device == null ? "empty" : "setup";
            if (b.mode().equals("local")) return device == null ? "local" : "join";
            return b.matches(device) ? b.mode() : "locked";
        } catch (SQLiteException inaccessible) {
            return "locked";
        }
    }

    static boolean readable(String mode) {
        return mode.equals("paired") || mode.equals("local") || mode.equals("join");
    }

    static JSONObject status(Context context) {
        var result = new JSONObject();
        try {
            var p = get(context);
            String mode = mode(context);
            var b = p.db.binding();
            Device device = Device.current(context);
            var cached = p.db.status();
            if (cached != null && readable(mode)) {
                var fields = cached.keys();
                while (fields.hasNext()) {
                    String key = fields.next();
                    result.put(key, cached.get(key));
                }
            } else {
                result.put("pending", cached == null ? 0 : cached.optInt("pending")).put("blocked", 0)
                        .put("conflicts", new JSONArray());
            }
            String problem = p.storageProblem;
            String origin = "";
            if (device != null) try {
                var addresses = ServerAddresses.load(context, device);
                origin = addresses.active().toString();
                if (problem.isEmpty()) problem = p.sync.problem(addresses.selected());
                result.put("connection", addresses.selected()).put("twoAddresses", addresses.both());
            } catch (IllegalStateException invalid) {
                problem = "Couldn’t read server addresses. Your copy is still on this phone.";
                result.put("connection", "local").put("twoAddresses", false);
            }
            return result.put("original", p.db.hasOriginal()).put("mode", mode).put("origin", origin)
                    .put("switching", p.sync.switching)
                    .put("planKey", b == null ? "" : b.key())
                    .put("lastSync", b == null ? 0 : b.synced()).put("lastBackup", b == null ? 0 : b.backup())
                    .put("through", Reminders.through(context)).put("enabled", Reminders.enabled(context))
                    .put("syncing", p.sync.running()).put("problem", problem);
        } catch (JSONException | SQLiteException unavailable) {
            return new JSONObject();
        }
    }

    static boolean background(Context context) {
        var prefs = context.getSharedPreferences("sync", Context.MODE_PRIVATE);
        if (!prefs.contains("background")) {
            boolean previous = Device.storage(context).getBoolean("background", true);
            prefs.edit().putBoolean("background", previous).apply();
        }
        return prefs.getBoolean("background", true);
    }

    static void setBackground(Context context, boolean enabled) {
        context.getSharedPreferences("sync", Context.MODE_PRIVATE).edit().putBoolean("background", enabled).apply();
        RefreshJob.schedule(context);
        if (enabled) RefreshJob.soon(context);
        changed();
    }

    static void resume(Context context) {
        if (!open(context)) return;
        Phone p = get(context);
        background(context);
        p.sync.resume();
        p.writer.execute(() -> {
            try {
                p.db.read();
                p.rearm();
                p.storageProblem = "";
            } catch (Exception e) {
                p.storageProblem = message(e);
            }
            changed();
        });
    }

    static void pause(Context context) {
        if (open(context)) get(context).sync.pause();
    }

    static void watchDisplay(Context context, Consumer<String> listener) {
        if (open(context)) get(context).sync.watchDisplay(listener);
    }

    private static boolean open(Context context) {
        try { get(context); return true; }
        catch (SQLiteException unreadable) { return false; }
    }

    static void networkChanged(Context context) {
        if (!open(context)) return;
        var phone = get(context);
        phone.writer.execute(phone.sync::networkChanged);
    }

    static void sync(Context context) { get(context).sync.start(null); }

    static void syncBackground(Context context, Consumer<Boolean> done) {
        if (!open(context) || !background(context)) done.accept(false);
        else get(context).sync.start(done);
    }

    // Never wait this way on the UI thread or from a writer callback.
    <T> T serial(Callable<T> task) throws Exception {
        try { return writer.submit(task).get(); }
        catch (ExecutionException wrapped) {
            if (wrapped.getCause() instanceof Exception cause) throw cause;
            throw wrapped;
        }
    }

    private static void work(ExecutorService executor, Done done, Callable<JSONObject> action) {
        executor.execute(() -> complete(done, action));
    }

    private static void complete(Done done, Callable<JSONObject> action) {
        try {
            JSONObject result = action.call();
            MAIN.post(() -> done.complete(result, null));
        } catch (Exception e) {
            String problem = message(e);
            MAIN.post(() -> done.complete(null, problem));
        }
    }

    static String message(Exception e) {
        if (e instanceof AddressProof.Failure || e instanceof ServerConnection.RecoveryRequired) return e.getMessage();
        if (e instanceof Engine.Failure problem) return problem.getMessage();
        if (e instanceof PlannerApi.Rejected rejected) {
            if (rejected.code().equals("operation_mismatch")) return "The server has a different save with this ID. Keep this copy for recovery.";
            if (rejected.code().equals("wrong_format") || rejected.status == 404) return "Update Planner on this phone and the server before syncing.";
            if (rejected.error != null) return rejected.error.optString("message", rejected.getMessage());
            return rejected.getMessage();
        }
        if (e instanceof SQLiteException) return "Could not read or save the planner. Check free space and keep this copy.";
        if (e instanceof GeneralSecurityException) return "Could not unlock this data. Check the passphrase or recover this phone.";
        if (e instanceof IllegalStateException) return "This plan has changed. Open it again and retry.";
        if (e instanceof JSONException) return "Could not read Planner data. Check the app and server versions.";
        return "Could not connect to Planner. Check your connection and try again.";
    }

    private String key() {
        var b = db.binding();
        return b == null ? "" : b.key();
    }

    private void require(String plan) {
        if (!plan.equals(key()) || !readable(mode(app))) throw new IllegalStateException();
    }

    private void requireMode(String expected) {
        if (!expected.equals(mode(app))) throw new IllegalStateException();
    }

    // A commit may have survived a process death before AlarmManager was
    // updated. Repair that handoff on the next launch or background sync.
    void rearm() {
        if (!db.needsAlarms() || db.status() == null || !readable(mode(app))) return;
        String plan = key();
        long generation = db.status().optLong("alarm_seq");
        Reminders.recheck(app, () -> writer.execute(() -> {
            try { db.armed(plan, generation); }
            catch (SQLiteException interrupted) { /* Recheck on the next wake. */ }
        }));
    }

    Object apply(String op, JSONObject arg) throws Exception {
        var result = Engine.apply(db.read(), op, arg);
        if (result.state() == null) return result.result();
        var before = db.status();
        var b = db.binding();
        if (b == null) {
            requireMode("setup");
            b = PlanStore.Binding.fresh("paired", Device.current(app));
        }
        db.save(b, result);
        storageProblem = "";
        var after = result.status();
        if (before == null || before.optLong("alarm_seq") != after.optLong("alarm_seq")) rearm();
        if (before != null && !sync.foreground && count(before) < count(after)) SyncNotice.show(app, false);
        if (count(after) == 0 && before != null && count(before) > 0) SyncNotice.clear(app);
        changed();
        return result.result();
    }

    private static int count(JSONObject status) {
        var differences = status.optJSONArray("conflicts");
        return differences == null ? 0 : differences.length();
    }

    /** The schedule, with any of the {@code open} notifications that still stand. */
    static void alarms(Context context, String plan, long from, JSONArray open, Done done) {
        try {
            alert(context, plan, "alarms", new JSONObject().put("from", from).put("active", open), done);
        } catch (JSONException impossible) { throw new AssertionError(impossible); }
    }

    /** Read the choices for one alert, or act on it exactly as it was shown. */
    static void alert(Context context, String plan, String method, JSONObject body, Done done) {
        if (!open(context)) {
            done.complete(null, message(new SQLiteException()));
            return;
        }
        var p = get(context);
        work(p.writer, done, () -> {
            // The notification may belong to a plan that was locked or replaced since.
            p.require(plan);
            var result = (JSONObject) p.apply(method, body);
            if (method.equals("alert_action")) p.upload();
            return result;
        });
    }

    private void upload() {
        if (!mode(app).equals("paired")) return;
        RefreshJob.soon(app);
        sync.start(null);
    }

    static void request(Context context, String method, JSONObject body, Consumer<JSONObject> callback) {
        request(context, get(context).key(), method, body, callback);
    }

    static void request(Context context, String plan, String method, JSONObject body, Consumer<JSONObject> callback) {
        var p = get(context);
        boolean remote = method.equals("admin") || method.equals("display");
        Consumer<HttpRoute> handle = selected -> {
            JSONObject response;
            try {
                p.require(plan);
                Object result = switch (method) {
                    case "selectAddress" -> p.selectAddress(body);
                    case "admin" -> p.sync.admin(selected, body);
                    case "display" -> p.sync.display(selected, body);
                    case "refresh" -> { p.sync.start(null); yield true; }
                    case "status" -> { p.db.read(); yield status(context); }
                    case "snapshot" -> p.snapshot(body);
                    case "alarms" -> p.apply(method, body);
                    case "edit", "resolve" -> {
                        Object value = p.apply(method, body);
                        p.upload();
                        yield value;
                    }
                    default -> throw new IllegalArgumentException();
                };
                p.require(plan);
                response = new JSONObject().put("result", result == null ? JSONObject.NULL : result);
            } catch (Exception e) {
                response = error(e);
            }
            JSONObject reply = response;
            MAIN.post(() -> callback.accept(selected != null && !selected.active()
                    ? error(new IllegalStateException()) : reply));
        };
        if (remote) p.sync.submit(handle);
        else p.writer.execute(() -> handle.accept(null));
    }

    // The bundled page can choose a saved slot. Only native settings can supply URLs.
    private boolean selectAddress(JSONObject body) throws Exception {
        requireMode("paired");
        if (body.length() != 1 || !(body.opt("connection") instanceof String name)) {
            throw new IllegalArgumentException();
        }
        Device device = Objects.requireNonNull(Device.current(app));
        var saved = ServerAddresses.load(app, device);
        var selected = saved.select(name);
        if (!saved.equals(selected)) {
            selected.save(app, device);
            sync.switched();
            changed();
        }
        return true;
    }

    static void addresses(Context context, String plan, ServerAddresses expected, ServerAddresses updated, Done done) {
        Phone p = get(context);
        var route = p.sync.selection();
        var device = Device.current(context);
        work(p.sync.checks, done, () -> {
            p.require(plan);
            p.requireMode("paired");
            if (device == null || !device.equals(Device.current(context))) throw new IllegalStateException();
            // Both fields can change together. Moving a saved URL to the other
            // field needs no network access. Check all new URLs before saving.
            record Checked(String field, AddressProof.Result proof) {}
            var proofs = new java.util.ArrayList<Checked>();
            for (URI candidate : new URI[]{updated.local(), updated.tailscale()}) {
                if (candidate == null || candidate.equals(expected.local()) || candidate.equals(expected.tailscale())) continue;
                String field = context.getString(candidate.equals(updated.local())
                        ? R.string.address_home : R.string.address_tailscale);
                var identity = device.credential(context);
                try {
                    var proof = route.run(candidate, p.sync.network(), () -> AddressProof.check(candidate, identity));
                    proofs.add(new Checked(field, proof));
                } catch (AddressProof.Failure failure) {
                    throw new AddressProof.Failure(field + " · " + failure.getMessage());
                } catch (IOException unavailable) {
                    throw new AddressProof.Failure(field + " unavailable. Check the connection and try again.");
                }
            }
            return p.serial(() -> {
                p.require(plan);
                p.requireMode("paired");
                if (!route.active() || !device.equals(Device.current(context))
                        || !expected.equals(ServerAddresses.load(context, device))) throw new IllegalStateException();
                p.db.read();
                for (var check : proofs) {
                    try {
                        ServerConnection.compare(check.proof(), p.db.status());
                    } catch (ServerConnection.RecoveryRequired failure) {
                        throw new AddressProof.Failure(check.field() + " · " + failure.getMessage());
                    }
                }
                updated.save(context, device);
                if (!updated.active().equals(expected.active())) p.sync.switched();
                changed();
                return null;
            });
        });
    }

    private static JSONObject error(Exception e) {
        try {
            JSONObject reason;
            int status;
            if (e instanceof Engine.Failure fail) {
                reason = fail.error;
                status = switch (reason.optString("code")) {
                    case "conflict", "stale_cursor", "operation_mismatch", "deadline_warning" -> 409;
                    case "not_found" -> 404;
                    default -> 400;
                };
            } else if (e instanceof PlannerApi.Rejected reject && reject.error != null) {
                reason = reject.error;
                status = reject.status;
            } else {
                status = 503;
                reason = new JSONObject().put("code", "unavailable").put("message", message(e)).put("retryable", true);
            }
            return new JSONObject().put("error", reason).put("status", status);
        } catch (JSONException impossible) { throw new AssertionError(impossible); }
    }

    private JSONObject snapshot(JSONObject arg) throws Exception {
        db.read();
        JSONObject current = db.status();
        if (current.getLong("seq") == arg.optLong("after", -1)
                && current.getString("device_id").equals(arg.optString("device_id"))
                && current.getString("epoch").equals(arg.optString("epoch"))) {
            return new JSONObject().put("seq", current.getLong("seq")).put("unchanged", true);
        }
        return (JSONObject) apply("snapshot", arg);
    }

    // All plan replacements use a fresh key. Posted callbacks from a prior
    // browser, alarm generation or network request cannot address the new one.
    private void activate(PlanStore.Binding binding, Engine.Transition update) throws Exception {
        boolean detaching = binding.mode().equals("local") && Device.current(app) != null;
        if (detaching && !Device.storage(app).edit().putString("detaching", binding.key()).commit()) {
            throw new SQLiteException("Could not save recovery information");
        }
        db.save(binding, update);
        if (detaching) Device.forget(app);
        preview = null;
        storageProblem = "";
        sync.reset();
        SyncNotice.clear(app);
        Reminders.reset(app);
        rearm();
        changed();
        if (binding.mode().equals("paired")) {
            RefreshJob.soon(app);
            sync.start(null);
        }
    }

    static void create(Context context, String zone, Done done) {
        Phone p = get(context);
        work(p.writer, done, () -> {
            p.requireMode("empty");
            var result = Engine.apply(null, "init", new JSONObject().put("zone", zone));
            p.activate(PlanStore.Binding.fresh("local", null), result);
            return null;
        });
    }

    static void pair(Context context, URI origin, String label, String code, Done done) {
        Phone p = get(context);
        String plan = p.key();
        work(p.sync.enrollment, done, () -> {
            boolean join = mode(context).equals("local");
            p.requireMode(join ? "local" : "empty");
            var identity = PlannerApi.pair(origin, label, code);
            try {
                p.serial(() -> {
                    p.requireMode(join ? "local" : "empty");
                    if (!plan.equals(p.key())) throw new IllegalStateException();
                    Device.save(p.app, origin, identity);
                    p.sync.reset();
                    changed();
                    return null;
                });
            } catch (Exception failed) {
                try { p.revoke(p.sync.selection(), new ServerConnection(origin, identity), null); }
                catch (Exception ignored) { }
                throw failed;
            }
            if (join) return p.review();
            p.sync.start(null);
            return null;
        });
    }

    private JSONObject review() throws Exception {
        requireMode("join");
        Device paired = Objects.requireNonNull(Device.current(app));
        var route = sync.selection();
        var server = new ServerConnection(ServerAddresses.load(app, paired).active(), paired.credential(app));
        var copy = route.run(server.origin(), sync.network(), () -> server.verified(() -> null,
                () -> PlannerApi.pull(server.origin(), server.identity(), null)));
        return serial(() -> {
            requireMode("join");
            if (!route.active() || !paired.equals(Device.current(app))) throw new IllegalStateException();
            JSONObject result = Engine.apply(db.read(), "preview", new JSONObject().put("remote", copy)).object();
            preview = copy;
            return result;
        });
    }

    static void preview(Context context, Done done) {
        Phone p = get(context);
        work(p.sync.enrollment, done, p::review);
    }

    static void join(Context context, JSONObject choices, Done done) {
        Phone p = get(context);
        work(p.writer, done, () -> {
            p.requireMode("join");
            if (p.db.hasOriginal()) throw new Engine.Failure(new JSONObject().put("message",
                    "Before importing again, export and remove the original phone copy in Settings."));
            Device device = Device.current(context);
            if (p.preview == null || device == null || !device.id().equals(p.preview.getString("device_id"))) {
                throw new IllegalStateException();
            }
            var staged = Engine.apply(p.db.read(), "import", choices.put("remote", p.preview));
            p.activate(PlanStore.Binding.fresh("paired", device), staged);
            return null;
        });
    }

    private void revoke(HttpRoute route, ServerConnection server, JSONObject cursor) throws Exception {
        route.run(server.origin(), sync.network(), () -> {
            server.revoke(cursor);
            return null;
        });
    }

    static void cancelJoin(Context context, Done done) {
        Phone p = get(context);
        work(p.sync.enrollment, done, () -> {
            p.requireMode("join");
            Device paired = Device.current(context);
            try {
                var origin = ServerAddresses.load(context, paired).active();
                p.revoke(p.sync.selection(), new ServerConnection(origin, paired.credential(context)), null);
            } catch (IOException | GeneralSecurityException ignored) {
                // Explicit local cancellation never discards the phone-only copy.
            }
            return p.serial(() -> {
                p.requireMode("join");
                if (!paired.equals(Device.current(context))) throw new IllegalStateException();
                p.preview = null;
                Device.forget(context);
                p.sync.reset();
                changed();
                return null;
            });
        });
    }

    void lock(Device rejected) {
        if (!rejected.equals(Device.current(app))) return;
        if (mode(app).equals("paired")) db.lock();
        Device.forget(app);
        sync.reset();
        SyncNotice.clear(app);
        Reminders.reset(app);
        if (!sync.foreground) MAIN.post(() -> SyncNotice.show(app, true));
        changed();
    }

    static void recover(Context context, String plan, Done done) {
        detach(context, plan, "locked", done);
    }

    static void disconnect(Context context, String plan, Done done) {
        detach(context, plan, "paired", done);
    }

    private static void detach(Context context, String plan, String expectedMode, Done done) {
        Phone p = get(context);
        work(p.writer, done, () -> {
            p.requireMode(expectedMode);
            if (!plan.equals(p.key())) throw new IllegalStateException();
            var detached = Engine.apply(p.db.read(), "detach", new JSONObject());
            p.activate(PlanStore.Binding.fresh("local", null), detached);
            return null;
        });
    }

    static void unpair(Context context, boolean locally, Done done) {
        Phone p = get(context);
        String plan = p.key();
        Device paired = Device.current(context);
        Consumer<HttpRoute> remove = route -> complete(done, () -> {
            if (!locally && paired != null) {
                var cursor = p.serial(() -> {
                    if (!route.active() || !paired.equals(Device.current(context)) || !plan.equals(p.key())) {
                        throw new IllegalStateException();
                    }
                    p.db.read();
                    return p.db.status();
                });
                var origin = ServerAddresses.load(context, paired).active();
                p.revoke(route, new ServerConnection(origin, paired.credential(context)), cursor);
            }
            return p.serial(() -> {
                if (!route.active() || !Objects.equals(paired, Device.current(context)) || !plan.equals(p.key())) {
                    throw new IllegalStateException();
                }
                if (paired != null && mode(context).equals("paired")) p.db.lock();
                Device.forget(context);
                p.db.discard();
                p.preview = null;
                p.sync.reset();
                SyncNotice.clear(context);
                Reminders.reset(context);
                changed();
                return null;
            });
        });
        // Capture the generation with its worker. A sync that sees the revocation
        // queues behind Unpair. Local removal never waits for a server response.
        if (locally) p.sync.enrollment.execute(() -> remove.accept(p.sync.selection()));
        else p.sync.submit(remove);
    }

    static void discardOriginal(Context context, Done done) {
        Phone p = get(context);
        String plan = p.key();
        work(p.writer, done, () -> {
            p.require(plan);
            p.db.removeOriginal();
            changed();
            return null;
        });
    }

    static void exportBackup(Context context, Uri uri, String phrase, Done done) {
        export(context, uri, phrase, false, done);
    }

    static void exportOriginal(Context context, Uri uri, String phrase, Done done) {
        export(context, uri, phrase, true, done);
    }

    private static void export(Context context, Uri uri, String phrase, boolean original, Done done) {
        Phone p = get(context);
        String plan = p.key();
        work(p.files, done, () -> {
            byte[] copy = p.serial(() -> {
                p.require(plan);
                return Engine.apply(original ? p.db.original() : p.db.read(), "detach", new JSONObject()).state();
            });
            if (copy.length + PhoneBackup.OVERHEAD > Runtime.getRuntime().maxMemory() / 5) {
                throw new Engine.Failure(new JSONObject().put("message",
                        "This copy is too large for a phone backup. Keep this plan and export from the server after syncing."));
            }
            byte[] archive = PhoneBackup.seal(copy, phrase);
            p.require(plan);
            try (var out = p.app.getContentResolver().openOutputStream(uri, "wt")) {
                if (out == null) throw new IOException();
                out.write(archive);
            } catch (IOException | SecurityException error) {
                throw new Engine.Failure(new JSONObject().put("message", "Could not write the backup. Check free space and try another file."));
            }
            return p.serial(() -> {
                p.require(plan);
                if (!original) p.db.contact(true);
                changed();
                return null;
            });
        });
    }

    static void restoreBackup(Context context, Uri uri, String phrase, Done done) {
        Phone p = get(context);
        work(p.files, done, () -> {
            p.requireMode("empty");
            byte[] copy;
            try (var input = p.app.getContentResolver().openInputStream(uri);
                    var archive = new ByteArrayOutputStream()) {
                if (input == null) throw new IOException();
                byte[] chunk = new byte[64 * 1024];
                int length;
                while ((length = input.read(chunk)) >= 0) {
                    if ((long) archive.size() + length > Runtime.getRuntime().maxMemory() / 5) throw new IOException();
                    archive.write(chunk, 0, length);
                }
                copy = PhoneBackup.open(archive.toByteArray(), phrase);
            } catch (IOException | GeneralSecurityException | SecurityException invalid) {
                throw new Engine.Failure(new JSONObject().put("message",
                        "Could not open this phone backup. Check the file, size and passphrase."));
            }
            var checked = Engine.apply(copy, "detach", new JSONObject());
            Engine.apply(checked.state(), "alarms", new JSONObject());
            return p.serial(() -> {
                p.requireMode("empty");
                p.activate(PlanStore.Binding.fresh("local", null), checked);
                return null;
            });
        });
    }
}
