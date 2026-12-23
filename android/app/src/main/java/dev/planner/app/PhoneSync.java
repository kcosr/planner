package dev.planner.app;

import org.json.JSONObject;

import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadLocalRandom;
import java.util.function.Consumer;

/** Coalesces foreground signals, manual sync and scheduled work. The stream only carries hints. */
final class PhoneSync {
    final ExecutorService network = Executors.newSingleThreadExecutor();
    private final ExecutorService events = Executors.newCachedThreadPool();
    private final ArrayList<Consumer<Boolean>> callbacks = new ArrayList<>();
    private final Phone phone;
    private volatile PlannerApi.Events stream;
    private Consumer<String> display;
    volatile boolean foreground, running;
    volatile String problem = "";
    private boolean again;
    private int delay = 1000;
    private int streamDelay = 1000;
    private final Runnable retry = () -> start(null);
    private final Runnable reconnect = this::connect;

    PhoneSync(Phone phone) { this.phone = phone; }

    private boolean registered() {
        return switch (Phone.mode(phone.app)) {
            case "paired", "setup" -> !Recovery.method(phone.app).isEmpty();
            default -> false;
        };
    }

    void resume() {
        foreground = true;
        streamDelay = 1000;
        RefreshJob.schedule(phone.app);
        start(null);
        // Let the activity report whether the bundled page is ready in this same turn.
        Phone.MAIN.post(reconnect);
    }

    void pause() {
        foreground = false;
        display = null;
        Phone.MAIN.removeCallbacks(retry);
        closeStream();
    }

    // Change the stream subscription when the foreground document appears or goes away.
    void watchDisplay(Consumer<String> next) {
        if (display == next) return;
        display = next;
        closeStream();
        connect();
    }

    private void closeStream() {
        Phone.MAIN.removeCallbacks(reconnect);
        var previous = stream;
        stream = null;
        if (previous != null) events.execute(previous::close);
    }

    void reset() {
        problem = "";
        Phone.MAIN.post(() -> {
            delay = streamDelay = 1000;
            display = null;
            releaseJobs(true);
            Phone.MAIN.removeCallbacks(retry);
            closeStream();
            RefreshJob.schedule(phone.app);
            connect();
        });
    }

    private void connect() {
        if (!foreground || stream != null || !registered()) return;
        var device = Device.current(phone.app);
        if (device == null) return;
        var listening = new PlannerApi.Events();
        stream = listening;
        Consumer<String> hints = display == null ? null : id -> Phone.MAIN.post(() -> {
            if (stream == listening && listening.currentDisplay(id) && display != null
                    && device.equals(Device.current(phone.app)) && Phone.mode(phone.app).equals("paired")) {
                display.accept(id);
            }
        });
        events.execute(() -> {
            try {
                listening.listen(device.origin(), device.credential(phone.app), seq -> {
                    if (stream != listening) return;
                    Phone.MAIN.post(() -> { if (stream == listening) streamDelay = 1000; });
                    var status = phone.db.status();
                    if (seq < 0 || status == null || status.optLong("after") != seq) start(null);
                }, hints);
            } catch (IOException | GeneralSecurityException failure) {
                if (listening == stream && SyncSession.locked(failure)) start(null);
            } finally {
                Phone.MAIN.post(() -> {
                    if (listening != stream) return;
                    stream = null;
                    if (foreground && registered()) {
                        Phone.MAIN.postDelayed(reconnect, jitter(streamDelay));
                        streamDelay = Math.min(60_000, streamDelay * 2);
                    }
                });
            }
        });
    }

    private static long jitter(int base) {
        return ThreadLocalRandom.current().nextLong(base, base + base / 2);
    }

    private void releaseJobs(boolean success) {
        var waiting = new ArrayList<>(callbacks);
        callbacks.clear();
        waiting.forEach(callback -> callback.accept(success));
    }

    void start(Consumer<Boolean> done) {
        Phone.MAIN.post(() -> {
            if (!registered() || (!foreground && !Phone.background(phone.app))) {
                releaseJobs(true);
                if (done != null) done.accept(true);
                return;
            }
            if (done != null) callbacks.add(done);
            if (running) {
                again = true;
                return;
            }
            Phone.MAIN.removeCallbacks(retry);
            running = true;
            Phone.changed();
            network.execute(this::run);
        });
    }

    private void finish(boolean success, boolean more, boolean upgrade) {
        running = false;
        if (success) {
            delay = 1000;
            connect();
        }
        boolean repeat = again || more;
        again = false;
        if (repeat && success && registered()) {
            start(null);
        } else {
            releaseJobs(success);
            if (!success && !upgrade && foreground && registered()) {
                Phone.MAIN.postDelayed(retry, jitter(delay));
                delay = Math.min(60_000, delay * 2);
            }
        }
        Phone.changed();
    }

    private void require(Device device) {
        if (device == null || !device.equals(Device.current(phone.app)) || !registered()) {
            throw new IllegalStateException();
        }
    }

    // Only the writer can change the registration. Even a delayed 401 from
    // another pairing cannot lock a newer copy.
    private void rejected(Device device, Exception cause) {
        if (device == null || !(cause instanceof GeneralSecurityException || SyncSession.locked(cause))) return;
        try {
            phone.serial(() -> {
                if (registered() && device.equals(Device.current(phone.app))) phone.lock(device);
                return null;
            });
        } catch (Exception failure) {
            problem = Phone.message(failure);
        }
    }

    JSONObject admin(JSONObject body) throws Exception {
        Device device = Device.current(phone.app);
        require(device);
        if (!Phone.mode(phone.app).equals("paired")) throw new IllegalStateException();
        try {
            return PlannerApi.admin(device.origin(), device.credential(phone.app), body.getString("path"),
                    body.optJSONObject("body"));
        } catch (Exception e) {
            rejected(device, e);
            throw e;
        }
    }

    JSONObject display(JSONObject body) throws Exception {
        var source = stream;
        var device = Device.current(phone.app);
        require(device);
        if (!foreground || source == null || source != stream || !(body.opt("request_id") instanceof String id)
                || !source.currentDisplay(id) || !Phone.mode(phone.app).equals("paired")) throw new IllegalStateException();
        var result = PlannerApi.display(device.origin(), device.credential(phone.app), body);
        if (source != stream || !source.currentDisplay(id)) throw new IllegalStateException();
        return result;
    }

    private void run() {
        Device paired = Device.current(phone.app);
        try {
            require(paired);
            phone.serial(() -> {
                require(paired);
                phone.db.read();
                phone.rearm();
                return null;
            });
            var session = new SyncSession(paired.origin(), paired.credential(phone.app), new SyncSession.Writer() {
                @Override public boolean online() {
                    return foreground || Phone.background(phone.app);
                }

                @Override public JSONObject status() throws Exception {
                    return phone.serial(() -> {
                        require(paired);
                        phone.db.read();
                        return phone.db.status();
                    });
                }

                @Override public Object apply(String op, JSONObject body) throws Exception {
                    return phone.serial(() -> {
                        require(paired);
                        return phone.apply(op, body);
                    });
                }
            });
            boolean drained = session.drain();
            if (drained) phone.serial(() -> {
                require(paired);
                phone.db.contact(false);
                return null;
            });
            problem = "";
            Phone.MAIN.post(() -> finish(true, !drained, false));
        } catch (Exception failure) {
            if (paired != null && paired.equals(Device.current(phone.app))) {
                problem = Phone.message(failure);
                rejected(paired, failure);
            }
            String code = failure instanceof PlannerApi.Rejected f ? f.code()
                    : failure instanceof Engine.Failure f ? f.error.optString("code") : "";
            boolean upgrade = code.equals("wrong_format")
                    || code.equals("operation_mismatch")
                    || failure instanceof PlannerApi.Rejected rejected && rejected.status == 404;
            Phone.MAIN.post(() -> finish(false, false, upgrade));
        }
    }
}
