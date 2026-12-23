package dev.planner.app;

import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.util.concurrent.atomic.AtomicReference;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.*;

public final class ServerConnectionTest {
    private static final PlannerApi.Identity PHONE =
            new PlannerApi.Identity("e13fe66d-9e40-47b3-b5d2-c63f3ac5233a", "test_device");
    private static final String EPOCH = "a9535923-bc9a-43fa-a7ef-e4591d9ec39f";
    private static final String CHECK = "/api/sync/verify";
    private static final HttpRoute.Network DIRECT = url -> (HttpURLConnection) url.openConnection();

    private static JSONObject cursor() throws Exception {
        // Receipt acknowledged at 8, server changes downloaded through 7.
        return new JSONObject().put("epoch", EPOCH).put("confirmed", 8).put("after", 7);
    }

    @Test public void wrongAddressNeverSeesTheTokenOrTriggersRecovery() throws Exception {
        var seen = new CopyOnWriteArrayList<TestServer.Request>();
        try (var peer = new TestServer(req -> {
            seen.add(req);
            return new TestServer.Reply(401, "", "");
        })) {
            var server = new ServerConnection(peer.origin(), PHONE);
            assertThrows(AddressProof.Failure.class, () -> server.verified(ServerConnectionTest::cursor,
                    () -> PlannerApi.pull(peer.origin(), PHONE, null)));
        }
        assertEquals(1, seen.size());
        assertEquals(CHECK, seen.get(0).path());
        assertFalse(seen.get(0).headers().containsKey("Authorization"));
        assertFalse(seen.get(0).body().contains(PHONE.token()));
    }

    @Test public void recheckARejectedWriteWithoutResendingAndOnlyTrustVerifiedRevocation() throws Exception {
        for (boolean revoked : new boolean[]{false, true}) {
            var paths = new CopyOnWriteArrayList<String>();
            try (var peer = new TestServer(req -> {
                paths.add(req.path());
                if (req.path().equals(CHECK)) return ProofServer.verified(req, PHONE, EPOCH, 8,
                        revoked && paths.size() > 1);
                return new TestServer.Reply(401, "", "");
            })) {
                var server = new ServerConnection(peer.origin(), PHONE);
                IOException failure = assertThrows(IOException.class,
                        () -> server.verified(ServerConnectionTest::cursor, () ->
                                PlannerApi.admin(peer.origin(), PHONE, "/api/codes", new JSONObject())));
                assertEquals(revoked, failure instanceof ServerConnection.RecoveryRequired);
                assertEquals(!revoked, failure instanceof AddressProof.Failure);
                assertEquals(List.of(CHECK, "/api/codes", CHECK), paths);
            }
        }
    }

    @Test public void unpairAcceptsOnlyVerifiedRevocationOfTheCurrentRegistration() throws Exception {
        for (int status : new int[]{401, 503}) {
            for (boolean committed : new boolean[]{false, true}) {
                var paths = new CopyOnWriteArrayList<String>();
                try (var peer = new TestServer(req -> {
                    paths.add(req.path());
                    if (req.path().equals(CHECK)) return ProofServer.verified(req, PHONE, EPOCH, 8,
                            committed && paths.size() > 1);
                    return new TestServer.Reply(status, "", "");
                })) {
                    var server = new ServerConnection(peer.origin(), PHONE);
                    if (committed) server.revoke(cursor());
                    else assertThrows(PlannerApi.Rejected.class, () -> server.revoke(cursor()));
                    assertEquals(List.of(CHECK, "/api/revoke", CHECK), paths);
                }
            }
        }
        var checks = new AtomicInteger();
        try (var peer = new TestServer(req -> switch (checks.getAndIncrement()) {
            case 0 -> ProofServer.verified(req, PHONE, EPOCH, 8, true);
            case 1 -> ProofServer.verified(req, PHONE, EPOCH, 7, true);
            default -> ProofServer.verified(req, PHONE, PHONE.id(), 8, true);
        })) {
            var server = new ServerConnection(peer.origin(), PHONE);
            server.revoke(cursor());
            for (int i = 0; i < 2; i++) {
                assertThrows(ServerConnection.RecoveryRequired.class, () -> server.revoke(cursor()));
            }
            assertEquals(3, checks.get());
        }
    }

    @Test public void signedRestoresAndMissingConfirmedSavesAreRejectedBeforeUpload() throws Exception {
        for (var answer : List.of(new AddressProof.Result(EPOCH, 7, false),
                new AddressProof.Result(PHONE.id(), 99, false), new AddressProof.Result(EPOCH, 9, true))) {
            var writes = new AtomicInteger();
            try (var peer = new TestServer(req ->
                    ProofServer.verified(req, PHONE, answer.epoch(), answer.seq(), answer.revoked()))) {
                var server = new ServerConnection(peer.origin(), PHONE);
                assertThrows(ServerConnection.RecoveryRequired.class,
                        () -> server.verified(ServerConnectionTest::cursor, writes::incrementAndGet));
                assertEquals(0, writes.get());
            }
        }
    }

    @Test public void switchingInterruptsAStalledCheckAndDoesNotQueueBehindItsWorker() throws Exception {
        var stalled = new HttpRoute();
        var selected = new HttpRoute();
        var waiting = new CountDownLatch(1);
        var cancel = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var closer = Executors.newCachedThreadPool();
        HttpRoute.Network slow = url -> new HttpURLConnection(url) {
            @Override public void connect() {}
            @Override public boolean usingProxy() { return false; }
            @Override public void disconnect() { cancel.countDown(); }
            @Override public OutputStream getOutputStream() throws IOException {
                waiting.countDown();
                try {
                    if (!release.await(10, TimeUnit.SECONDS)) throw new IOException("Still blocked");
                } catch (InterruptedException e) {
                    throw new IOException(e);
                }
                throw new IOException("Cancelled");
            }
        };
        try (var peer = new TestServer(req -> ProofServer.verified(req, PHONE, EPOCH, 8, false))) {
            var local = URI.create("http://local.invalid");
            var done = new CompletableFuture<Boolean>();
            stalled.execute(() -> {
                try {
                    stalled.run(local, slow, () -> AddressProof.check(local, PHONE));
                    done.complete(false);
                } catch (Exception expected) { done.complete(!stalled.active()); }
            });
            assertTrue(waiting.await(2, TimeUnit.SECONDS));
            stalled.retire(closer);
            assertTrue(cancel.await(2, TimeUnit.SECONDS));
            var checked = CompletableFuture.supplyAsync(() -> {
                try {
                    return selected.run(peer.origin(), DIRECT, () -> AddressProof.check(peer.origin(), PHONE));
                } catch (Exception failure) { throw new AssertionError(failure); }
            }, selected);
            assertEquals(8, checked.get(2, TimeUnit.SECONDS).seq());
            assertFalse(done.isDone());
            release.countDown();
            assertTrue(done.get(2, TimeUnit.SECONDS));
            assertThrows(IllegalStateException.class, () -> stalled.run(local, DIRECT, () -> true));
        } finally {
            release.countDown();
            if (stalled.active()) stalled.retire(closer);
            selected.retire(closer);
            closer.shutdownNow();
        }
    }

    @Test public void changedNetworkStopsTheNextCallEvenAfterVerification() throws Exception {
        var route = new HttpRoute();
        var paths = new CopyOnWriteArrayList<String>();
        var path = new AtomicReference<>("VPN over Wi-Fi");
        var network = HttpRoute.Network.system(path::get);
        try (var peer = new TestServer(req -> {
            paths.add(req.path());
            return ProofServer.verified(req, PHONE, EPOCH, 8, false);
        })) {
            var origin = peer.origin();
            var server = new ServerConnection(origin, PHONE);
            assertThrows(IOException.class, () -> route.run(origin, network, () ->
                    server.verified(ServerConnectionTest::cursor, () -> {
                        path.set("VPN over cellular");
                        return PlannerApi.pull(origin, PHONE, null);
                    })));
            assertEquals("VPN over cellular", path.get());
            assertEquals(List.of(CHECK), paths);
            var fresh = HttpRoute.Network.system(path::get);
            assertEquals(8, route.run(origin, fresh, () -> AddressProof.check(origin, PHONE)).seq());
            path.set(null);
            assertThrows(IOException.class, () -> route.run(origin, HttpRoute.Network.system(path::get),
                    () -> AddressProof.check(origin, PHONE)));
            assertEquals(List.of(CHECK, CHECK), paths);
        } finally {
            route.retire(Runnable::run);
        }
    }
}
