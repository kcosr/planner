package dev.planner.app;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Supplier;

/**
 * One generation of the selected address. The serial HTTP worker can be replaced
 * immediately, even on platforms where disconnect waits for a blocked connect.
 */
final class HttpRoute implements Executor {
    interface Network {
        HttpURLConnection open(URL url) throws IOException;

        // Let Android choose each destination's route. Binding to one Network
        // can bypass the VPN or make the local LAN unreachable under a split VPN.
        static Network system(Supplier<?> state) {
            Object snapshot = state.get();
            return url -> {
                if (snapshot == null || !snapshot.equals(state.get())) throw new IOException("Network changed");
                return (HttpURLConnection) url.openConnection();
            };
        }
    }

    // PlannerApi calls are synchronous. Scope the connection factory to the worker
    // executing this run, including nested calls such as a push followed by settle.
    private record Run(HttpRoute route, URI origin, Network network) {}
    private static final ThreadLocal<Run> current = new ThreadLocal<>();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Set<HttpURLConnection> open = new HashSet<>();
    private volatile boolean retired;

    @Override public synchronized void execute(Runnable task) {
        if (retired) throw new IllegalStateException();
        worker.execute(task);
    }

    boolean active() { return !retired; }

    <T> T run(URI origin, Network network, Callable<T> operation) throws Exception {
        if (retired || current.get() != null) throw new IllegalStateException();
        current.set(new Run(this, origin, network));
        try {
            T result = operation.call();
            if (retired) throw new IllegalStateException();
            return result;
        } finally {
            current.remove();
        }
    }

    static HttpURLConnection connect(URI origin, String path) throws IOException {
        URL url = origin.resolve(path).toURL();
        Run run = current.get();
        // Initial pairing with an owner-entered code has no saved route yet.
        if (run == null) return (HttpURLConnection) url.openConnection();
        if (!origin.equals(run.origin) || run.route.retired) throw new IOException();
        HttpURLConnection call = run.network.open(url);
        synchronized (run.route) {
            if (run.route.retired) throw new IOException();
            run.route.open.add(call);
        }
        return call;
    }

    static void close(HttpURLConnection call) {
        var run = current.get();
        if (run != null) synchronized (run.route) {
            run.route.open.remove(call);
        }
        call.disconnect();
    }

    synchronized void retire(Executor closer) {
        retired = true;
        worker.shutdown();
        for (HttpURLConnection call : Set.copyOf(open)) closer.execute(call::disconnect);
    }
}
