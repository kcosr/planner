package dev.planner.app;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;

final class TestServer implements AutoCloseable {
    record Request(String method, String path, Map<String, String> headers, String body) {}
    record Reply(int status, String headers, String body) {
        static Reply json(String body) { return new Reply(200, "Content-Type: application/json", body); }
    }

    private final ServerSocket server;
    private final ExecutorService clients = Executors.newCachedThreadPool();
    private volatile Exception failed;

    TestServer(Function<Request, Reply> handler) throws IOException {
        server = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
        clients.submit(() -> {
            while (!server.isClosed()) {
                try {
                    Socket socket = server.accept();
                    clients.submit(() -> {
                        try (socket) {
                            socket.setSoTimeout(10_000);
                            var request = parse(socket);
                            if (request == null) return;
                            var reply = handler.apply(request);
                            var payload = reply.body.getBytes(StandardCharsets.UTF_8);
                            var headers = "HTTP/1.1 " + reply.status + " Status\r\n"
                                    + "Connection: close\r\nContent-Length: " + payload.length + "\r\n"
                                    + reply.headers + "\r\n\r\n";
                            var out = socket.getOutputStream();
                            out.write(headers.getBytes(StandardCharsets.UTF_8));
                            out.write(payload);
                            out.flush();
                        } catch (Exception unexpected) {
                            if (!server.isClosed()) failed = unexpected;
                        }
                    });
                } catch (IOException failure) {
                    if (!server.isClosed()) failed = failure;
                }
            }
        });
    }

    URI origin() { return URI.create("http://127.0.0.1:" + server.getLocalPort()); }

    private static String line(BufferedInputStream input) throws IOException {
        var bytes = new ByteArrayOutputStream();
        for (int c; (c = input.read()) != -1 && c != '\n';) {
            if (c != '\r') bytes.write(c);
        }
        return bytes.toString("UTF-8");
    }

    private Request parse(Socket socket) throws IOException {
        var input = new BufferedInputStream(socket.getInputStream());
        String request = line(input);
        if (request.isEmpty()) return null;
        String[] fields = request.split(" ");
        Map<String, String> headers = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
        for (String value; !(value = line(input)).isEmpty();) {
            int colon = value.indexOf(':');
            headers.put(value.substring(0, colon), value.substring(colon + 1).trim());
        }
        byte[] body = new byte[Integer.parseInt(headers.getOrDefault("Content-Length", "0"))];
        for (int offset = 0; offset < body.length; ) {
            int count = input.read(body, offset, body.length - offset);
            if (count < 0) throw new EOFException();
            offset += count;
        }
        return new Request(fields[0], fields[1], headers, new String(body, StandardCharsets.UTF_8));
    }

    @Override public void close() throws Exception {
        server.close();
        clients.shutdownNow();
        clients.awaitTermination(5, TimeUnit.SECONDS);
        if (failed != null) throw failed;
    }
}
