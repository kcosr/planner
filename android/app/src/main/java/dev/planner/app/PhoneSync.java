package dev.planner.app;

import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.ProxyInfo;
import android.net.RouteInfo;

import org.json.JSONObject;

import java.io.IOException;
import java.net.InetAddress;
import java.security.GeneralSecurityException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadLocalRandom;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

/** Coalesces foreground signals, manual sync and scheduled work. The stream only carries hints. */
final class PhoneSync {
    final ExecutorService enrollment = Executors.newSingleThreadExecutor();
    final ExecutorService checks = Executors.newCachedThreadPool();
    private final ArrayList<Consumer<Boolean>> callbacks = new ArrayList<>();
    private final Phone phone;
    private final ConnectivityManager connectivity;
    private volatile Path foregroundPath;
    private volatile HttpRoute route = new HttpRoute();
    private static final class Watch {
        final HttpRoute route;
        final PlannerApi.Events events = new PlannerApi.Events();
        final HttpRoute.Network network;
        volatile java.net.URI origin;

        Watch(HttpRoute route, HttpRoute.Network network) {
            this.route = route;
            this.network = network;
        }
    }
    private volatile Watch stream;
    private Consumer<String> display;
    private TaskSelection tasks;
    volatile boolean foreground, switching;
    private volatile Problem problem = Problem.NONE;
    private volatile HttpRoute busy;
    private boolean again;
    private int delay = 1000;
    private int streamDelay = 1000;
    private final Runnable retry = () -> start(null);
    private final Runnable reconnect = this::connect;

    PhoneSync(Phone phone) {
        this.phone = phone;
        connectivity = phone.app.getSystemService(ConnectivityManager.class);
    }

    boolean running() { return busy == route; }

    private boolean registered() {
        return switch (Phone.mode(phone.app)) {
            case "paired", "setup" -> !Recovery.method(phone.app).isEmpty();
            default -> false;
        };
    }

    // Capture both the worker and its generation under the switch lock. Even a queued
    // management call must not silently travel to a different address.
    synchronized void submit(Consumer<HttpRoute> task) {
        var selected = route;
        selected.execute(() -> task.accept(selected));
    }

    HttpRoute selection() { return route; }

    // A VPN may keep its handle while the underlying Wi-Fi or mobile path changes.
    // Compare routing inputs only. Signal strength, bandwidth and IPv6 lifetime
    // renewals should never interrupt a request or dismiss a display offer.
    private record Address(InetAddress ip, int prefix) {}
    private record Path(Network network, String name, Set<Address> addresses, Set<RouteInfo> routes,
                        List<InetAddress> dns, ProxyInfo proxy, boolean vpn, boolean wifi,
                        boolean cellular, boolean ethernet) {}

    private Path path() {
        var active = connectivity.getActiveNetwork();
        if (active == null) return null;
        var caps = connectivity.getNetworkCapabilities(active);
        var link = connectivity.getLinkProperties(active);
        if (caps == null || link == null) return null;
        var addresses = new HashSet<Address>();
        for (var address : link.getLinkAddresses()) {
            addresses.add(new Address(address.getAddress(), address.getPrefixLength()));
        }
        return new Path(active, link.getInterfaceName(), addresses, Set.copyOf(link.getRoutes()),
                List.copyOf(link.getDnsServers()), link.getHttpProxy(),
                caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN),
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI),
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR),
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET));
    }

    // Independently sample the current path before each send, even in background jobs.
    HttpRoute.Network network() { return HttpRoute.Network.system(this::path); }

    void networkChanged() {
        if (!foreground) return;
        var current = path();
        if (java.util.Objects.equals(current, foregroundPath)) return;
        foregroundPath = current;
        if (registered()) replace(Change.NETWORK);
    }

    void resume() {
        foregroundPath = path();
        foreground = true;
        streamDelay = 1000;
        RefreshJob.schedule(phone.app);
        start(null);
        Phone.MAIN.post(reconnect);
    }

    void pause() {
        if (tasks != null) {
            var status = phone.db.status();
            tasks.leave(status == null ? -1 : status.optLong("generation", -1));
            tasks = null;
        }
        foreground = false;
        display = null;
        Phone.MAIN.removeCallbacks(retry);
        closeStream();
    }

    void watchScreen(Consumer<String> next, TaskSelection page) {
        if (display == next && tasks == page) return;
        if (tasks != null) tasks.disable();
        tasks = page;
        if (page != null) page.returning();
        display = next;
        closeStream();
        connect();
    }

    private void closeStream() {
        Phone.MAIN.removeCallbacks(reconnect);
        var previous = stream;
        stream = null;
        if (previous != null) checks.execute(previous.events::close);
    }

    private enum Change { PLAN, ADDRESS, NETWORK }
    void reset() { replace(Change.PLAN); }
    void switched() { replace(Change.ADDRESS); }

    // Called by the writer, immediately after persisting a selection or a plan change.
    // A switch preserves job callbacks, the foreground page and its display subscription.
    private synchronized void replace(Change change) {
        var old = route;
        old.retire(checks);
        var selected = new HttpRoute();
        route = selected;
        switching = change == Change.ADDRESS;
        problem = Problem.NONE;
        Phone.MAIN.post(() -> {
            if (selected != route) return;
            delay = streamDelay = 1000;
            again = false;
            Phone.MAIN.removeCallbacks(retry);
            closeStream();
            if (change != Change.PLAN) {
                if (display != null) display.accept(null);
                if (tasks != null) tasks.retire();
                start(null);
            } else {
                display = null;
                if (tasks != null) tasks.disable();
                tasks = null;
                releaseJobs(true);
            }
            RefreshJob.schedule(phone.app);
            connect();
            Phone.changed();
        });
    }

    private void connect() {
        if (!foreground || stream != null || !registered()) return;
        var device = Device.current(phone.app);
        if (device == null) return;
        var source = new Watch(route, network());
        stream = source;
        var page = tasks;
        BiConsumer<String, String> hints = display == null ? null : (event, id) -> Phone.MAIN.post(() -> {
            if (stream != source || source.route != route || display == null || !device.equals(Device.current(phone.app))
                    || !Phone.mode(phone.app).equals("paired")) return;
            switch (event) {
                case "display" -> { if (source.events.currentDisplay(id)) display.accept(id); }
                case "selection" -> {
                    if (id.equals("off")) page.disable();
                    else page.connect(id, report -> publish(source, device, page, report));
                }
                case "selection_read" -> page.read(id);
            }
        });
        checks.execute(() -> {
            try {
                verified(source.route, device, source.network, server -> {
                    if (stream != source) return null;
                    source.origin = server.origin();
                    source.events.listen(server.origin(), server.identity(), seq -> {
                        if (stream != source || source.route != route) return;
                        Phone.MAIN.post(() -> { if (stream == source) streamDelay = 1000; });
                        var status = phone.db.status();
                        if (seq < 0 || status == null || status.optLong("after") != seq) start(null);
                    }, hints);
                    return null;
                });
            } catch (Exception failure) {
                // Normal sync reports the error and owns recovery.
                if (stream == source && source.route == route && recovery(failure)) start(null);
            } finally {
                Phone.MAIN.post(() -> {
                    if (stream != source || source.route != route) return;
                    stream = null;
                    if (display != null) display.accept(null);
                    if (tasks != null) tasks.disconnect();
                    if (foreground && registered()) {
                        Phone.MAIN.postDelayed(reconnect, jitter(streamDelay));
                        streamDelay = Math.min(60_000, streamDelay * 2);
                    }
                });
            }
        });
    }

    // A departure uses the verified stream's route and network even as pause closes
    // the event socket. Never wait behind a pull, enqueue a sync edit or replay it.
    private void publish(Watch source, Device device, TaskSelection page, TaskSelection.Report report) {
        var status = phone.db.status();
        boolean live = stream == source;
        checks.execute(() -> {
            try {
                require(source.route, device);
                if (!Phone.mode(phone.app).equals("paired") || !page.current(report)) return;
                Operation<Void> send = server -> {
                    if (page.current(report)) PlannerApi.selection(server.origin(), server.identity(), report, status);
                    return null;
                };
                if (live) {
                    source.route.run(source.origin, source.network,
                            () -> send.call(new ServerConnection(source.origin, device.credential(phone.app))));
                } else {
                    // A return can reuse the last selection token hours after pause.
                    // Authenticate the address again before sending a credential.
                    verified(source.route, device, network(), send);
                }
                Phone.MAIN.post(() -> page.completed(report, true));
            } catch (Exception error) {
                Phone.MAIN.post(() -> page.completed(report, false));
                if (foreground && source.route == route && SyncSession.needsVerification(error)) start(null);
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
                switching = false;
                releaseJobs(true);
                if (done != null) done.accept(true);
                return;
            }
            if (done != null) callbacks.add(done);
            if (running()) {
                again = true;
                return;
            }
            Phone.MAIN.removeCallbacks(retry);
            synchronized (this) {
                busy = route;
                submit(this::run);
            }
            Phone.changed();
        });
    }

    private void finish(HttpRoute selected, boolean more, Exception failure) {
        if (selected != route || busy != selected) return;
        busy = null;
        switching = false;
        problem = failure == null ? Problem.NONE : Problem.from(failure);
        boolean repeat = again || more;
        again = false;
        if (failure == null) {
            delay = 1000;
            connect();
        }
        if (repeat && failure == null && registered()) {
            start(null);
        } else {
            releaseJobs(failure == null);
            if (failure != null && !upgrade(failure) && foreground && registered()) {
                Phone.MAIN.postDelayed(retry, jitter(delay));
                delay = Math.min(60_000, delay * 2);
            }
        }
        Phone.changed();
    }

    private record Problem(String message, boolean unavailable) {
        static final Problem NONE = new Problem("", false);

        static Problem from(Exception failure) {
            boolean unavailable = failure instanceof IOException && !(failure instanceof AddressProof.Failure)
                    && !(failure instanceof PlannerApi.Rejected) && !(failure instanceof ServerConnection.RecoveryRequired);
            return new Problem(Phone.message(failure), unavailable);
        }
    }

    // Moving an unchanged URL to the other field keeps its connection status.
    String problem(String selected) {
        var last = problem;
        if (!last.unavailable) return last.message;
        return phone.app.getString(selected.equals("local") ? R.string.address_home : R.string.address_tailscale)
                + " unavailable. Changes are saved on this phone.";
    }

    private static boolean upgrade(Exception failure) {
        String code = failure instanceof PlannerApi.Rejected f ? f.code()
                : failure instanceof Engine.Failure f ? f.error.optString("code") : "";
        return code.equals("wrong_format") || code.equals("operation_mismatch")
                || failure instanceof PlannerApi.Rejected rejected && rejected.status == 404;
    }

    private void require(HttpRoute selected, Device device) {
        if (selected != route || device == null || !device.equals(Device.current(phone.app)) || !registered()) {
            throw new IllegalStateException();
        }
    }

    private static boolean recovery(Exception cause) {
        return cause instanceof GeneralSecurityException || cause instanceof ServerConnection.RecoveryRequired;
    }

    private void rejected(HttpRoute selected, Device device, Exception cause) {
        if (device == null || !recovery(cause)) return;
        try {
            phone.serial(() -> {
                require(selected, device);
                phone.lock(device);
                return null;
            });
        } catch (Exception failure) {
            if (selected == route) problem = Problem.from(failure);
        }
    }

    private interface Operation<T> { T call(ServerConnection server) throws Exception; }

    JSONObject cursor(HttpRoute selected, Device device) throws Exception {
        return phone.serial(() -> {
            require(selected, device);
            phone.db.read();
            return phone.db.status();
        });
    }

    private <T> T verified(HttpRoute selected, Device device, HttpRoute.Network link, Operation<T> action) throws Exception {
        require(selected, device);
        var origin = ServerAddresses.load(phone.app, device).active();
        var server = new ServerConnection(origin, device.credential(phone.app));
        return selected.run(origin, link, () -> server.verified(() -> cursor(selected, device), () -> {
            require(selected, device);
            return action.call(server);
        }));
    }

    JSONObject admin(HttpRoute selected, JSONObject body) throws Exception {
        Device device = Device.current(phone.app);
        if (!Phone.mode(phone.app).equals("paired")) throw new IllegalStateException();
        try {
            return verified(selected, device, network(), server -> PlannerApi.admin(server.origin(),
                    server.identity(), body.getString("path"), body.optJSONObject("body")));
        } catch (Exception e) {
            rejected(selected, device, e);
            throw e;
        }
    }

    JSONObject display(HttpRoute selected, JSONObject body) throws Exception {
        var source = stream;
        var device = Device.current(phone.app);
        require(selected, device);
        if (!foreground || source == null || source.route != selected || !(body.opt("request_id") instanceof String id)
                || !source.events.currentDisplay(id) || !Phone.mode(phone.app).equals("paired")) throw new IllegalStateException();
        // A hint can only arrive on an already verified foreground stream.
        var origin = source.origin;
        try {
            var result = selected.run(origin, source.network, () -> {
                if (source != stream || !source.events.currentDisplay(id)) throw new IllegalStateException();
                return PlannerApi.display(origin, device.credential(phone.app), body);
            });
            if (source != stream || !source.events.currentDisplay(id)) throw new IllegalStateException();
            return result;
        } catch (Exception error) {
            if (selected == route && SyncSession.needsVerification(error)) start(null);
            throw error;
        }
    }

    private void run(HttpRoute selected) {
        Device paired = Device.current(phone.app);
        try {
            // Restore pending local reminders even if the address cannot be reached.
            phone.serial(() -> {
                require(selected, paired);
                phone.db.read();
                phone.rearm();
                return null;
            });
            boolean drained = verified(selected, paired, network(), server -> {
                return new SyncSession(server.origin(), server.identity(), new SyncSession.Writer() {
                    @Override public boolean online() {
                        return selected == route && (foreground || Phone.background(phone.app));
                    }

                    @Override public JSONObject status() throws Exception { return cursor(selected, paired); }

                    @Override public Object apply(String op, JSONObject body) throws Exception {
                        return phone.serial(() -> {
                            require(selected, paired);
                            return phone.apply(op, body);
                        });
                    }
                }).drain();
            });
            if (drained) phone.serial(() -> {
                require(selected, paired);
                phone.db.contact(false);
                return null;
            });
            Phone.MAIN.post(() -> finish(selected, !drained, null));
        } catch (Exception failure) {
            rejected(selected, paired, failure);
            Phone.MAIN.post(() -> finish(selected, false, failure));
        }
    }
}
